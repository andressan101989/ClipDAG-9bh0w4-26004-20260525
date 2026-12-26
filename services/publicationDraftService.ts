import { getSupabaseClient } from '@/template';
import {
  getMediaUrl,
  uploadMediaFromBlob,
  uploadMediaFromSource,
  type CanonicalUploadSource,
  type MediaAssetDescriptor,
} from '@/services/mediaService';

import { createPublicationDraftRpcService, requireDraftUuid as requireUuid, type PublicationDraftKind, type PublicationDraft } from '@/shared/publication/draftRpc';
export type { PublicationDraftKind, PublicationDraftState, PublicationDraftComposition, PublicationDraftVideoStatus, PublicationDraft, PublicationDraftPage, PublicationDraftContent } from '@/shared/publication/draftRpc';

const supabase = getSupabaseClient();
const preparedDraftPublications = new Map<string, {
  draftId: string;
  revision: number;
  publicAssetIds: string[];
  inFlight?: Promise<string>;
}>();

function draftPublishCommandConflict():Error&{code:'draft_publish_command_conflict'} {
  return Object.assign(new Error('draft_publish_command_conflict'), {
    code:'draft_publish_command_conflict' as const,
  });
}

function isAmbiguousDraftPublishError(error:unknown):boolean {
  if(!error||typeof error!=='object') return true;
  const candidate=error as {code?:unknown;status?:unknown;message?:unknown};
  const code=typeof candidate.code==='string'?candidate.code:'';
  const status=typeof candidate.status==='number'?candidate.status:0;
  const message=typeof candidate.message==='string'?candidate.message.toLowerCase():'';
  if(code==='draft_publish_command_conflict'||message==='draft_publish_command_conflict') return false;
  if(status>=500||/network|fetch|timeout|connection|aborted/.test(message)) return true;
  return !code;
}

export async function uploadPublicationDraftSources(
  kind: PublicationDraftKind,
  sources: CanonicalUploadSource[],
  signal?: AbortSignal,
  onProgress?:(assets:readonly MediaAssetDescriptor[])=>Promise<void>|void,
): Promise<MediaAssetDescriptor[]> {
  if (kind === 'reel' || (kind === 'photo' && sources.length !== 1) || (kind === 'carousel' && (sources.length < 2 || sources.length > 10))) {
    throw new Error('invalid_draft_source_set');
  }
  const uploaded: MediaAssetDescriptor[] = [];
  for (const source of sources) {
    uploaded.push(await uploadPublicationDraftSource(kind,source,signal));
    await onProgress?.([...uploaded]);
  }
  return uploaded;
}

/** Internal canonical primitive used to resume a partially uploaded carousel. */
export async function uploadPublicationDraftSource(
  kind:PublicationDraftKind,
  source:CanonicalUploadSource,
  signal?:AbortSignal,
):Promise<MediaAssetDescriptor> {
  if (kind === 'reel') throw new Error('reel_draft_uses_stream_upload');
  return uploadMediaFromSource({
    source,purpose:kind==='photo'?'post_image':'carousel_image',
    visibility:'private',signal,
  });
}

export const { createPublicationDraft, getPublicationDraft, listPublicationDrafts, updatePublicationDraft, deletePublicationDraft } = createPublicationDraftRpcService(supabase);

async function materializePrivateDraftAsset(input: {
  assetId: string;
  kind: PublicationDraftKind;
  signal?: AbortSignal;
}): Promise<MediaAssetDescriptor> {
  const signedSource = await getMediaUrl(requireUuid(input.assetId, 'asset_id'));
  const response = await fetch(signedSource, { method: 'GET', signal: input.signal });
  if (!response.ok) throw new Error(`draft_source_fetch_${response.status}`);
  const blob = await response.blob();
  const mimeType = (response.headers.get('content-type') || blob.type || 'image/jpeg').split(';')[0].trim();
  if (!mimeType.startsWith('image/')) throw new Error('draft_source_mime_invalid');
  return uploadMediaFromBlob({
    blob,
    mimeType,
    fileName: `draft-${input.assetId}.${mimeType === 'image/png' ? 'png' : 'jpg'}`,
    purpose: input.kind === 'photo' ? 'post_image' : 'carousel_image',
    visibility: 'public',
    signal: input.signal,
  });
}

export async function publishPublicationDraft(input: {
  draft: PublicationDraft;
  clientCommandId: string;
  signal?: AbortSignal;
}): Promise<string> {
  if (input.draft.kind === 'reel') throw new Error('reel_draft_publication_not_supported');
  const commandId = requireUuid(input.clientCommandId, 'client_command_id');
  if (input.draft.state === 'published' && input.draft.publishedPostId) {
    preparedDraftPublications.delete(commandId);
    return input.draft.publishedPostId;
  }
  if (input.draft.state !== 'draft') throw new Error('draft_not_publishable');
  const existing = preparedDraftPublications.get(commandId);
  if (existing && (existing.draftId !== input.draft.id || existing.revision !== input.draft.revision)) {
    throw draftPublishCommandConflict();
  }
  if(existing?.inFlight) return existing.inFlight;
  const prepared=existing??{
    draftId:input.draft.id,
    revision:input.draft.revision,
    publicAssetIds:[],
  };
  if(!existing) preparedDraftPublications.set(commandId,prepared);
  const publicAssetIds = [...prepared.publicAssetIds];
  if (publicAssetIds.length > input.draft.assetIds.length) {
    throw draftPublishCommandConflict();
  }
  const operation=(async()=>{
    for (let index = publicAssetIds.length; index < input.draft.assetIds.length; index += 1) {
      const materialized = await materializePrivateDraftAsset({
        assetId: input.draft.assetIds[index], kind: input.draft.kind, signal: input.signal,
      });
      publicAssetIds.push(materialized.assetId);
      // Persist each completed index before the next upload. Ambiguous retries
      // reuse these assets and the same publish arguments.
      preparedDraftPublications.set(commandId,prepared);
      prepared.publicAssetIds=[...publicAssetIds];
    }
    const { data, error } = await supabase.rpc('publish_my_publication_draft_v1', {
      p_draft_id: input.draft.id,
      p_expected_revision: input.draft.revision,
      p_client_command_id: commandId,
      p_public_asset_ids: publicAssetIds,
    });
    if (error) throw error;
    const postId = requireUuid(String(data ?? ''), 'post_id');
    preparedDraftPublications.delete(commandId);
    return postId;
  })();
  prepared.inFlight=operation;
  try {
    return await operation;
  } catch(error) {
    if(preparedDraftPublications.get(commandId)===prepared) {
      if(isAmbiguousDraftPublishError(error)) prepared.inFlight=undefined;
      else preparedDraftPublications.delete(commandId);
    }
    throw error;
  }
}
