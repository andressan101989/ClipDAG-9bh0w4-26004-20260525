import { isCanonicalCloudflareTusUploadUrl } from './cloudflareTusUrl';

export type ReelDraftUploadState =
  | 'paused'
  | 'uploading'
  | 'uploaded'
  | 'processing'
  | 'ready'
  | 'error';

export interface ReelDraftUploadSourceIdentity {
  name:string;
  type:string;
  size:number;
  lastModified:number;
}

export interface ReelDraftUploadSession {
  version:1;
  ownerId:string;
  sessionId:string;
  draftId:string;
  generation:number;
  sourceFingerprint:string;
  source:ReelDraftUploadSourceIdentity;
  assetId:string|null;
  uploadExpiresAt:string|null;
  bytesUploaded:number;
  state:ReelDraftUploadState;
  errorCode:string|null;
}

export interface ReelDraftUploadRecord {
  session:ReelDraftUploadSession;
  blob:Blob;
}

export interface ReelDraftUploadStorage {
  getSession(ownerId:string,sessionId:string):Promise<ReelDraftUploadSession|null>;
  get(ownerId:string,sessionId:string):Promise<ReelDraftUploadRecord|null>;
  put(record:ReelDraftUploadRecord):Promise<void>;
  updateSession(session:ReelDraftUploadSession):Promise<void>;
  purgeSource(ownerId:string,sessionId:string):Promise<void>;
  purgeOwner(ownerId:string):Promise<void>;
  remove(ownerId:string,sessionId:string):Promise<void>;
}

interface TusUploadLike {
  findPreviousUploads?():Promise<unknown[]>;
  resumeFromPreviousUpload?(previous:unknown):void;
  start():void;
  abort(terminate?:boolean):Promise<void>;
}

interface ReelDraftUploadAllocation {
  assetId:string;
  uploadUrl:string;
  protocol:'tus';
  method:'PATCH';
  expiresAt:string;
  maxDurationSeconds:60;
  maxSizeBytes:number;
  generation:number;
}

export interface ReelDraftUploadControllerDependencies {
  storage:ReelDraftUploadStorage;
  now?:()=>number;
  urlStorage:{
    findAllUploads?:()=>Promise<{urlStorageKey?:unknown}[]>;
    removeUpload?:(urlStorageKey:string)=>Promise<void>;
  };
  createTusUpload:(blob:Blob,options:Record<string,unknown>)=>TusUploadLike;
  allocate:(input:{
    ownerId:string;sessionId:string;draftId:string;generation:number;
    replacesAssetId:string|null;sourceFingerprint:string;
    fileName:string;mimeType:string;sizeBytes:number;lastModified:number;
  })=>Promise<ReelDraftUploadAllocation>;
  scheduleDelete:(input:{assetId:string;ownerId:string;draftId:string;generation:number})=>Promise<string>;
  waitForReady:(assetId:string)=>Promise<{
    assetId:string;status:string;hlsUrl?:unknown;dashUrl?:unknown;thumbnailUrl?:unknown;
    errorCode?:unknown;playbackMode?:unknown;
  }>;
}

const UUID_PATTERN=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN=/^[0-9a-f]{64}$/;
const STATES=new Set<ReelDraftUploadState>([
  'paused','uploading','uploaded','processing','ready','error',
]);
const SESSION_KEYS=new Set([
  'version','ownerId','sessionId','draftId','generation','sourceFingerprint','source',
  'assetId','uploadExpiresAt','bytesUploaded','state','errorCode',
]);
const SOURCE_KEYS=new Set(['name','type','size','lastModified']);
const FORBIDDEN_PERSISTED_KEY=/(?:upload|signed|playback|hls|dash|thumbnail|provider|cloudflare|post|feed|token).*url|(?:provider|cloudflare).*uid|(?:post|feed)id|token/i;

