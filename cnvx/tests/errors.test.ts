import { expect, it } from "vitest";
import { AppError, friendlyMessage, MSG, readStoredFailure, toStoredFailure } from "../lib/errors";

it.each([
  ["ERROR: [youtube] zzzzzzzzzzz: This video is unavailable", "this has been removed or doesn't exist."],
  ["ERROR: [youtube] x: Video unavailable", "this has been removed or doesn't exist."],
  ["ERROR: [youtube] x: Private video. Sign in if you've been granted access", "this one is private. only the owner can access it."],
  ["ERROR: Unsupported URL: https://example.com/", "we couldn't find media at that link."],
  ["ERROR: HTTP Error 429: Too Many Requests", "the site is limiting requests right now. try again in a few minutes."],
  ["ERROR: [generic] x: Unable to download webpage: HTTP Error 401: Unauthorized", "this site doesn't let us fetch that link."],
  ["HTTP Error 403: Forbidden", "this site doesn't let us fetch that link."],
  ["moov atom not found", "this file looks damaged or isn't a valid media file."],
])("maps %j", (raw, expected) => expect(friendlyMessage(new Error(raw))).toBe(expected));

it("never leaks raw tool output", () => {
  expect(friendlyMessage(new Error("Traceback ... /usr/bin/ffmpeg exploded"))).toBe(MSG.generic);
});

it("keeps AppError text and round-trips through the stored failure", () => {
  const stored = toStoredFailure(new AppError("cancelled."));
  expect(readStoredFailure(stored.message)).toBe("cancelled.");
  expect(readStoredFailure("job stalled more than allowable limit")).toBe(MSG.generic);
});
