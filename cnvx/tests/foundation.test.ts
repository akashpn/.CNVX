import path from "node:path";
import { describe, expect, it } from "vitest";
import { AppError } from "../lib/errors";
import { isInside, isUuid, jobDir, safeJoin, sanitizeFilename } from "../lib/files";
import { categoryForExtension, isAllowedOutput, isBlockedIp, validateUrl } from "../lib/validate";

const ID = "3f2b8c1e-5a47-4d9e-9b6a-1c2d3e4f5a6b";

describe("isBlockedIp", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-ip"])(
    "blocks %s",
    (ip) => expect(isBlockedIp(ip)).toBe(true),
  );
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isBlockedIp(ip)).toBe(false),
  );
});

describe("validateUrl (no network: rejected before any request)", () => {
  it.each([
    42, "", "   ", "not a url", "ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)",
    "http://user:pw@example.com/", "http://localhost/", "http://foo.localhost/", "http://127.0.0.1/",
    "http://[::1]/", "http://169.254.169.254/latest/meta-data", "http://10.0.0.5/", "http://" + "a".repeat(3000) + ".com",
  ])("rejects %j", async (input) => {
    await expect(validateUrl(input)).rejects.toBeInstanceOf(AppError);
  });
});

describe("files", () => {
  it("accepts uuids only", () => {
    expect(isUuid(ID)).toBe(true);
    for (const bad of ["../etc", "abc", "", `${ID}/..`, null, 5]) expect(isUuid(bad)).toBe(false);
  });
  it("jobDir and safeJoin refuse bad ids and escapes", () => {
    expect(() => jobDir("../x")).toThrow();
    expect(() => safeJoin(ID, "../other")).toThrow();
    expect(() => safeJoin(ID, "..\\..\\x")).toThrow();
    expect(safeJoin(ID, "out.mp4")).toBe(path.join(jobDir(ID), "out.mp4"));
  });
  it("isInside", () => {
    expect(isInside("/a/b", "/a/b/c")).toBe(true);
    expect(isInside("/a/b", "/a/b")).toBe(false);
    expect(isInside("/a/b", "/a/bc")).toBe(false);
  });
  it("sanitizeFilename strips paths and junk, never returns empty", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("C:\\x\\evil<>.mp4")).toBe("evil.mp4");
    expect(sanitizeFilename("...")).toBe("file");
    expect(sanitizeFilename("a".repeat(500) + ".mp4").length).toBeLessThanOrEqual(255);
  });
});

describe("allowlists", () => {
  it("maps extensions to categories and blocks the rest", () => {
    expect(categoryForExtension("MP4")).toBe("video");
    expect(categoryForExtension("docx")).toBe("document");
    for (const bad of ["exe", "sh", "zip", "svg", ""]) expect(categoryForExtension(bad)).toBeNull();
  });
  it("only allows listed outputs per category", () => {
    expect(isAllowedOutput("image", "png")).toBe(true);
    expect(isAllowedOutput("image", "mp3")).toBe(false);
    expect(isAllowedOutput("audio", 5)).toBe(false);
  });
});