function sourceIdentity(file:Blob):ReelDraftUploadSourceIdentity {
  const source=file as Blob&{name?:unknown;lastModified?:unknown};
  const name=typeof source.name==='string'&&source.name.trim()?source.name.trim():'blob';
  const type=typeof file.type==='string'?file.type.trim().toLowerCase():'';
  const lastModified=Number(source.lastModified??0);
  if(!name||name.length>255||/[\u0000-\u001f\u007f]/.test(name)
    ||!type||type.length>120||!Number.isSafeInteger(file.size)||file.size<=0
    ||!Number.isSafeInteger(lastModified)||lastModified<0) {
    throw new Error('invalid_reel_draft_file');
  }
  return {name,type,size:file.size,lastModified};
}

function bytesToHex(bytes:Uint8Array):string {
  return Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
}

const CONTENT_HASH_CHUNK_BYTES=1024*1024;

async function createBlobContentRoot(file:Blob):Promise<string> {
  const chunkCount=Math.ceil(file.size/CONTENT_HASH_CHUNK_BYTES);
  const chunkDigests=new Uint8Array(chunkCount*32);
  for(let index=0;index<chunkCount;index+=1) {
    const start=index*CONTENT_HASH_CHUNK_BYTES;
    const chunk=await file.slice(start,Math.min(file.size,start+CONTENT_HASH_CHUNK_BYTES)).arrayBuffer();
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',chunk));
    chunkDigests.set(digest,index*32);
  }
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256',chunkDigests)));
}

export async function createReelDraftUploadFingerprint(input:{
  ownerId:string;sessionId:string;generation:number;file:Blob;
}):Promise<string> {
  if(!UUID_PATTERN.test(input.ownerId)||!UUID_PATTERN.test(input.sessionId)
    ||!Number.isSafeInteger(input.generation)||input.generation<1) {
    throw new Error('invalid_reel_draft_fingerprint_context');
  }
  const identity=sourceIdentity(input.file);
  const contentRoot=await createBlobContentRoot(input.file);
  const payload=JSON.stringify({
    version:1,ownerId:input.ownerId,sessionId:input.sessionId,
    generation:input.generation,source:identity,contentRoot,
  });
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload));
  return bytesToHex(new Uint8Array(digest));
}

function assertExactKeys(value:Record<string,unknown>,allowed:Set<string>):void {
  for(const key of Object.keys(value)) {
    if(!allowed.has(key)||FORBIDDEN_PERSISTED_KEY.test(key)) {
      throw new Error('invalid_reel_draft_session');
    }
  }
}

export function sanitizeReelDraftUploadSession(value:unknown):ReelDraftUploadSession {
  if(!value||typeof value!=='object'||Array.isArray(value)) {
    throw new Error('invalid_reel_draft_session');
  }
  const input=value as Record<string,unknown>;
  assertExactKeys(input,SESSION_KEYS);
  if(!input.source||typeof input.source!=='object'||Array.isArray(input.source)) {
    throw new Error('invalid_reel_draft_session');
  }
  const source=input.source as Record<string,unknown>;
  assertExactKeys(source,SOURCE_KEYS);
  const assetId=input.assetId;
  const uploadExpiresAt=input.uploadExpiresAt;
  const errorCode=input.errorCode;
  const state=input.state;
  const clean:ReelDraftUploadSession={
    version:1,
    ownerId:String(input.ownerId??''),
    sessionId:String(input.sessionId??''),
    draftId:String(input.draftId??''),
    generation:Number(input.generation),
    sourceFingerprint:String(input.sourceFingerprint??''),
    source:{
      name:String(source.name??''),type:String(source.type??''),
      size:Number(source.size),lastModified:Number(source.lastModified),
    },
    assetId:assetId===null?null:String(assetId??''),
    uploadExpiresAt:uploadExpiresAt===null?null:String(uploadExpiresAt??''),
    bytesUploaded:Number(input.bytesUploaded),
    state:state as ReelDraftUploadState,
    errorCode:errorCode===null?null:String(errorCode??''),
  };
  if(input.version!==1||!UUID_PATTERN.test(clean.ownerId)||!UUID_PATTERN.test(clean.sessionId)
    ||!UUID_PATTERN.test(clean.draftId)||!Number.isSafeInteger(clean.generation)||clean.generation<1
    ||!SHA256_PATTERN.test(clean.sourceFingerprint)
    ||!clean.source.name||clean.source.name.length>255||/[\u0000-\u001f\u007f]/.test(clean.source.name)
    ||!clean.source.type||clean.source.type.length>120
    ||!Number.isSafeInteger(clean.source.size)||clean.source.size<=0
    ||!Number.isSafeInteger(clean.source.lastModified)||clean.source.lastModified<0
    ||(clean.assetId!==null&&!UUID_PATTERN.test(clean.assetId))
    ||(clean.uploadExpiresAt!==null&&!Number.isFinite(Date.parse(clean.uploadExpiresAt)))
    ||!Number.isSafeInteger(clean.bytesUploaded)||clean.bytesUploaded<0
    ||clean.bytesUploaded>clean.source.size||!STATES.has(clean.state)
    ||(clean.errorCode!==null&&(!clean.errorCode||clean.errorCode.length>120))) {
    throw new Error('invalid_reel_draft_session');
  }
  return clean;
}

