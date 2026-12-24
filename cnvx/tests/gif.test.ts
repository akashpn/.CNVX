import { expect, it } from "vitest";
import { canBeGif, MAX_GIF_SECONDS } from "../lib/probe";

it("offers gif for a short clip", () => expect(canBeGif(true, 15)).toBe(true));
it("offers gif at exactly the limit", () => expect(canBeGif(true, MAX_GIF_SECONDS)).toBe(true));
it("hides gif for a long video", () => expect(canBeGif(true, MAX_GIF_SECONDS + 1)).toBe(false));
it("offers gif when the site reports no length", () => {
  expect(canBeGif(true, undefined)).toBe(true);
  expect(canBeGif(true, null)).toBe(true);
});
it("never offers gif without video", () => expect(canBeGif(false, 10)).toBe(false));
