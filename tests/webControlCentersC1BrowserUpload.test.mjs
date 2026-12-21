import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root=path.resolve(import.meta.dirname,'..');
const sessionPath=path.join(root,'services','reelDraftUploadSession.ts');
const webStoragePath=path.join(root,'services','reelDraftUploadSessionStorage.web.ts');
const tusUrlPath=path.join(root,'services','cloudflareTusUrl.ts');
const ownerA='10000000-0000-4000-8000-000000000001';
const ownerB='10000000-0000-4000-8000-000000000002';
const draftId='20000000-0000-4000-8000-000000000001';
const oldAssetId='30000000-0000-4000-8000-000000000001';
const newAssetId='30000000-0000-4000-8000-000000000002';
const sessionId='40000000-0000-4000-8000-000000000001';
const uploadUrl='https://upload.videodelivery.net/tus/abcdef0123456789abcdef0123456789?tusv2=true';

function compile(source,filename){
  return ts.transpileModule(source,{
    fileName:filename,
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
  }).outputText;
}

function loadSessionModule(){
  const tusUrlModule={exports:{}};
  vm.runInNewContext(compile(readFileSync(tusUrlPath,'utf8'),'cloudflareTusUrl.ts'),{
    module:tusUrlModule,exports:tusUrlModule.exports,URL,
  },{filename:'cloudflareTusUrl.js'});
  const source=readFileSync(sessionPath,'utf8');
  const module={exports:{}};
  vm.runInNewContext(compile(source,'reelDraftUploadSession.ts'),{
    module,exports:module.exports,console,URL,Blob,TextEncoder,TextDecoder,
    AbortController,DOMException,setTimeout,clearTimeout,structuredClone,
    crypto:globalThis.crypto,
    require(specifier){
      if(specifier==='./cloudflareTusUrl') return tusUrlModule.exports;
      if(specifier==='@/services/reelDraftUploadSessionStorage') return {};
      if(specifier==='@/services/streamService') return {};
      throw new Error(`Unexpected C1 session dependency: ${specifier}`);
    },
  },{filename:'reelDraftUploadSession.js'});
  return module.exports;
}

function file(overrides={}){
  const blob=new Blob([overrides.bytes??'private reel bytes'],{type:'video/mp4'});
  Object.defineProperties(blob,{
    name:{value:overrides.name??'draft-reel.mp4'},
    lastModified:{value:overrides.lastModified??1_799_000_000_000},
  });
  return blob;
}

function session(overrides={}){
  return {
    version:1,ownerId:ownerA,sessionId,draftId,generation:1,
    sourceFingerprint:'a'.repeat(64),
    source:{name:'draft-reel.mp4',type:'video/mp4',size:18,lastModified:1_799_000_000_000},
    assetId:oldAssetId,uploadExpiresAt:'2026-11-08T13:30:00.000Z',bytesUploaded:5,
    state:'paused',errorCode:null,...overrides,
  };
}

function deferred(){
  let resolve,reject;
  const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});
  return {promise,resolve,reject};
}

function memoryStorage(initial=[]){
  const records=new Map(initial.map(record=>[`${record.session.ownerId}:${record.session.sessionId}`,structuredClone(record)]));
  return {
    records,
    async getSession(ownerId,valueSessionId){
      return records.get(`${ownerId}:${valueSessionId}`)?.session??null;
    },
    async get(ownerId,valueSessionId){
      const record=records.get(`${ownerId}:${valueSessionId}`)??null;
      return record?.blob instanceof Blob?record:null;
    },
    async put(record){
      records.set(`${record.session.ownerId}:${record.session.sessionId}`,record);
    },
    async updateSession(nextSession){
      const storageKey=`${nextSession.ownerId}:${nextSession.sessionId}`;
      const record=records.get(storageKey);
      if(!record) throw new Error('reel_draft_session_not_found');
      records.set(storageKey,{session:nextSession,blob:record.blob});
    },
    async purgeSource(ownerId,valueSessionId){
      const storageKey=`${ownerId}:${valueSessionId}`;
      const record=records.get(storageKey);
      if(record) records.set(storageKey,{session:record.session,blob:null});
    },
    async purgeOwner(ownerId){
      for(const storageKey of [...records.keys()]) {
        if(storageKey.startsWith(`${ownerId}:`)) records.delete(storageKey);
      }
    },
    async remove(ownerId,valueSessionId){records.delete(`${ownerId}:${valueSessionId}`);},
  };
}

