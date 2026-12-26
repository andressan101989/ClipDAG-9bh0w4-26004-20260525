import { createPublicationDraftRpcService, requireDraftUuid, type PublicationDraft, type PublicationDraftKind, type PublicationDraftPage } from "../../../../shared/publication/draftRpc";
import { createPublicationScheduleRpcService, PublicationScheduleError, type ListPublicationSchedulesInput, type PublicationScheduleCommand, type ReschedulePublicationInput, type SchedulePublicationDraftInput } from "../../../../shared/publication/scheduleRpc";
import { validateMediaRequest } from "../../../../supabase/functions/_shared/mediaPurposes";
import type { BusinessSupabaseClient } from "../lib/supabase";

export type { PublicationDraft, PublicationDraftPage, PublicationDraftKind } from "../../../../shared/publication/draftRpc";
export type { PublicationSchedule, PublicationSchedulePage, PublicationScheduleTime, PublicationScheduleCommand, ReschedulePublicationInput, SchedulePublicationDraftInput } from "../../../../shared/publication/scheduleRpc";
export { PublicationScheduleError } from "../../../../shared/publication/scheduleRpc";

export interface CreatorDraftInput {
  files: File[];
  caption: string;
  clientRequestId: string;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}
type DraftListInput = { limit?: number; cursor?: PublicationDraftPage["nextCursor"]; signal?: AbortSignal };
type DraftErrorCode = "invalid_input" | "invalid_response" | "auth" | "forbidden" | "conflict" | "stale_revision" | "aborted" | "unknown";
const messages: Record<DraftErrorCode, string> = {
  invalid_input: "Revisa los archivos o el contenido de tu borrador.",
  invalid_response: "No se pudo confirmar la respuesta del servidor. Reintenta la misma acción.",
  auth: "Inicia sesión para gestionar tus borradores.",
  forbidden: "Este borrador no está disponible en tu cuenta.",
  conflict: "La misma solicitud está vinculada a otro contenido.",
  stale_revision: "El borrador cambió. Actualiza la lista antes de continuar.",
  aborted: "La solicitud se interrumpió. Reintenta la misma acción.",
  unknown: "No se pudo confirmar la acción. Reintenta la misma acción.",
};
export class CreatorDraftError extends Error {
  constructor(public readonly code: DraftErrorCode, public readonly outcomeKnown = true) {
    super(messages[code]);
    this.name = "CreatorDraftError";
  }
}

function sanitized(error: unknown): CreatorDraftError {
  if (error instanceof CreatorDraftError) return error;
  const candidate = error && typeof error === "object" ? error as { name?: unknown; code?: unknown; message?: unknown } : {};
  if (candidate.name === "AbortError") return new CreatorDraftError("aborted", false);
  const known: Record<string, DraftErrorCode> = {
    publication_auth_required: "auth",
    publication_draft_not_found: "forbidden",
    publication_asset_not_ready_or_owned: "forbidden",
    publication_asset_set_invalid: "invalid_input",
    publication_draft_conflict: "stale_revision",
    publication_draft_revision_conflict: "stale_revision",
    publication_draft_request_conflict: "conflict",
    publication_draft_idempotency_conflict: "conflict",
    publication_draft_invalid: "invalid_input",
    publication_draft_client_request_conflict: "conflict",
  };
  const code = typeof candidate.message === "string" && Object.hasOwn(known, candidate.message) ? known[candidate.message] : undefined;
  if (code) return new CreatorDraftError(code);
  if (candidate.code === "PGRST301" || candidate.code === "PGRST302") return new CreatorDraftError("auth");
  return new CreatorDraftError("unknown", false);
}
function canonicalCaption(value: unknown): string {
  if (typeof value !== "string") throw new CreatorDraftError("invalid_input");
  const normalized = value.replace(/^ +| +$/g, "");
  if ([...normalized].length > 300) throw new CreatorDraftError("invalid_input");
  return normalized;
}
function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CreatorDraftError("aborted", false);
}
function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CreatorDraftError("invalid_response", false);
  return value as Record<string, unknown>;
}
function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string") throw new CreatorDraftError("invalid_response", false);
  try {
    return requireDraftUuid(value, field);
  } catch {
    throw new CreatorDraftError("invalid_response", false);
  }
}
function edgePayload(value: unknown) {
  const response = requireObject(value);
  if (response.success !== true) throw new CreatorDraftError("invalid_response", false);
  return requireObject(response.data);
}
async function edgeFailure(error: unknown): Promise<string | null> {
  if (!error || typeof error !== "object" || !("context" in error) || !(error.context instanceof Response)) return null;
  try {
    const payload = await error.context.clone().json() as unknown;
    if (!payload || typeof payload !== "object" || !("error" in payload) || typeof payload.error !== "string") return null;
    return payload.error;
  } catch {
    return null;
  }
}

