import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { createCreatorGateway } from "./creatorApi";
import type { BusinessSupabaseClient } from "../lib/supabase";

const owner = "aaaaaaaa-0000-4000-8000-000000000001";
const otherOwner = "aaaaaaaa-0000-4000-8000-000000000002";
const requestId = "bbbbbbbb-0000-4000-8000-000000000001";
const draftId = "cccccccc-0000-4000-8000-000000000001";
const asset = (n: number) => "dddddddd-0000-4000-8000-" + String(n).padStart(12, "0");
const time = "2026-12-21T10:00:00.123456Z";

function file(name: string, body = "photo", type = "image/png") {
  const result = new File([body], name, { type });
  Object.defineProperty(result, "arrayBuffer", { value: () => Promise.resolve(new TextEncoder().encode(body).buffer) });
  return result;
}
function row(args: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id: draftId, client_request_id: args.p_client_request_id ?? requestId, kind: args.p_kind ?? "photo",
    caption: args.p_caption ?? "Caption", music: "Sin musica", composition: {}, state: "draft",
    revision: 1, asset_ids: args.p_asset_ids ?? [asset(1)], published_post_id: null,
    created_at: time, updated_at: time, published_at: null, deleted_at: null, ...extra,
  };
}
function fixture() {
  let actor = owner;
  let sequence = 0;
  const purposes = new Map<string, unknown>();
  const reserve = (body: Record<string, unknown>) => {
    const id = asset(++sequence);
    purposes.set(id, body.purpose);
    return { data: { success: true, data: { assetId: id, ownerId: actor,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      uploadUrl: "https://test-account.r2.cloudflarestorage.com/private/" + id + "?sig=stub",
      method: "PUT", headers: { "Content-Type": body.mime_type, "If-None-Match": "*" },
    } }, error: null };
  };
  const finalize = (body: Record<string, unknown>, changes: Record<string, unknown> = {}) => ({
    data: { success: true, data: { assetId: body.asset_id, provider: "r2", mediaKind: "image",
      purpose: purposes.get(String(body.asset_id)), visibility: "private", status: "ready", ...changes } },
    error: null,
  });
  const invoke = vi.fn(async (name: string, options: { body: Record<string, unknown> }) => {
    if (name === "create-media-upload") return reserve(options.body);
    if (name === "finalize-media-upload") return finalize(options.body);
    throw new Error("unexpected function");
  });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: unknown }> => {
    if (name === "create_my_publication_draft_v1") return { data: row(args), error: null };
    if (name === "list_my_publication_drafts_v1" || name === "list_my_publication_drafts_v2") return { data: [row({})], error: null };
    if (name === "list_my_publication_schedules_v1" || name === "list_my_publication_schedules_v2") return { data: [], error: null };
    if (name === "get_my_publication_draft_v1") return { data: row({}), error: null };
    throw new Error("unexpected rpc");
  });
  const client = { auth: { getSession: async () => ({ data: { session: { user: { id: actor } } }, error: null }) },
    rpc, functions: { invoke } } as unknown as BusinessSupabaseClient;
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  return { gateway: createCreatorGateway(client), invoke, rpc, fetcher, reserve, finalize,
    switchOwner: () => { actor = otherOwner; } };
}

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => vi.unstubAllGlobals());