function harness(api,{
  initial=[],now='2026-11-08T13:00:00.000Z',pollResult,allocationGeneration=null,
  waitForReadyImpl=null,
}={}){
  const storage=memoryStorage(initial);
  const uploads=[];
  const allocations=[];
  const deletions=[];
  const previous=[];
  const ready=pollResult??{
    assetId:newAssetId,status:'ready',progress:100,durationSeconds:20,width:1080,height:1920,
    hlsUrl:null,dashUrl:null,thumbnailUrl:null,errorCode:null,readyAt:'2026-11-08T13:02:00.000Z',
    playbackMode:'publication_draft_owner_required',
  };
  class FakeUpload{
    constructor(blob,options){
      this.file=blob;this.options=options;this.aborts=[];this.resumed=null;
      uploads.push(this);
    }
    async findPreviousUploads(){return previous;}
    resumeFromPreviousUpload(value){this.resumed=value;}
    start(){this.started=true;}
    async abort(terminate){this.aborts.push(terminate);}
  }
  const urlStorage={
    async findAllUploads(){return previous;},
    async findUploadsByFingerprint(){return previous;},
    async addUpload(){return 'tus-record';},
    async removeUpload(recordKey){
      const index=previous.findIndex(record=>record.urlStorageKey===recordKey);
      if(index>=0) previous.splice(index,1);
    },
  };
  const controller=api.createReelDraftUploadController({
    storage,
    now:()=>Date.parse(now),
    createTusUpload:(blob,options)=>new FakeUpload(blob,options),
    urlStorage,
    async allocate(input){
      allocations.push(structuredClone(input));
      return {assetId:newAssetId,uploadUrl,protocol:'tus',method:'PATCH',
        expiresAt:'2026-11-08T13:45:00.000Z',maxDurationSeconds:60,maxSizeBytes:200_000_000,
        generation:allocationGeneration??input.generation};
    },
    async scheduleDelete(input){deletions.push(structuredClone(input));return 'scheduled';},
    async waitForReady(assetId){
      if(waitForReadyImpl) return waitForReadyImpl(assetId,{...ready,assetId});
      return {...ready,assetId};
    },
  });
  return {controller,storage,urlStorage,uploads,allocations,deletions,previous};
}

