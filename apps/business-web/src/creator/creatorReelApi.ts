import { Upload } from "tus-js-client";
import {
  createReelDraftUploadController,
  createReelDraftUploadFingerprint,
  type ReelDraftUploadControllerDependencies,
} from "../../../../services/reelDraftUploadSession";
import {
  createReelDraftUploadSessionStorage,
  createReelDraftTusUrlStorage,
} from "../../../../services/reelDraftUploadSessionStorage.web";
import { isCanonicalCloudflareTusUploadUrl } from "../../../../services/cloudflareTusUrl";
import type { BusinessSupabaseClient } from "../lib/supabase";
import { CreatorDraftError, type CreatorGateway, type PublicationDraft } from "./creatorApi";

export interface CreatorReelGateway {
  capability(): Promise<{ uploadEnabled: boolean; scheduleEnabled: boolean }>;
  saveVideoDraft(input: {
    file: File;
    caption: string;
    clientRequestId: string;
    signal?: AbortSignal;
    onProgress?: (completed: number, total: number) => void;
  }): Promise<PublicationDraft>;
  purgeOwner(ownerId: string): Promise<void>;
}

const videoMimeTypes = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const maxVideoBytes = 200_000_000;
const disabled = () => ({ uploadEnabled: false, scheduleEnabled: false });
type Controller = ReturnType<typeof createReelDraftUploadController>;