describe("creator B2 gateway", () => {
  it("uploads private canonical photo assets and reuses the exact successful request", async () => {
    const f = fixture();
    const selected = file("post.png");
    const input = { files: [selected], caption: " Caption ", clientRequestId: requestId };
    const draft = await f.gateway.saveDraft(input);
    expect(draft).toMatchObject({ id: draftId, caption: "Caption", kind: "photo", assetIds: [asset(1)] });
    expect(await f.gateway.saveDraft(input)).toEqual(draft);
    expect(f.invoke.mock.calls.map(call => call[0])).toEqual(["create-media-upload", "finalize-media-upload"]);
    expect(f.invoke.mock.calls[0][1].body).toEqual({ purpose: "post_image", visibility: "private", mime_type: "image/png", size_bytes: 5, file_name: "post.png" });
    expect(f.fetcher).toHaveBeenCalledWith(expect.stringContaining("private"), expect.objectContaining({
      method: "PUT", body: selected, credentials: "omit", redirect: "error", headers: { "Content-Type": "image/png", "If-None-Match": "*" },
    }));
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("create_my_publication_draft_v1", {
      p_client_request_id: requestId, p_kind: "photo", p_caption: "Caption", p_music: "Sin musica", p_composition: {}, p_asset_ids: [asset(1)],
    });
  });

  it("reconciles a lost PUT response with the same conditional target and finalize receipt", async () => {
    const f = fixture();
    const input = { files: [file("post.png")], caption: "Caption", clientRequestId: requestId };
    f.fetcher.mockRejectedValueOnce(new TypeError("transport lost"));
    await expect(f.gateway.saveDraft(input)).rejects.toMatchObject({ code: "unknown", outcomeKnown: false });
    f.fetcher.mockResolvedValueOnce(new Response(null, { status: 412 }));
    expect((await f.gateway.saveDraft(input)).assetIds).toEqual([asset(1)]);
    expect(f.invoke.mock.calls.map(call => call[0])).toEqual(["create-media-upload", "finalize-media-upload"]);
    expect(f.fetcher.mock.calls[0][0]).toEqual(f.fetcher.mock.calls[1][0]);
  });

  it("continues a partial carousel at the unresolved asset and replays lost draft RPC confirmation", async () => {
    const f = fixture();
    const input = { files: [file("first.png"), file("second.png")], caption: "Caption", clientRequestId: requestId };
    f.fetcher.mockResolvedValueOnce(new Response(null, { status: 200 })).mockRejectedValueOnce(new TypeError("transport lost"));
    await expect(f.gateway.saveDraft(input)).rejects.toMatchObject({ outcomeKnown: false });
    f.fetcher.mockResolvedValueOnce(new Response(null, { status: 412 }));
    f.rpc.mockRejectedValueOnce(new TypeError("rpc response lost"));
    await expect(f.gateway.saveDraft(input)).rejects.toMatchObject({ outcomeKnown: false });
    const resolved = await f.gateway.saveDraft(input);
    expect(resolved.assetIds).toEqual([asset(1), asset(2)]);
    expect(f.invoke.mock.calls.filter(call => call[0] === "create-media-upload")).toHaveLength(2);
    expect(f.invoke.mock.calls[0][1].body.purpose).toBe("carousel_image");
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    expect(f.rpc.mock.calls[0]).toEqual(f.rpc.mock.calls[1]);
  });

  it("binds retry to actual file bytes and rejects a divergent command before upload", async () => {
    const f = fixture();
    const input = { files: [file("same.png", "first")], caption: "Caption", clientRequestId: requestId };
    await f.gateway.saveDraft(input);
    await expect(f.gateway.saveDraft({ ...input, files: [file("same.png", "other")] })).rejects.toMatchObject({ code: "conflict" });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });

  it("does not associate an asset with a session that changed after upload", async () => {
    const f = fixture();
    f.fetcher.mockImplementationOnce(async () => { f.switchOwner(); return new Response(null, { status: 200 }); });
    await expect(f.gateway.saveDraft({ files: [file("post.png")], caption: "Caption", clientRequestId: requestId }))
      .rejects.toMatchObject({ code: "aborted", outcomeKnown: false });
    expect(f.invoke.mock.calls.map(call => call[0])).toEqual(["create-media-upload"]);
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("fails closed if the provider response contains a public URL for a private draft", async () => {
    const f = fixture();
    f.invoke.mockImplementationOnce(async (_name, { body }) => f.reserve(body));
    f.invoke.mockImplementationOnce(async (_name, { body }) => f.finalize(body, { url: "https://untrusted.test/public", visibility: "public" }));
    await expect(f.gateway.saveDraft({ files: [file("post.png")], caption: "Caption", clientRequestId: requestId }))
      .rejects.toMatchObject({ code: "invalid_response", outcomeKnown: false });
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("blocks video in the image path and creates a Reel draft only via the empty C1 RPC", async () => {
    const f = fixture();
    await expect(f.gateway.saveDraft({ files: [file("clip.mp4", "video", "video/mp4")], caption: "Caption", clientRequestId: requestId }))
      .rejects.toMatchObject({ code: "invalid_input" });
    expect(f.invoke).not.toHaveBeenCalled();
    f.rpc.mockImplementationOnce(async (_name, args) => ({ data: row(args, { video_status: null, video_error_code: null, video_generation: null }), error: null }));
    expect(await f.gateway.createEmptyReelDraft({ caption: "Caption", clientRequestId: requestId }))
      .toMatchObject({ kind: "reel", assetIds: [], videoStatus: null, videoGeneration: null });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("create_my_publication_draft_v1", expect.objectContaining({ p_kind: "reel", p_asset_ids: [] }));
  });

  it("prefers v2 owner lists and falls back to v1 only when PostgREST reports the new RPC is absent", async () => {
    const f = fixture();
    f.rpc.mockImplementationOnce(async () => ({ data: null, error: { code: "PGRST202" } }));
    await expect(f.gateway.listDrafts()).resolves.toMatchObject({ items: [expect.objectContaining({ kind: "photo" })] });
    expect(f.rpc.mock.calls.map(call => call[0])).toEqual(["list_my_publication_drafts_v2", "list_my_publication_drafts_v1"]);
    f.rpc.mockClear();
    f.rpc.mockImplementationOnce(async () => ({ data: null, error: { code: "PGRST202" } }));
    await expect(f.gateway.listSchedules()).resolves.toEqual({ items: [], nextCursor: null });
    expect(f.rpc.mock.calls.map(call => call[0])).toEqual(["list_my_publication_schedules_v2", "list_my_publication_schedules_v1"]);
    f.rpc.mockClear();
    f.rpc.mockImplementationOnce(async () => ({ data: null, error: { code: "42501", message: "publication_auth_required" } }));
    await expect(f.gateway.listDrafts()).rejects.toMatchObject({ code: "auth" });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });

  it("preserves the known B2 and C1 draft projections and uses the shared B2 schedule RPC", async () => {
    const f = fixture();
    f.rpc.mockImplementationOnce(async () => ({ data: [row({}), row({}, { id: asset(2), kind: "reel", asset_ids: [asset(3)], video_status: "processing", video_generation: 1, video_error_code: null })], error: null }));
    const page = await f.gateway.listDrafts();
    expect(page.items[0]).not.toHaveProperty("videoStatus");
    expect(page.items[1]).toMatchObject({ kind: "reel", videoStatus: "processing", videoGeneration: 1 });
    f.rpc.mockImplementationOnce(async () => ({ data: {
      id: asset(2), draft_id: draftId, draft_revision: 1, state: "scheduled", revision: 1, generation: 1,
      scheduled_for: time, timezone_name: "America/New_York", local_scheduled_at: "2026-12-21T05:00",
      utc_offset_minutes: -300, attempt_count: 0, max_attempts: 5, next_attempt_at: time,
      retryable: false, last_error_code: null, post_id: null, created_at: time, updated_at: time,
    }, error: null }));
    await expect(f.gateway.schedulePublicationDraft({ draftId, expectedRevision: 1, clientCommandId: requestId,
      localScheduledAt: "2026-12-21T05:00", timezoneName: "America/New_York", utcOffsetMinutes: -300 })).resolves.toMatchObject({ state: "scheduled" });
    expect(f.rpc.mock.lastCall).toEqual(["schedule_my_publication_draft_v1", { p_draft_id: draftId, p_expected_revision: 1,
      p_client_command_id: requestId, p_local_scheduled_at: "2026-12-21T05:00", p_timezone_name: "America/New_York", p_utc_offset_minutes: -300 }]);
  });
});