function sameSource(left:ReelDraftUploadSourceIdentity,right:ReelDraftUploadSourceIdentity):boolean {
  return left.name===right.name&&left.type===right.type&&left.size===right.size
    &&left.lastModified===right.lastModified;
}

function safeErrorCode(error:unknown):string {
  const input=error&&typeof error==='object'?error as {code?:unknown}:{};
  if(typeof input.code!=='string'||!/^[A-Za-z0-9_.-]{1,120}$/.test(input.code)) {
    return 'reel_draft_upload_failed';
  }
  return input.code.toLowerCase();
}

function phaseErrorCode(phase:'upload'|'processing',error:unknown):string {
  return `${phase}.${safeErrorCode(error)}`.slice(0,120);
}

function processingErrorCode(error:unknown):string {
  const terminal=Boolean(error&&typeof error==='object'
    &&(error as {terminal?:unknown}).terminal===true);
  return `processing.${terminal?'terminal':'retryable'}.${safeErrorCode(error)}`.slice(0,120);
}

export function createReelDraftUploadController(deps:ReelDraftUploadControllerDependencies) {
  const now=deps.now??(()=>Date.now());
  const active=new Map<string,{upload:TusUploadLike;generation:number;runId:number}>();
  const startOperations=new Map<string,Promise<ReelDraftUploadSession>>();
  const stateQueues=new Map<string,Promise<void>>();
  let nextRunId=0;
  const key=(ownerId:string,sessionId:string)=>`${ownerId}:${sessionId}`;
  const clearActive=(ownerId:string,sessionId:string,generation:number,runId:number)=>{
    const activeKey=key(ownerId,sessionId);
    const running=active.get(activeKey);
    if(running?.generation===generation&&running.runId===runId) active.delete(activeKey);
  };

  const serialize=<T>(ownerId:string,sessionId:string,operation:()=>Promise<T>):Promise<T>=>{
    const stateKey=key(ownerId,sessionId);
    const previous=stateQueues.get(stateKey)??Promise.resolve();
    const result=previous.then(operation,operation);
    const tail=result.then(()=>undefined,()=>undefined);
    stateQueues.set(stateKey,tail);
    return result.finally(()=>{
      if(stateQueues.get(stateKey)===tail) stateQueues.delete(stateKey);
    });
  };

  const currentRecord=async(ownerId:string,sessionId:string,generation:number)=>{
    const record=await deps.storage.get(ownerId,sessionId);
    if(!record||record.session.ownerId!==ownerId||record.session.sessionId!==sessionId
      ||record.session.generation!==generation) return null;
    return record;
  };
  const persistCurrentUnlocked=async(
    ownerId:string,sessionId:string,generation:number,
    allowedStates:readonly ReelDraftUploadState[]|null,
    update:(session:ReelDraftUploadSession)=>ReelDraftUploadSession,
  )=>{
    const record=await currentRecord(ownerId,sessionId,generation);
    if(!record) return null;
    if(allowedStates&&!allowedStates.includes(record.session.state)) return null;
    const session=sanitizeReelDraftUploadSession(update(record.session));
    await deps.storage.updateSession(session);
    return session;
  };

  const persistCurrent=(
    ownerId:string,sessionId:string,generation:number,
    allowedStates:readonly ReelDraftUploadState[]|null,
    update:(session:ReelDraftUploadSession)=>ReelDraftUploadSession,
  )=>serialize(ownerId,sessionId,()=>persistCurrentUnlocked(
    ownerId,sessionId,generation,allowedStates,update,
  ));

  const clearTusCapabilities=async()=>{
    const records=await deps.urlStorage.findAllUploads?.()??[];
    await Promise.all(records.map(async record=>{
      if(typeof record.urlStorageKey==='string') await deps.urlStorage.removeUpload?.(record.urlStorageKey);
    }));
  };

  const requirePrivatePurge=async(operations:Promise<unknown>[])=>{
    const results=await Promise.allSettled(operations);
    if(results.some(result=>result.status==='rejected')) {
      throw new Error('reel_draft_private_purge_failed');
    }
  };

  const purgePrivateSource=async(ownerId:string,sessionId:string)=>{
    await requirePrivatePurge([
      clearTusCapabilities(),
      deps.storage.purgeSource(ownerId,sessionId),
    ]);
  };

  const startUpload=async(record:ReelDraftUploadRecord,uploadUrl:string|null)=>{
    const {session,blob}=record;
    const generation=session.generation;
    const activeKey=key(session.ownerId,session.sessionId);
    const alreadyActive=active.get(activeKey);
    if(alreadyActive?.generation===generation) return session;
    const runId=++nextRunId;
    const upload=deps.createTusUpload(blob,{
      ...(uploadUrl?{uploadUrl}:{}),
      uploadSize:blob.size,
      retryDelays:[0,1_000,3_000,5_000],
      chunkSize:5*1024*1024,
      storeFingerprintForResuming:true,
      removeFingerprintOnSuccess:false,
      urlStorage:deps.urlStorage,
      fingerprint:async()=>session.sourceFingerprint,
      metadata:{filename:session.source.name,filetype:session.source.type},
      onProgress:async(bytesUploaded:number)=>{
        await serialize(session.ownerId,session.sessionId,async()=>{
          const running=active.get(activeKey);
          if(running?.generation!==generation||running.runId!==runId) return null;
          return persistCurrentUnlocked(session.ownerId,session.sessionId,generation,['uploading'],current=>({
          ...current,bytesUploaded:Math.max(0,Math.min(current.source.size,Math.trunc(bytesUploaded))),
          state:'uploading',errorCode:null,
          }));
        });
      },
      onError:async(error:unknown)=>{
        await serialize(session.ownerId,session.sessionId,async()=>{
          const running=active.get(activeKey);
          if(running?.generation!==generation||running.runId!==runId) return null;
          clearActive(session.ownerId,session.sessionId,generation,runId);
          return persistCurrentUnlocked(session.ownerId,session.sessionId,generation,['uploading'],current=>({
            ...current,state:'error',errorCode:phaseErrorCode('upload',error),
          }));
        });
      },
      onSuccess:async()=>{
        const assetId=await serialize(session.ownerId,session.sessionId,async()=>{
          const running=active.get(activeKey);
          if(running?.generation!==generation||running.runId!==runId) return null;
          clearActive(session.ownerId,session.sessionId,generation,runId);
          const uploaded=await persistCurrentUnlocked(
            session.ownerId,session.sessionId,generation,['uploading'],current=>({
              ...current,state:'uploaded',bytesUploaded:current.source.size,errorCode:null,
            }),
          );
          if(!uploaded?.assetId) return null;
          const processing=await persistCurrentUnlocked(
            session.ownerId,session.sessionId,generation,['uploaded'],current=>({
              ...current,state:'processing',errorCode:null,
            }),
          );
          return processing?.assetId??null;
        });
        if(!assetId) return;
        try {
          const ready=await deps.waitForReady(assetId);
          if(ready.assetId!==assetId||ready.status!=='ready'
            ||ready.playbackMode!=='publication_draft_owner_required'
            ||ready.hlsUrl!==null||ready.dashUrl!==null||ready.thumbnailUrl!==null) {
            throw new Error('reel_draft_ready_invariant_failed');
          }
          const persisted=await persistCurrent(session.ownerId,session.sessionId,generation,['processing'],current=>({
            ...current,state:'ready',errorCode:null,
          }));
          if(persisted) {
            await purgePrivateSource(session.ownerId,session.sessionId).catch(()=>{
              console.warn('[ReelDraftUpload] Private source purge requires retry');
            });
          }
        } catch(error) {
          await persistCurrent(session.ownerId,session.sessionId,generation,['processing'],current=>({
            ...current,state:'error',errorCode:processingErrorCode(error),
          }));
        }
      },
    });
    const previous=(await upload.findPreviousUploads?.()??[]).filter(value=>{
      if(!value||typeof value!=='object') return false;
      return isCanonicalCloudflareTusUploadUrl((value as {uploadUrl?:unknown}).uploadUrl);
    });
    if(previous.length>0) upload.resumeFromPreviousUpload?.(previous[0]);
    active.set(activeKey,{upload,generation,runId});
    const uploading=sanitizeReelDraftUploadSession({...session,state:'uploading',errorCode:null});
    try {
      await deps.storage.updateSession(uploading);
    } catch(error) {
      clearActive(session.ownerId,session.sessionId,generation,runId);
      await upload.abort(false).catch(()=>{});
      throw error;
    }
    upload.start();
    return uploading;
  };

  const reconcileProcessing=async(record:ReelDraftUploadRecord):Promise<ReelDraftUploadSession>=>{
    const {ownerId,sessionId,generation,assetId}=record.session;
    if(!assetId) throw new Error('reel_draft_asset_not_linked');
    if(record.session.state==='uploaded'||(record.session.state==='error'
      &&record.session.errorCode?.startsWith('processing.')===true)) {
      await persistCurrent(ownerId,sessionId,generation,['uploaded','error'],current=>({
        ...current,state:'processing',errorCode:null,
      }));
    }
    try {
      const ready=await deps.waitForReady(assetId);
      if(ready.assetId!==assetId||ready.status!=='ready'
        ||ready.playbackMode!=='publication_draft_owner_required'
        ||ready.hlsUrl!==null||ready.dashUrl!==null||ready.thumbnailUrl!==null) {
        throw Object.assign(new Error('reel_draft_ready_invariant_failed'),{
          code:'reel_draft_ready_invariant_failed',terminal:true,
        });
      }
      const completed=await persistCurrent(ownerId,sessionId,generation,['processing'],current=>({
        ...current,state:'ready',errorCode:null,
      }));
      if(!completed) throw new Error('reel_draft_upload_stale');
      await purgePrivateSource(ownerId,sessionId);
      return completed;
    } catch(error) {
      const failed=await persistCurrent(ownerId,sessionId,generation,['processing'],current=>({
        ...current,state:'error',errorCode:processingErrorCode(error),
      }));
      if(!failed) throw error;
      return failed;
    }
  };

  const startOrResumeInternal=async(input:{
    ownerId:string;sessionId:string;draftId:string;file:Blob;
  }):Promise<ReelDraftUploadSession>=>{
    if(!UUID_PATTERN.test(input.ownerId)||!UUID_PATTERN.test(input.sessionId)||!UUID_PATTERN.test(input.draftId)) {
      throw new Error('invalid_reel_draft_upload_context');
    }
    const identity=sourceIdentity(input.file);
    const storedSession=await deps.storage.getSession(input.ownerId,input.sessionId);
    if(storedSession?.state==='ready') {
      await purgePrivateSource(input.ownerId,input.sessionId);
      return sanitizeReelDraftUploadSession(storedSession);
    }
    let record=await deps.storage.get(input.ownerId,input.sessionId);
    if(record) record={session:sanitizeReelDraftUploadSession(record.session),blob:record.blob};
    if(!record&&storedSession) throw new Error('reel_draft_blob_missing');
    if(record&&(record.session.ownerId!==input.ownerId||record.session.sessionId!==input.sessionId
      ||record.session.draftId!==input.draftId||!sameSource(record.session.source,identity))) {
      throw new Error('reel_draft_upload_session_conflict');
    }
    if(record) {
      const resumedFingerprint=await createReelDraftUploadFingerprint({
        ownerId:input.ownerId,sessionId:input.sessionId,generation:record.session.generation,file:input.file,
      });
      if(resumedFingerprint!==record.session.sourceFingerprint) {
        throw new Error('reel_draft_upload_session_conflict');
      }
    }
    if(record?.session.state==='ready') {
      await purgePrivateSource(input.ownerId,input.sessionId);
      return record.session;
    }
    if(record&&(record.session.state==='uploaded'||record.session.state==='processing')) {
      return reconcileProcessing(record);
    }
    const processingRetryable=record?.session.state==='error'
      &&record.session.errorCode?.startsWith('processing.')===true
      &&record.session.errorCode?.startsWith('processing.terminal.')!==true;
    if(record&&processingRetryable) return reconcileProcessing(record);
    const processingFailed=record?.session.state==='error'
      &&record.session.errorCode?.startsWith('processing.terminal.')===true;
    if(record&&!processingFailed&&record.session.uploadExpiresAt!==null
      &&Date.parse(record.session.uploadExpiresAt)>now()) {
      const running=active.get(key(input.ownerId,input.sessionId));
      if(running?.generation===record.session.generation) return record.session;
      return startUpload(record,null);
    }

    const previous=record?.session??null;
    const requestedGeneration=previous?.assetId===null&&previous.uploadExpiresAt===null
      ?previous.generation
      :(previous?.generation??0)+1;
    const uploadBlob=record?.blob??input.file;
    const requestedFingerprint=await createReelDraftUploadFingerprint({
      ownerId:input.ownerId,sessionId:input.sessionId,generation:requestedGeneration,file:uploadBlob,
    });
    if(!record) {
      const provisional=sanitizeReelDraftUploadSession({
        version:1,ownerId:input.ownerId,sessionId:input.sessionId,draftId:input.draftId,
        generation:requestedGeneration,sourceFingerprint:requestedFingerprint,source:identity,
        assetId:null,uploadExpiresAt:null,bytesUploaded:0,state:'paused',errorCode:null,
      });
      record={session:provisional,blob:uploadBlob};
      await deps.storage.put(record);
    }
    if(previous?.assetId) {
      const activeUpload=active.get(key(input.ownerId,input.sessionId));
      if(activeUpload?.generation===previous.generation) {
        active.delete(key(input.ownerId,input.sessionId));
        await activeUpload.upload.abort(false).catch(()=>{});
      }
      const deletion=await deps.scheduleDelete({
        assetId:previous.assetId,ownerId:input.ownerId,draftId:input.draftId,
        generation:previous.generation,
      });
      if(!['scheduled','delete_pending','deleted','not_found'].includes(deletion)) {
        throw new Error('reel_draft_replacement_cleanup_failed');
      }
    }
    const allocation=await deps.allocate({
      ownerId:input.ownerId,sessionId:input.sessionId,draftId:input.draftId,generation:requestedGeneration,
      replacesAssetId:previous?.assetId??null,sourceFingerprint:requestedFingerprint,
      fileName:identity.name,mimeType:identity.type,sizeBytes:identity.size,
      lastModified:identity.lastModified,
    });
    if(!UUID_PATTERN.test(allocation.assetId)||allocation.protocol!=='tus'||allocation.method!=='PATCH'
      ||!Number.isSafeInteger(allocation.generation)||allocation.generation<requestedGeneration
      ||allocation.generation>1_000_000||allocation.maxDurationSeconds!==60
      ||allocation.maxSizeBytes<identity.size||!Number.isFinite(Date.parse(allocation.expiresAt))
      ||Date.parse(allocation.expiresAt)<=now()||!isCanonicalCloudflareTusUploadUrl(allocation.uploadUrl)) {
      throw new Error('invalid_reel_draft_upload_contract');
    }
    const generation=allocation.generation;
    const sourceFingerprint=generation===requestedGeneration
      ?requestedFingerprint
      :await createReelDraftUploadFingerprint({
        ownerId:input.ownerId,sessionId:input.sessionId,generation,file:uploadBlob,
      });
    const next=sanitizeReelDraftUploadSession({
      version:1,ownerId:input.ownerId,sessionId:input.sessionId,draftId:input.draftId,
      generation,sourceFingerprint,source:identity,assetId:allocation.assetId,
      uploadExpiresAt:allocation.expiresAt,bytesUploaded:0,state:'paused',errorCode:null,
    });
    await deps.storage.updateSession(next);
    record={session:next,blob:uploadBlob};
    return startUpload(record,allocation.uploadUrl);
  };

  return {
    async restoreSession(input:{ownerId:string;sessionId:string}):Promise<ReelDraftUploadSession|null> {
      if(!UUID_PATTERN.test(input.ownerId)||!UUID_PATTERN.test(input.sessionId)) return null;
      const stored=await deps.storage.getSession(input.ownerId,input.sessionId);
      if(stored?.state==='ready') await purgePrivateSource(input.ownerId,input.sessionId);
      return stored?sanitizeReelDraftUploadSession(stored):null;
    },
    async restore(input:{ownerId:string;sessionId:string}):Promise<ReelDraftUploadRecord|null> {
      if(!UUID_PATTERN.test(input.ownerId)||!UUID_PATTERN.test(input.sessionId)) return null;
      const record=await deps.storage.get(input.ownerId,input.sessionId);
      if(!record||record.session.ownerId!==input.ownerId||record.session.sessionId!==input.sessionId) return null;
      return {session:sanitizeReelDraftUploadSession(record.session),blob:record.blob};
    },

    async remove(input:{ownerId:string;sessionId:string}):Promise<void> {
      const activeKey=key(input.ownerId,input.sessionId);
      const running=active.get(activeKey);
      active.delete(activeKey);
      await requirePrivatePurge([
        running?.upload.abort(false)??Promise.resolve(),
        clearTusCapabilities(),
        deps.storage.remove(input.ownerId,input.sessionId),
      ]);
    },

    async startOrResume(input:{ownerId:string;sessionId:string;draftId:string;file:Blob}):Promise<ReelDraftUploadSession> {
      const operationKey=key(input.ownerId,input.sessionId);
      const existing=startOperations.get(operationKey);
      if(existing) return existing;
      const operation=startOrResumeInternal(input);
      startOperations.set(operationKey,operation);
      try { return await operation; }
      finally {
        if(startOperations.get(operationKey)===operation) startOperations.delete(operationKey);
      }
    },

    async pause(input:{ownerId:string;sessionId:string}):Promise<ReelDraftUploadSession> {
      const activeKey=key(input.ownerId,input.sessionId);
      const running=active.get(activeKey);
      if(!running) {
        const record=await deps.storage.get(input.ownerId,input.sessionId);
        if(record?.session.state==='paused') return sanitizeReelDraftUploadSession(record.session);
        throw new Error('reel_draft_upload_not_active');
      }
      active.delete(activeKey);
      await running.upload.abort(false);
      const paused=await persistCurrent(input.ownerId,input.sessionId,running.generation,['uploading'],current=>({
        ...current,state:'paused',errorCode:null,
      }));
      if(!paused) throw new Error('reel_draft_upload_stale');
      return paused;
    },
  };
}