test('C1 browser upload modules and Creator Studio reuse the canonical Blob controller',()=>{
  assert.equal(existsSync(sessionPath),true);
  assert.equal(existsSync(webStoragePath),true);
  const sessionSource=readFileSync(sessionPath,'utf8');
  const storageSource=readFileSync(webStoragePath,'utf8');
  const webSource=readFileSync(path.join(root,'apps/business-web/src/creator/creatorReelApi.ts'),'utf8');
  assert.doesNotMatch(sessionSource,/expo-file-system|new\s+File\s*\(/);
  assert.match(sessionSource,/Blob|File/);
  assert.match(storageSource,/indexedDB\.open|IDBDatabase/);
  assert.match(storageSource,/Blob/);
  assert.doesNotMatch(storageSource,/AsyncStorage|signedUrl|playbackUrl|providerUid/i);
  assert.match(webSource,/createReelDraftUploadController\(dependencies\)/);
  assert.match(webSource,/options\.uploadUrl\s*!=\s*null/);
});

test('source fingerprint is deterministic and fenced by owner, session, generation, and file identity',async()=>{
  const api=loadSessionModule();
  assert.equal(typeof api.createReelDraftUploadFingerprint,'function');
  const input={ownerId:ownerA,sessionId,generation:1,file:file()};
  const first=await api.createReelDraftUploadFingerprint(input);
  const replay=await api.createReelDraftUploadFingerprint(input);
  assert.match(first,/^[0-9a-f]{64}$/);
  assert.equal(replay,first);
  assert.notEqual(await api.createReelDraftUploadFingerprint({...input,ownerId:ownerB}),first);
  assert.notEqual(await api.createReelDraftUploadFingerprint({...input,sessionId:'40000000-0000-4000-8000-000000000002'}),first);
  assert.notEqual(await api.createReelDraftUploadFingerprint({...input,generation:2}),first);
  assert.notEqual(await api.createReelDraftUploadFingerprint({...input,file:file({lastModified:1_799_000_000_001})}),first);
  assert.notEqual(
    await api.createReelDraftUploadFingerprint({...input,file:file({bytes:'PRIVATE REEL BYTES'})}),
    first,
    'equal metadata with different bytes must never share a resumable TUS fingerprint',
  );
});

test('equal file metadata with different bytes is rejected before resuming the stored TUS resource',async()=>{
  const api=loadSessionModule();
  const storedBlob=file();
  const storedFingerprint=await api.createReelDraftUploadFingerprint({
    ownerId:ownerA,sessionId,generation:1,file:storedBlob,
  });
  const stored=session({sourceFingerprint:storedFingerprint,state:'paused'});
  const h=harness(api,{initial:[{session:stored,blob:storedBlob}]});
  const differentBytes=file({bytes:'PRIVATE REEL BYTES'});
  await assert.rejects(
    h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:differentBytes}),
    /reel_draft_upload_session_conflict/,
  );
  assert.equal(h.allocations.length,0);
  assert.equal(h.uploads.length,0);
});

test('persisted session sanitizer rejects capability and delivery fields',()=>{
  const api=loadSessionModule();
  const clean=api.sanitizeReelDraftUploadSession(session());
  assert.equal(clean.ownerId,ownerA);
  const encoded=JSON.stringify(clean).toLowerCase();
  for(const forbidden of ['uploadurl','signedurl','playbackurl','hlsurl','dashurl','thumbnailurl','provideruid','cloudflareuid','postid','feedid','token']){
    assert.equal(encoded.includes(forbidden),false,`persisted session leaked ${forbidden}`);
  }
  assert.throws(()=>api.sanitizeReelDraftUploadSession({...session(),uploadUrl}),/invalid_reel_draft_session/);
  assert.throws(()=>api.sanitizeReelDraftUploadSession({...session(),hlsUrl:'https://private.example/test.m3u8'}),/invalid_reel_draft_session/);
});

test('unexpired paused browser session resumes the stored TUS resource without allocating again',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const stored=session({
    state:'paused',
    sourceFingerprint:await api.createReelDraftUploadFingerprint({ownerId:ownerA,sessionId,generation:1,file:blob}),
  });
  const h=harness(api,{initial:[{session:stored,blob}]});
  h.previous.push({uploadUrl,parallelUploadUrls:null,metadata:{},size:blob.size,creationTime:'2026-11-08T12:55:00.000Z'});
  const result=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(h.allocations.length,0);
  assert.equal(h.deletions.length,0);
  assert.equal(h.uploads.length,1);
  assert.equal(h.uploads[0].file,(await h.storage.get(ownerA,sessionId)).blob,
    'resume must use the Blob already persisted in the owner-scoped store');
  assert.equal(await h.uploads[0].file.text(),await blob.text());
  assert.equal(h.uploads[0].resumed?.uploadUrl,uploadUrl);
  assert.equal(h.uploads[0].started,true);
  assert.equal(result.generation,1);
  assert.equal(result.state,'uploading');
  assert.equal(result.assetId,oldAssetId);
});

