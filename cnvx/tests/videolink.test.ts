import { describe, expect, it } from "vitest";
import { explainWalled, WALLED_MSG } from "../lib/errors";
import { isGifLink, isVideoFile, isVideoPost } from "../lib/gallery";

const photo = "https://pbs.twimg.com/media/abc?format=jpg&name=orig";
const clip = "https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4?tag=1";

describe("a video or gif link never turns into pictures", () => {
  it("knows a video file address", () => {
    expect(isVideoFile(clip)).toBe(true);
    expect(isVideoFile(photo)).toBe(false);
  });

  it.each([
    ["https://www.instagram.com/reel/abc/", []],
    ["https://instagram.com/reels/abc/", []],
    ["https://www.instagram.com/tv/abc/", []],
    ["https://v.redd.it/abc", []],
    ["https://vimeo.com/76979871", []],
    ["https://www.dailymotion.com/video/x5e9eog", []],
    ["https://www.youtube.com/watch?v=a", []],
    ["https://youtu.be/a", []],
    ["https://www.tiktok.com/@a/video/1", []],
    ["https://www.facebook.com/a/videos/1/", []],
    ["https://x.com/a/status/1", [clip]],
    ["https://x.com/a/status/1", ["https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg"]],
    ["https://x.com/a/status/1", ["https://pbs.twimg.com/tweet_video_thumb/a.jpg"]],
  ])("%s with %j is a video", (link, found) => {
    expect(isVideoPost(new URL(link), found)).toBe(true);
  });

  it.each([
    ["https://x.com/a/status/1", [photo]],
    ["https://www.instagram.com/p/abc/", [photo]],
    ["https://www.tiktok.com/@a/photo/1", [photo]],
    ["https://i.vimeocdn.com/video/1.jpg", [photo]],
    ["https://x.com/a/status/1", [photo, clip]], // mixed post: the photos are still photos
    ["https://example.com/reel/page", [photo]],
  ])("%s with %j is not", (link, found) => {
    expect(isVideoPost(new URL(link), found)).toBe(false);
  });
});

describe("a gif link is recognised", () => {
  it.each([
    ["https://media.giphy.com/media/a/giphy.gif", null],
    ["https://giphy.com/gifs/abc", null],
    ["https://tenor.com/view/abc-123", null],
    ["https://x.com/a/status/1", "https://pbs.twimg.com/tweet_video_thumb/a.jpg"],
  ])("%s is a gif", (link, thumbnail) => {
    expect(isGifLink(new URL(link), thumbnail)).toBe(true);
  });

  it("leaves videos and photos alone", () => {
    expect(isGifLink(new URL("https://x.com/a/status/1"), "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg")).toBe(false);
    expect(isGifLink(new URL("https://example.com/a.jpg"), null)).toBe(false);
  });
});

describe("youtube and reddit refusals say which sites do not work", () => {
  const login = new Error("ERROR: Sign in to confirm you're not a bot");
  it.each(["https://www.youtube.com/watch?v=a", "https://youtu.be/a", "https://old.reddit.com/r/a", "https://v.redd.it/a"])("%s", (link) => {
    expect((explainWalled(new URL(link), login) as Error).message).toBe(WALLED_MSG);
  });

  it("keeps other sites and other reasons as they are", () => {
    expect(explainWalled(new URL("https://vimeo.com/1"), login)).toBe(login);
    const gone = new Error("Video unavailable");
    expect(explainWalled(new URL("https://youtu.be/a"), gone)).toBe(gone);
  });
});
