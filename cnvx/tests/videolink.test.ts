import { describe, expect, it } from "vitest";
import { isVideoFile, isVideoPost } from "../lib/gallery";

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
    ["https://x.com/a/status/1", [clip]],
    ["https://x.com/a/status/1", ["https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg"]],
    ["https://x.com/a/status/1", ["https://pbs.twimg.com/tweet_video_thumb/a.jpg"]],
  ])("%s with %j is a video", (link, found) => {
    expect(isVideoPost(new URL(link), found)).toBe(true);
  });

  it.each([
    ["https://x.com/a/status/1", [photo]],
    ["https://www.instagram.com/p/abc/", [photo]],
    ["https://x.com/a/status/1", [photo, clip]], // mixed post: the photos are still photos
    ["https://example.com/reel/page", [photo]],
  ])("%s with %j is not", (link, found) => {
    expect(isVideoPost(new URL(link), found)).toBe(false);
  });
});