test('tampered persisted TUS URL is never resumed or used as a PATCH target',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const stored=session({
    state:'paused',
    sourceFingerprint:await api.createReelDraftUploadFingerprint({ownerId:ownerA,sessionId,generation:1,file:blob}),
  });
  const h=harness(api,{initial:[{session:stored,blob}]});
  h.previous.push({
    uploadUrl:'https://attacker.example/tus/stolen-private-reel',parallelUploadUrls:null,
    metadata:{},size:blob.size,creationTime:'2026-11-08T12:55:00.000Z',
  });
  await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(h.uploads.length,1);
  assert.equal(h.uploads[0].resumed,null);
  assert.equal(h.uploads[0].started,true);
});

test('ready and processing reloads never restart TUS or allocate another asset',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const fingerprint=await api.createReelDraftUploadFingerprint({ownerId:ownerA,sessionId,generation:1,file:blob});
  const readyHarness=harness(api,{initial:[{session:session({state:'ready',sourceFingerprint:fingerprint}),blob}]});
  const ready=await readyHarness.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(ready.state,'ready');
  assert.equal(readyHarness.uploads.length,0);
  assert.equal(readyHarness.allocations.length,0);

  const processingHarness=harness(api,{initial:[{session:session({state:'processing',sourceFingerprint:fingerprint}),blob}]});
  const processing=await processingHarness.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(processing.state,'ready');
  assert.equal(processingHarness.uploads.length,0);
  assert.equal(processingHarness.allocations.length,0);
});

test('READY recovery retries local capability purge even after the private Blob is already gone',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const fingerprint=await api.createReelDraftUploadFingerprint({
    ownerId:ownerA,sessionId,generation:1,file:blob,
  });
  const h=harness(api,{initial:[{session:session({state:'ready',sourceFingerprint:fingerprint}),blob}]});
  h.previous.push({
    urlStorageKey:`${ownerA}:${sessionId}:${fingerprint}`,uploadUrl,
    parallelUploadUrls:null,metadata:{},size:blob.size,creationTime:'2026-11-08T13:00:00.000Z',
  });
  const originalRemove=h.urlStorage.removeUpload;
  let failCapabilityPurge=true;
  h.urlStorage.removeUpload=async key=>{
    if(failCapabilityPurge) {
      failCapabilityPurge=false;
      throw new Error('transient_tus_store_failure');
    }
    return originalRemove(key);
  };

  await assert.rejects(
    h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob}),
    /reel_draft_private_purge_failed/,
  );
  assert.equal(await h.storage.get(ownerA,sessionId),null,
    'the Blob purge must run even when TUS capability cleanup fails');
  assert.equal((await h.storage.getSession(ownerA,sessionId)).state,'ready');
  assert.equal(h.previous.length,1);

  const recovered=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(recovered.state,'ready');
  assert.equal(h.previous.length,0,'the next READY recovery must retry capability cleanup');
  assert.equal(h.uploads.length,0);
  assert.equal(h.allocations.length,0);
});

test('processing failure retries with an exact next-generation replacement, not the completed TUS resource',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const fingerprint=await api.createReelDraftUploadFingerprint({ownerId:ownerA,sessionId,generation:1,file:blob});
  const failed=session({
    state:'error',errorCode:'processing.terminal.provider_failed',sourceFingerprint:fingerprint,
  });
  const h=harness(api,{initial:[{session:failed,blob}]});
  const result=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(h.deletions.length,1);
  assert.equal(h.allocations.length,1);
  assert.equal(h.allocations[0].generation,2);
  assert.equal(h.uploads.length,1);
  assert.equal(result.generation,2);
});

