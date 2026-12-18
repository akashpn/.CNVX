import { expect, it, vi } from "vitest";

const ID = "3f2b8c1e-5a47-4d9e-9b6a-1c2d3e4f5a6b";

// The job is loaded while still running (no failedReason yet) and fails before its state is read.
const early = { id: ID, failedReason: undefined as string | undefined, getState: async () => "failed" };
const later = { id: ID, failedReason: "friendly: this file doesn't look like what its extension says." };
const getJob = vi.fn().mockResolvedValueOnce(early).mockResolvedValue(later);
vi.mock("../lib/queue", () => ({ getQueue: () => ({ getJob }) }));

it("reports the real failure message even if the job failed between the two reads", async () => {
  const { GET } = await import("../app/api/status/[jobId]/route");
  const res = await GET(new Request("http://x/"), { params: Promise.resolve({ jobId: ID }) });
  expect(await res.json()).toEqual({
    status: "error",
    progress: null,
    stage: "finishing",
    error: "this file doesn't look like what its extension says.",
  });
});
