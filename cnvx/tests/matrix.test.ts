import { describe, expect, it } from "vitest";
import { copyArgs } from "../lib/formats";
import { parseGalleryOutput } from "../lib/gallery";
import { FILE_TYPES } from "../lib/filelink";

describe("copyArgs", () => {
  it("copies when the codecs fit the container", () => {
    expect(copyArgs("mp4", "h264", "aac")).toContain("copy");
    expect(copyArgs("mkv", "vp9", "opus")).toContain("copy");
    expect(copyArgs("webm", "vp9", null)).toContain("copy"); // video only is fine
  });
  it("re-encodes when a codec does not fit", () => {
    expect(copyArgs("mp4", "hevc", "aac")).toBeNull();
    expect(copyArgs("mp4", "h264", "opus")).toBeNull();
    expect(copyArgs("webm", "h264", "aac")).toBeNull();
    expect(copyArgs("avi", "h264", "aac")).toBeNull();
    expect(copyArgs("mp4", null, "aac")).toBeNull();
  });
  it("adds faststart for mp4 and mov only", () => {
    expect(copyArgs("mp4", "h264", null)).toContain("+faststart");
    expect(copyArgs("mkv", "h264", null)).not.toContain("+faststart");
  });
});

describe("parseGalleryOutput", () => {
  it("keeps only unique addresses and drops notes and errors", () => {
    const out = "[gallery-dl][warning] x\nhttps://a.test/1.jpg\n  https://a.test/2.jpg \nhttps://a.test/1.jpg\n| ytdl:foo\njavascript:alert(1)\n";
    expect(parseGalleryOutput(out)).toEqual(["https://a.test/1.jpg", "https://a.test/2.jpg"]);
  });
  it("caps the list", () => {
    const out = Array.from({ length: 80 }, (_, i) => `https://a.test/${i}.jpg`).join("\n");
    expect(parseGalleryOutput(out)).toHaveLength(50);
  });
});

describe("FILE_TYPES", () => {
  it("has no executables or archives", () => {
    const ext = Object.values(FILE_TYPES);
    for (const bad of ["exe", "msi", "sh", "bat", "js", "zip", "html", "svg"]) expect(ext).not.toContain(bad);
  });
});