test('transient processing poll failure reconciles the same asset instead of allocating a replacement',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const fingerprint=await api.createReelDraftUploadFingerprint({
    ownerId:ownerA,sessionId,generation:1,file:blob,
  });
  let polls=0;
  const h=harness(api,{
    initial:[{session:session({state:'processing',sourceFingerprint:fingerprint}),blob}],
    waitForReadyImpl:async(_assetId,ready)=>{
      polls+=1;
      if(polls===1) throw new Error('reel_draft_processing_timeout');
      return ready;
    },
  });

  const first=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(first.state,'error');
  assert.match(first.errorCode,/^processing\.retryable\./);
  assert.equal(h.allocations.length,0);
  assert.equal(h.deletions.length,0);

  const recovered=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(recovered.state,'ready');
  assert.equal(recovered.assetId,oldAssetId);
  assert.equal(h.allocations.length,0);
  assert.equal(h.deletions.length,0);
});

test('canonical terminal processing failure is explicitly fenced before replacement is allowed',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const fingerprint=await api.createReelDraftUploadFingerprint({
    ownerId:ownerA,sessionId,generation:1,file:blob,
  });
  const terminal=Object.assign(new Error('provider rejected media'),{
    code:'transcode_failed',terminal:true,
  });
  const h=harness(api,{
    initial:[{session:session({state:'processing',sourceFingerprint:fingerprint}),blob}],
    waitForReadyImpl:async()=>{throw terminal;},
  });

  const failed=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(failed.state,'error');
  assert.equal(failed.errorCode,'processing.terminal.transcode_failed');
  assert.equal(h.allocations.length,0,'the observing call must not replace before terminal state is persisted');
});

test('initial Blob persistence is proven before any remote allocation',async()=>{
  const api=loadSessionModule();
  const storage=memoryStorage();
  storage.put=async()=>{throw Object.assign(new Error('quota exceeded'),{name:'QuotaExceededError'});};
  const allocations=[];
  const controller=api.createReelDraftUploadController({
    storage,now:()=>Date.parse('2026-11-08T13:00:00.000Z'),urlStorage:{},
    createTusUpload(){throw new Error('tus_must_not_start');},
    async allocate(input){allocations.push(input);throw new Error('allocation_must_not_run');},
    async scheduleDelete(){throw new Error('delete_must_not_run');},
    async waitForReady(){throw new Error('poll_must_not_run');},
  });
  await assert.rejects(
    controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:file()}),
    /quota exceeded/,
  );
  assert.equal(allocations.length,0,'allocation before durable Blob persistence creates an orphan');
});

test('pause uses abort(false) and preserves Blob, offset, fingerprint, and resumable URL record',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const h=harness(api);
  const started=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  h.uploads[0].options.onProgress(9,blob.size);
  await Promise.resolve();
  const paused=await h.controller.pause({ownerId:ownerA,sessionId});
  assert.deepEqual(h.uploads[0].aborts,[false]);
  assert.equal(paused.state,'paused');
  assert.equal(paused.bytesUploaded,9);
  const persisted=await h.storage.get(ownerA,sessionId);
  assert.equal(persisted.blob,blob);
  assert.match(persisted.session.sourceFingerprint,/^[0-9a-f]{64}$/);
  assert.equal(started.assetId,newAssetId);
});

test('same-generation delayed progress cannot undo pause and late progress cannot regress ready',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const storage=memoryStorage();
  const gate=deferred();
  let delayProgress=false;
  const originalUpdate=storage.updateSession;
  storage.updateSession=async next=>{
    if(delayProgress&&next.state==='uploading'&&next.bytesUploaded===9) await gate.promise;
    return originalUpdate(next);
  };
  const uploads=[];
  const controller=api.createReelDraftUploadController({
    storage,now:()=>Date.parse('2026-11-08T13:00:00.000Z'),urlStorage:{},
    createTusUpload(_blob,options){
      const upload={options,async findPreviousUploads(){return [];},start(){},async abort(){}};
      uploads.push(upload);return upload;
    },
    async allocate(input){return {assetId:newAssetId,uploadUrl,protocol:'tus',method:'PATCH',
      expiresAt:'2026-11-08T13:45:00.000Z',maxDurationSeconds:60,maxSizeBytes:200_000_000,
      generation:input.generation};},
    async scheduleDelete(){return 'scheduled';},
    async waitForReady(assetId){return {assetId,status:'ready',hlsUrl:null,dashUrl:null,thumbnailUrl:null,
      playbackMode:'publication_draft_owner_required'};},
  });
  await controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  delayProgress=true;
  const lateProgress=uploads[0].options.onProgress(9,blob.size);
  const pausedPromise=controller.pause({ownerId:ownerA,sessionId});
  gate.resolve();
  await Promise.all([lateProgress,pausedPromise]);
  assert.equal((await storage.get(ownerA,sessionId)).session.state,'paused');

  await controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  await uploads[1].options.onSuccess();
  await uploads[1].options.onProgress(10,blob.size);
  assert.equal((await storage.getSession(ownerA,sessionId)).state,'ready');
  assert.equal(await storage.get(ownerA,sessionId),null);
});

