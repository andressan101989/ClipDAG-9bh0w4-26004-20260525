import { describe, expect, it, vi } from "vitest";
import type { BusinessSupabaseClient } from "../lib/supabase";
import type { CreatorGateway } from "./creatorApi";
import { createCreatorReelGateway } from "./creatorReelApi";

const ownerId = "10000000-0000-4000-8000-000000000001";
const requestId = "20000000-0000-4000-8000-000000000001";

function harness(response: unknown, error: unknown = null) {
  const invoke = vi.fn<(name: string, options: { body: unknown }) => Promise<{ data: unknown; error: unknown }>>(async () => ({ data: response, error }));
  const getUser = vi.fn(async () => ({ data: { user: { id: ownerId } }, error: null }));
  const getSession = vi.fn(async () => ({ data: { session: { user: { id: ownerId } } }, error: null }));
  const createEmptyReelDraft = vi.fn();
  const getDraft = vi.fn();
  const client = { functions: { invoke }, auth: { getUser, getSession } } as unknown as BusinessSupabaseClient;
  const gateway = { createEmptyReelDraft, getDraft } as unknown as CreatorGateway;
  return { api: createCreatorReelGateway(client, gateway), invoke, createEmptyReelDraft, getUser };
}

describe("Creator Web private Reel capability", () => {
  it("uses the authenticated read-only existing Edge capability and never infers schedule readiness", async () => {
    const { api, invoke } = harness({ success: true, data: { uploadEnabled: true, scheduleEnabled: false } });
    await expect(api.capability()).resolves.toEqual({ uploadEnabled: true, scheduleEnabled: false });
    expect(invoke).toHaveBeenCalledWith("create-stream-upload", {
      body: { purpose: "publication_draft_video", capability_only: true },
    });
  });

  it("fails closed on malformed, missing and contradictory responses", async () => {
    for (const response of [
      null,
      { success: false },
      { success: true, data: { uploadEnabled: "true", scheduleEnabled: true } },
      { success: true, data: { uploadEnabled: true, scheduleEnabled: true, token: "unexpected" } },
      { success: true, data: { uploadEnabled: false, scheduleEnabled: true } },
    ]) {
      await expect(harness(response).api.capability()).resolves.toEqual({ uploadEnabled: false, scheduleEnabled: false });
    }
  });

  it("does not reserve a draft when video upload is disabled", async () => {
    const { api, createEmptyReelDraft } = harness({ success: true, data: { uploadEnabled: false, scheduleEnabled: false } });
    await expect(api.saveVideoDraft({
      file: new File(["synthetic"], "video.mp4", { type: "video/mp4" }), caption: "Synthetic", clientRequestId: requestId,
    })).rejects.toMatchObject({ code: "forbidden", outcomeKnown: true });
    expect(createEmptyReelDraft).not.toHaveBeenCalled();
  });

  it("rejects unsupported media before authenticating or writing", async () => {
    const { api, getUser, createEmptyReelDraft } = harness({ success: true, data: { uploadEnabled: true, scheduleEnabled: true } });
    await expect(api.saveVideoDraft({
      file: new File(["synthetic"], "photo.jpg", { type: "image/jpeg" }), caption: "", clientRequestId: requestId,
    })).rejects.toMatchObject({ code: "invalid_input", outcomeKnown: true });
    expect(getUser).not.toHaveBeenCalled();
    expect(createEmptyReelDraft).not.toHaveBeenCalled();
  });
});