function createPrivateTusUpload(blob: Blob, raw: Record<string, unknown>): Upload {
  const options = raw as ConstructorParameters<typeof Upload>[1];
  if (!options || blob.size <= 0 || blob.size > maxVideoBytes || options.uploadSize !== blob.size
    || (options.uploadUrl != null && !isCanonicalCloudflareTusUploadUrl(options.uploadUrl))
    || typeof options.fingerprint !== "function" || !options.urlStorage) {
    throw new Error("Contrato de carga de video no válido.");
  }
  return new Upload(blob, {
    ...options,
    retryDelays: options.retryDelays ?? [0, 1000, 3000, 5000],
    chunkSize: options.chunkSize ?? 5 * 1024 * 1024,
    storeFingerprintForResuming: true,
    removeFingerprintOnSuccess: false,
  });
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function recoverableAllocation(error: unknown): boolean {
  const candidate = error && typeof error === "object" ? error as {
    status?: unknown; context?: { status?: unknown }; message?: unknown;
  } : {};
  const status = Number(candidate.context?.status ?? candidate.status ?? 0);
  return !Number.isFinite(status) || status === 0 || status === 409 || status >= 500
    || /network|fetch|timeout|connection|generation/i.test(String(candidate.message ?? ""));
}

/** Browser adapter for the existing C1 private upload controller. The server
 * remains authoritative for ownership, generation fencing and processing. */
export function createCreatorReelGateway(client: BusinessSupabaseClient, gateway: CreatorGateway): CreatorReelGateway {
  const storage = createReelDraftUploadSessionStorage();
  const active = new Map<string, { ownerId: string; sessionId: string; controller: Controller }>();
  const ownerEpoch = new Map<string, number>();

  async function capability() {
    try {
      const { data, error } = await client.functions.invoke("create-stream-upload", {
        body: { purpose: "publication_draft_video", capability_only: true },
      });
      const value = data?.data;
      if (error || data?.success !== true || !value || typeof value !== "object"
        || Object.keys(value).length !== 2 || typeof value.uploadEnabled !== "boolean"
        || typeof value.scheduleEnabled !== "boolean") return disabled();
      return { uploadEnabled: value.uploadEnabled, scheduleEnabled: value.uploadEnabled && value.scheduleEnabled };
    } catch {
      return disabled();
    }
  }

  async function saveVideoDraft(input: Parameters<CreatorReelGateway["saveVideoDraft"]>[0]): Promise<PublicationDraft> {
    const { file, caption, clientRequestId, signal, onProgress } = input;
    const captionLength = Array.from(caption.trim()).length;
    if (captionLength < 1 || captionLength > 300) throw new CreatorDraftError("invalid_input");
    if (!(file instanceof Blob) || !videoMimeTypes.has(file.type.toLowerCase()) || file.size <= 0 || file.size > maxVideoBytes) {
      throw new CreatorDraftError("invalid_input");
    }
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) throw new CreatorDraftError("auth");
    const ownerId = user.id;
    const epoch = ownerEpoch.get(ownerId) ?? 0;
    async function assertOwner() {
      if (signal?.aborted || (ownerEpoch.get(ownerId) ?? 0) !== epoch) throw new DOMException("Carga interrumpida", "AbortError");
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError || data.session?.user.id !== ownerId) throw new DOMException("Sesión cambiada", "AbortError");
    }
    if (!(await capability()).uploadEnabled) throw new CreatorDraftError("forbidden");
    await assertOwner();
    const draft = await gateway.createEmptyReelDraft({ clientRequestId, caption, signal });
    await assertOwner();
    if (draft.kind !== "reel" || draft.state !== "draft" || draft.clientRequestId !== clientRequestId) {
      throw new Error("No se pudo confirmar el borrador de video.");
    }
    const sessionId = clientRequestId;
    const key = ownerId + ":" + sessionId;
    if (active.has(key)) throw new Error("La carga de este borrador ya está en curso.");
    const stored = await storage.getSession(ownerId, sessionId);
    if (stored) {
      const fingerprint = await createReelDraftUploadFingerprint({
        ownerId, sessionId, generation: stored.generation, file,
      });
      if (stored.draftId !== draft.id || stored.sourceFingerprint !== fingerprint) {
        throw new Error("Vuelve a seleccionar el mismo archivo para reanudar este borrador.");
      }
    } else if (draft.assetIds.length !== 0) {
      throw new Error("Este borrador tiene una carga existente. Reanúdala desde el navegador original.");
    }

    const dependencies: ReelDraftUploadControllerDependencies = {
      storage,
      urlStorage: createReelDraftTusUrlStorage(ownerId, sessionId),
      createTusUpload: createPrivateTusUpload,
      async allocate(request) {
        await assertOwner();
        const invoke = (generation: number, expectedAssetId: string | null) => client.functions.invoke("create-stream-upload", {
          body: {
            purpose: "publication_draft_video",
            draft_id: request.draftId,
            generation,
            expected_asset_id: expectedAssetId,
            file_name: request.fileName,
            mime_type: request.mimeType,
            size_bytes: request.sizeBytes,
          },
        });
        const first = await invoke(request.generation, request.replacesAssetId);
        await assertOwner();
        if (!first.error && first.data?.success === true && first.data.data && typeof first.data.data === "object") {
          return first.data.data;
        }
        if (!first.error || !recoverableAllocation(first.error)) throw new Error("No se pudo iniciar la carga privada.");
        // Reconcile a potentially committed reservation before replacing a
        // generation. Never replace a local guess or an unrelated asset.
        const canonical = await gateway.getDraft(request.draftId, signal);
        await assertOwner();
        if (canonical.kind !== "reel" || canonical.state !== "draft" || canonical.assetIds.length !== 1
          || !Number.isSafeInteger(canonical.videoGeneration) || (canonical.videoGeneration ?? 0) < request.generation) {
          throw new Error("No se pudo confirmar la reserva de video. Reintenta la misma carga.");
        }
        const replacement = await invoke(canonical.videoGeneration! + 1, canonical.assetIds[0]);
        await assertOwner();
        if (replacement.error || replacement.data?.success !== true
          || !replacement.data.data || typeof replacement.data.data !== "object") {
          throw new Error("No se pudo recuperar la carga. Reintenta el mismo archivo.");
        }
        return replacement.data.data;
      },
      async scheduleDelete(request) {
        await assertOwner();
        const current = await gateway.getDraft(request.draftId, signal);
        await assertOwner();
        // The replacement allocation RPC fences the original asset and
        // schedules cleanup transactionally. The client never deletes it.
        return current.kind === "reel" && current.assetIds.includes(request.assetId) ? "scheduled" : "not_found";
      },
      async waitForReady(assetId) {
        for (let attempt = 0; attempt < 90; attempt += 1) {
          await assertOwner();
          const current = await gateway.getDraft(draft.id, signal);
          if (current.kind !== "reel" || current.state !== "draft" || !current.assetIds.includes(assetId)) {
            if (attempt > 5) throw new Error("El video no pertenece a este borrador.");
          } else if (current.videoStatus === "ready") {
            return { assetId, status: "ready", hlsUrl: null, dashUrl: null, thumbnailUrl: null,
              errorCode: null, playbackMode: "publication_draft_owner_required" };
          } else if (current.videoStatus === "failed" || current.videoStatus === "deleted") {
            throw Object.assign(new Error("No se pudo procesar el video."), {
              code: current.videoErrorCode ?? "reel_draft_processing_failed", terminal: true,
            });
          }
          await delay(2000);
        }
        throw new Error("El video sigue procesándose. Reintenta para comprobar el estado.");
      },
    };
    const controller = createReelDraftUploadController(dependencies);
    active.set(key, { ownerId, sessionId, controller });
    try {
      await assertOwner();
      let state = await controller.startOrResume({ ownerId, sessionId, draftId: draft.id, file });
      for (let attempt = 0; attempt < 1800; attempt += 1) {
        await assertOwner();
        onProgress?.(state.bytesUploaded, state.source.size);
        if (state.state === "ready") {
          const committed = await gateway.getDraft(draft.id, signal);
          await assertOwner();
          if (committed.kind !== "reel" || committed.state !== "draft" || committed.videoStatus !== "ready"
            || committed.assetIds.length !== 1 || committed.assetIds[0] !== state.assetId) {
            throw new Error("No se pudo confirmar el video privado.");
          }
          return committed;
        }
        if (state.state === "error") throw new Error("No se pudo completar la carga. Reintenta con el mismo archivo.");
        await delay(1000);
        const next = await controller.restoreSession({ ownerId, sessionId });
        if (!next) throw new Error("La sesión de carga ya no está disponible.");
        state = next;
      }
      throw new Error("La carga sigue pendiente. Puedes reanudarla con el mismo archivo.");
    } catch (failure) {
      await controller.pause({ ownerId, sessionId }).catch(() => {});
      if ((ownerEpoch.get(ownerId) ?? 0) !== epoch) await storage.purgeOwner(ownerId).catch(() => {});
      throw failure;
    } finally {
      active.delete(key);
    }
  }

  async function purgeOwner(ownerId: string) {
    ownerEpoch.set(ownerId, (ownerEpoch.get(ownerId) ?? 0) + 1);
    const sessions = [...active.values()].filter(entry => entry.ownerId === ownerId);
    await Promise.allSettled(sessions.map(entry => entry.controller.remove({ ownerId, sessionId: entry.sessionId })));
    await storage.purgeOwner(ownerId);
  }

  return { capability, saveVideoDraft, purgeOwner };
}