test('concurrent resume is idempotent and starts exactly one TUS writer',async()=>{
  const api=loadSessionModule();
  const h=harness(api);
  const blob=file();
  const [first,second]=await Promise.all([
    h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob}),
    h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob}),
  ]);
  assert.equal(h.allocations.length,1);
  assert.equal(h.uploads.length,1);
  assert.equal(first.assetId,second.assetId);
  assert.equal(first.generation,second.generation);
});

test('upload completion advances uploaded to processing to ready without persisting playback URLs',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const h=harness(api);
  await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  h.previous.push({urlStorageKey:`${ownerA}:${sessionId}:${'a'.repeat(64)}`,uploadUrl,
    parallelUploadUrls:null,metadata:{},size:blob.size,creationTime:'2026-11-08T13:00:00.000Z'});
  const seen=[];
  const originalUpdate=h.storage.updateSession;
  h.storage.updateSession=async next=>{seen.push(next.state);await originalUpdate(next);};
  await h.uploads[0].options.onSuccess();
  await Promise.resolve();
  await Promise.resolve();
  const persisted=await h.storage.getSession(ownerA,sessionId);
  assert.deepEqual(seen.slice(-3),['uploaded','processing','ready']);
  assert.equal(persisted.state,'ready');
  assert.equal(persisted.errorCode,null);
  assert.equal(await h.storage.get(ownerA,sessionId),null,'READY must purge the private browser Blob');
  assert.equal(h.previous.length,0,'READY must purge the persisted TUS write capability');
  assert.doesNotMatch(JSON.stringify(persisted),/m3u8|mpd|thumbnail|signed|token/i);
});

test('confirmed local removal aborts the writer and purges session, Blob, and TUS capability',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const h=harness(api);
  await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  h.previous.push({urlStorageKey:`${ownerA}:${sessionId}:${'b'.repeat(64)}`,uploadUrl,
    parallelUploadUrls:null,metadata:{},size:blob.size,creationTime:'2026-11-08T13:00:00.000Z'});
  await h.controller.remove({ownerId:ownerA,sessionId});
  assert.deepEqual(h.uploads[0].aborts,[false]);
  assert.equal(await h.storage.getSession(ownerA,sessionId),null);
  assert.equal(await h.storage.get(ownerA,sessionId),null);
  assert.equal(h.previous.length,0);
});

test('confirmed removal still purges session and Blob when TUS capability cleanup fails',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const h=harness(api);
  await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  h.previous.push({
    urlStorageKey:`${ownerA}:${sessionId}:${'c'.repeat(64)}`,uploadUrl,
    parallelUploadUrls:null,metadata:{},size:blob.size,creationTime:'2026-11-08T13:00:00.000Z',
  });
  h.urlStorage.removeUpload=async()=>{throw new Error('transient_tus_store_failure');};

  await assert.rejects(
    h.controller.remove({ownerId:ownerA,sessionId}),
    /reel_draft_private_purge_failed/,
  );
  assert.equal(await h.storage.getSession(ownerA,sessionId),null);
  assert.equal(await h.storage.get(ownerA,sessionId),null);
});