type ReservedAsset = { assetId: string; uploadUrl: string; expiresAt: number; headers: Record<string, string> };
type DraftAsset = { reservation?: ReservedAsset; attemptedPut?: boolean; uploaded?: boolean; readyAssetId?: string };
type PreparedDraft = {
  fingerprint: string;
  assets: DraftAsset[];
  inFlight?: Promise<PublicationDraft>;
  result?: PublicationDraft;
};

async function fileFingerprint(files: readonly File[], signal?: AbortSignal) {
  const fingerprint: { name: string; mime: string; size: number; digest: string }[] = [];
  for (const file of files) {
    checkAbort(signal);
    const bytes = await file.arrayBuffer();
    checkAbort(signal);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    fingerprint.push({ name: file.name, mime: file.type, size: file.size, digest: Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") });
  }
  checkAbort(signal);
  return fingerprint;
}

function reservationPayload(value: unknown, owner: string, file: File): ReservedAsset {
  const data = edgePayload(value);
  const assetId = requireUuid(data.assetId, "asset_id");
  const headers = requireObject(data.headers);
  if (data.ownerId !== owner || data.method !== "PUT" || typeof data.uploadUrl !== "string" ||
    typeof data.expiresAt !== "string" || headers["Content-Type"] !== file.type || headers["If-None-Match"] !== "*" ||
    Object.keys(headers).length !== 2) throw new CreatorDraftError("invalid_response", false);
  let url: URL;
  try {
    url = new URL(data.uploadUrl);
  } catch {
    throw new CreatorDraftError("invalid_response", false);
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".r2.cloudflarestorage.com") ||
    url.username || url.password || url.port || url.hash || !url.search) throw new CreatorDraftError("invalid_response", false);
  const expiresAt = Date.parse(data.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new CreatorDraftError("invalid_response", false);
  return { assetId, uploadUrl: data.uploadUrl, expiresAt, headers: { "Content-Type": file.type, "If-None-Match": "*" } };
}
function requireReady(value: unknown, assetId: string, purpose: "post_image" | "carousel_image") {
  const data = edgePayload(value);
  if (data.assetId !== assetId || data.provider !== "r2" || data.mediaKind !== "image" || data.purpose !== purpose ||
    data.visibility !== "private" || data.status !== "ready" || data.url != null) throw new CreatorDraftError("invalid_response", false);
}

export function createCreatorGateway(client: BusinessSupabaseClient) {
  const drafts = createPublicationDraftRpcService(client, true);
  const schedules = createPublicationScheduleRpcService(() => client, true);
  const prepared = new Map<string, PreparedDraft>();
  let currentOwner: string | null = null;

  async function ownerId(signal?: AbortSignal): Promise<string> {
    checkAbort(signal);
    const { data, error } = await client.auth.getSession();
    checkAbort(signal);
    const owner = data.session?.user.id ?? null;
    if (owner !== currentOwner || error) {
      prepared.clear();
      currentOwner = owner;
    }
    if (error || !owner) throw new CreatorDraftError("auth");
    return owner;
  }
  async function requireOwner(owner: string, signal?: AbortSignal) {
    let active: string;
    try {
      active = await ownerId(signal);
    } catch {
      throw new CreatorDraftError("aborted", false);
    }
    if (active !== owner) throw new CreatorDraftError("aborted", false);
  }
  async function withOwner<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const owner = await ownerId(signal);
    const result = await operation();
    await requireOwner(owner, signal);
    return result;
  }
  async function finalize(asset: DraftAsset, purpose: "post_image" | "carousel_image", owner: string, signal?: AbortSignal): Promise<"ready" | "missing"> {
    const reservation = asset.reservation;
    if (!reservation) throw new CreatorDraftError("invalid_response", false);
    await requireOwner(owner, signal);
    const result = await client.functions.invoke("finalize-media-upload", { body: { asset_id: reservation.assetId } });
    await requireOwner(owner, signal);
    if (result.error) {
      const reason = await edgeFailure(result.error);
      if (reason === "object_missing") return "missing";
      if (reason === "object_mismatch") throw new CreatorDraftError("conflict");
      throw new CreatorDraftError("unknown", false);
    }
    requireReady(result.data, reservation.assetId, purpose);
    asset.readyAssetId = reservation.assetId;
    asset.reservation = undefined;
    return "ready";
  }
  async function upload(file: File, purpose: "post_image" | "carousel_image", asset: DraftAsset, owner: string, signal?: AbortSignal): Promise<string> {
    await requireOwner(owner, signal);
    if (asset.readyAssetId) return asset.readyAssetId;

    // A lost PUT or expired authorization can only be reconciled by the existing
    // finalize endpoint. It may return object_missing for an abandoned upload.
    if (asset.reservation && asset.reservation.expiresAt <= Date.now() && !asset.uploaded) {
      if (asset.attemptedPut && await finalize(asset, purpose, owner, signal) === "ready") return asset.readyAssetId!;
      asset.reservation = undefined;
      asset.attemptedPut = false;
    }
    if (!asset.reservation) {
      const { data, error } = await client.functions.invoke("create-media-upload", {
        body: { purpose, visibility: "private", mime_type: file.type, size_bytes: file.size, file_name: file.name },
      });
      await requireOwner(owner, signal);
      if (error) throw new CreatorDraftError("unknown", false);
      asset.reservation = reservationPayload(data, owner, file);
    }
    if (!asset.uploaded) {
      const wasAmbiguous = asset.attemptedPut === true;
      asset.attemptedPut = true;
      const result = await fetch(asset.reservation.uploadUrl, {
        method: "PUT",
        body: file,
        headers: asset.reservation.headers,
        signal,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      });
      await requireOwner(owner, signal);
      if (!result.ok && !(wasAmbiguous && result.status === 412)) {
        // A first definitive rejection is not an ambiguous successful upload.
        if (!wasAmbiguous && result.status >= 400 && result.status < 500 && ![408, 429].includes(result.status)) {
          asset.attemptedPut = false;
          if (result.status === 412) throw new CreatorDraftError("conflict");
        }
        throw new CreatorDraftError("unknown", false);
      }
      asset.uploaded = true;
    }
    if (await finalize(asset, purpose, owner, signal) === "missing") {
      asset.reservation = undefined;
      asset.uploaded = false;
      asset.attemptedPut = false;
      throw new CreatorDraftError("unknown", false);
    }
    return asset.readyAssetId!;
  }

  async function saveDraft(input: CreatorDraftInput): Promise<PublicationDraft> {
    try {
      checkAbort(input.signal);
      const files = [...input.files];
      const { clientRequestId, signal, onProgress } = input;
      const caption = canonicalCaption(input.caption);
      const owner = await ownerId(signal);
      const kind: PublicationDraftKind = files.length === 1 ? "photo" : "carousel";
      const purpose = kind === "photo" ? "post_image" : "carousel_image";
      try {
        requireDraftUuid(clientRequestId, "client_request_id");
      } catch {
        throw new CreatorDraftError("invalid_input");
      }
      if (files.length < 1 || files.length > 10 ||
        files.some(file => !file.name.trim() || "error" in validateMediaRequest(purpose, file.type, file.size, "private"))) {
        throw new CreatorDraftError("invalid_input");
      }
      // Bind the stable command to the actual content, not just names or sizes.
      const fingerprint = JSON.stringify({ caption, files: await fileFingerprint(files, signal) });
      await requireOwner(owner, signal);
      const key = JSON.stringify([owner, clientRequestId]);
      let state = prepared.get(key);
      if (state && state.fingerprint !== fingerprint) throw new CreatorDraftError("conflict");
      if (state?.result) return state.result;
      if (state?.inFlight) {
        const result = await state.inFlight;
        await requireOwner(owner, signal);
        return result;
      }
      if (!state) {
        state = { fingerprint, assets: files.map(() => ({})) };
        prepared.set(key, state);
      }
      const command = state;
      const run = (async () => {
        const ids: string[] = [];
        for (let index = 0; index < files.length; index++) {
          ids.push(await upload(files[index], purpose, command.assets[index], owner, signal));
          onProgress?.(ids.length, files.length);
        }
        await requireOwner(owner, signal);
        const draft = await drafts.createPublicationDraft({ kind, caption, clientRequestId, assetIds: ids });
        await requireOwner(owner, signal);
        if (draft.clientRequestId !== clientRequestId || draft.kind !== kind || draft.caption !== caption ||
          JSON.stringify(draft.assetIds) !== JSON.stringify(ids)) throw new CreatorDraftError("invalid_response", false);
        command.result = draft;
        return draft;
      })();
      command.inFlight = run;
      try {
        return await run;
      } finally {
        command.inFlight = undefined;
      }
    } catch (error) {
      checkAbort(input.signal);
      throw sanitized(error);
    }
  }

  async function getDraft(draftId: string, signal?: AbortSignal) {
    try {
      return await withOwner(() => drafts.getPublicationDraft(draftId, signal), signal);
    } catch (error) {
      throw sanitized(error);
    }
  }
  async function createEmptyReelDraft(input: { caption: string; clientRequestId: string; signal?: AbortSignal }) {
    try {
      const caption = canonicalCaption(input.caption);
      try { requireDraftUuid(input.clientRequestId, "client_request_id"); } catch { throw new CreatorDraftError("invalid_input"); }
      const draft = await withOwner(() => drafts.createEmptyReelDraft({ ...input, caption }), input.signal);
      if (draft.kind !== "reel" || draft.clientRequestId !== input.clientRequestId || draft.caption !== caption) throw new CreatorDraftError("invalid_response", false);
      return draft;
    } catch (error) {
      throw sanitized(error);
    }
  }
  async function listDrafts(input: DraftListInput = {}) {
    try {
      return await withOwner(() => drafts.listPublicationDrafts(input), input.signal);
    } catch (error) {
      throw sanitized(error);
    }
  }
  async function scheduleOperation<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    try {
      return await withOwner(operation, signal);
    } catch (error) {
      if (error instanceof PublicationScheduleError) throw error;
      if (error instanceof CreatorDraftError && error.code === "auth") throw new PublicationScheduleError("auth");
      throw new PublicationScheduleError(signal?.aborted || (error instanceof CreatorDraftError && error.code === "aborted") ? "aborted" : "unknown", false);
    }
  }

  return {
    listDrafts,
    getDraft,
    createEmptyReelDraft,
    saveDraft,
    listSchedules: (input: ListPublicationSchedulesInput = {}) => scheduleOperation(() => schedules.listPublicationSchedules(input), input.signal),
    schedulePublicationDraft: (input: SchedulePublicationDraftInput) => scheduleOperation(() => schedules.schedulePublicationDraft(input), input.signal),
    reschedulePublication: (input: ReschedulePublicationInput) => scheduleOperation(() => schedules.reschedulePublication(input), input.signal),
    cancelPublicationSchedule: (input: PublicationScheduleCommand) => scheduleOperation(() => schedules.cancelPublicationSchedule(input), input.signal),
    retryPublicationSchedule: (input: PublicationScheduleCommand) => scheduleOperation(() => schedules.retryPublicationSchedule(input), input.signal),
  };
}

export type CreatorGateway = ReturnType<typeof createCreatorGateway>;