test('expired session schedules exact old asset before one replacement allocation',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const stored=session({
    uploadExpiresAt:'2026-11-08T12:59:59.000Z',state:'paused',
    sourceFingerprint:await api.createReelDraftUploadFingerprint({ownerId:ownerA,sessionId,generation:1,file:blob}),
  });
  const h=harness(api,{initial:[{session:stored,blob}]});
  const result=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.deepEqual(h.deletions,[{assetId:oldAssetId,ownerId:ownerA,draftId,generation:1}]);
  assert.equal(h.allocations.length,1);
  assert.equal(h.allocations[0].replacesAssetId,oldAssetId);
  assert.equal(h.allocations[0].generation,2);
  assert.equal(result.assetId,newAssetId);
  assert.equal(result.generation,2);
});

test('ambiguous allocation recovery may advance the generation without weakening its fingerprint fence',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const h=harness(api,{allocationGeneration:2});
  const result=await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(result.generation,2);
  assert.equal(result.sourceFingerprint,await api.createReelDraftUploadFingerprint({
    ownerId:ownerA,sessionId,generation:2,file:blob,
  }));
  assert.equal(h.allocations[0].generation,1,'the adapter owns server reconciliation');
});

test('callbacks from an expired generation cannot overwrite its replacement',async()=>{
  const api=loadSessionModule();
  const blob=file();
  let now='2026-11-08T12:50:00.000Z';
  const storage=memoryStorage();
  const uploads=[];
  let allocationCount=0;
  class FakeUpload{
    constructor(_blob,options){this.options=options;uploads.push(this);}
    async findPreviousUploads(){return [];}
    resumeFromPreviousUpload(){}
    start(){}
    async abort(){}
  }
  const controller=api.createReelDraftUploadController({
    storage,now:()=>Date.parse(now),urlStorage:{async findUploadsByFingerprint(){return [];},async addUpload(){},async removeUpload(){}},
    createTusUpload:(source,options)=>new FakeUpload(source,options),
    allocate:async input=>({assetId:allocationCount++===0?oldAssetId:newAssetId,uploadUrl,protocol:'tus',method:'PATCH',
      expiresAt:allocationCount===1?'2026-11-08T12:55:00.000Z':'2026-11-08T13:45:00.000Z',
      maxDurationSeconds:60,maxSizeBytes:200_000_000,generation:input.generation}),
    scheduleDelete:async()=> 'scheduled',
    waitForReady:async assetId=>({assetId,status:'ready',hlsUrl:null,dashUrl:null,thumbnailUrl:null}),
  });
  await controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  now='2026-11-08T13:00:00.000Z';
  await controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:blob});
  assert.equal(uploads.length,2);
  uploads[0].options.onProgress(999,1000);
  await uploads[0].options.onError(new Error('late old generation error'));
  await Promise.resolve();
  const persisted=await storage.get(ownerA,sessionId);
  assert.equal(persisted.session.generation,2);
  assert.equal(persisted.session.assetId,newAssetId);
  assert.notEqual(persisted.session.bytesUploaded,999);
  assert.notEqual(persisted.session.errorCode,'late old generation error');
});

test('session identity is owner scoped and cannot cross account boundaries',async()=>{
  const api=loadSessionModule();
  const blob=file();
  const h=harness(api,{initial:[{session:session(),blob}]});
  const result=await h.controller.restore({ownerId:ownerB,sessionId});
  assert.equal(result,null);
  assert.equal(h.allocations.length,0);
  assert.equal(h.uploads.length,0);
});

test('browser controller never uses network outside injected allocation/poll/TUS adapters',async()=>{
  const api=loadSessionModule();
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error('unexpected_external_network');};
  try{
    const h=harness(api);
    await h.controller.startOrResume({ownerId:ownerA,sessionId,draftId,file:file()});
    assert.equal(h.uploads.length,1);
  }finally{
    globalThis.fetch=originalFetch;
  }
});
