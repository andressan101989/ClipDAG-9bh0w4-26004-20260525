import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

import {
  canonicalCloudflareTusLocation,
  cloudflareTusProvisionRetryDelayMs,
  classifyCloudflareTusFailure,
} from '../supabase/functions/create-stream-upload/premiumTusContract.mjs';

const root=path.resolve(import.meta.dirname,'..');
const read=relative=>readFileSync(path.join(root,relative),'utf8');
const ownerId='10000000-0000-4000-8000-000000000001';
const otherOwnerId='10000000-0000-4000-8000-000000000002';
const draftId='20000000-0000-4000-8000-000000000001';
const assetId='30000000-0000-4000-8000-000000000001';
const providerUid='abcdef0123456789abcdef0123456789';
const providerTusUrl=`https://upload.cloudflarestream.com/tus/${providerUid}?tusv2=true`;
const grant={
  hlsUrl:'https://customer-test.cloudflarestream.com/signed-token/manifest/video.m3u8',
  dashUrl:'https://customer-test.cloudflarestream.com/signed-token/manifest/video.mpd',
  thumbnailUrl:'https://customer-test.cloudflarestream.com/signed-token/thumbnails/thumbnail.jpg',
  expiresAt:new Date(Date.now()+300_000).toISOString(),
};

function compile(source,filename){
  return ts.transpileModule(source,{
    fileName:filename,
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
  }).outputText;
}

function execute(source,filename,modules={},globals={}){
  const module={exports:{}};
  vm.runInNewContext(compile(source,filename),{
    module,exports:module.exports,Request,Response,Headers,URL,crypto,console,
    TextEncoder,TextDecoder,AbortController,AbortSignal,atob,btoa,setTimeout,clearTimeout,
    ...globals,
    require(specifier){
      if(Object.hasOwn(modules,specifier)) return modules[specifier];
      throw new Error(`Unexpected module in ${filename}: ${specifier}`);
    },
  },{filename});
  return module.exports;
}

const json=(body,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{'Content-Type':'application/json'},
});

async function post(handler,body){
  const response=await handler(new Request('https://edge.test',{
    method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},
    body:JSON.stringify(body),
  }));
  return{response,body:await response.json()};
}

function mutationResult(result){
  const chain={
    eq(){return chain;},in(){return chain;},select(){return chain;},limit(){return chain;},
    maybeSingle:async()=>result,
    then(resolve,reject){return Promise.resolve(result).then(resolve,reject);},
  };
  return chain;
}

function decodeTusMetadata(value){
  return Object.fromEntries(String(value).split(',').map(entry=>{
    const [key,encoded]=entry.split(' ');
    return[key,encoded?Buffer.from(encoded,'base64').toString('utf8'):''];
  }));
}

function loadCreateUpload({enabled=true,authorized=true,user={id:ownerId},scheduleEnabled=false,capabilityError=null}={}){
  let handler;
  const providerCalls=[],rpcCalls=[],callerRpcCalls=[],updates=[];
  const caller={async rpc(name,args){
    callerRpcCalls.push({name,args:structuredClone(args)});
    if(name==='get_my_publication_reel_schedule_capability_v1') return{data:scheduleEnabled,error:capabilityError};
    return{data:authorized,error:null};
  }};
  const db={
    async rpc(name,args){
      rpcCalls.push({name,args:structuredClone(args)});
      if(name==='schedule_video_asset_deletion_v1') return{data:'scheduled',error:null};
      if(/publication_draft.*(?:reel|video).*upload/i.test(name)) {
        return{data:{status:'created',asset_id:assetId,generation:1},error:null};
      }
      return{data:'created',error:null};
    },
    from(table){
      assert.equal(table,'video_assets');
      return{update(values){
        updates.push(structuredClone(values));
        return mutationResult({data:{id:assetId,status:String(values.status??'pending')},error:null});
      }};
    },
  };
  execute(read('supabase/functions/create-stream-upload/index.ts'),'create-stream-upload.ts',{
    '../_shared/businessMediaAuth.ts':{
      businessActorHasAdvertiserOwnerMediaAccess:async()=>false,
      businessActorHasAnyCapability:async()=>false,
      isUuid:value=>/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(value)),
    },
    '../_shared/mediaAuth.ts':{
      authenticatedClient:()=>caller,authenticatedUser:async()=>user,admin:()=>db,corsHeaders:{},json,
    },
    '../_shared/premiumStreamSecurity.ts':{
      CREATOR_PREMIUM_STREAM_PURPOSE:'creator_premium_video',
      STORY_STREAM_PURPOSE:'story_video',
      PUBLICATION_DRAFT_VIDEO_STREAM_PURPOSE:'publication_draft_video',
      isPrivateStreamPurpose:value=>[
        'creator_premium_video','story_video','publication_draft_video',
      ].includes(value),
      privateStreamMaxDurationSeconds:value=>value==='story_video'?15:value==='creator_premium_video'?180:60,
    },
    './premiumTusContract.mjs':{
      canonicalCloudflareTusLocation,cloudflareTusProvisionRetryDelayMs,classifyCloudflareTusFailure,
    },
    '../_shared/stream.ts':{
      CREATOR_PREMIUM_STREAM_MAX_DURATION_SECONDS:180,
      STREAM_MAX_DURATION_SECONDS:60,
      STREAM_MAX_SIZE_BYTES:200_000_000,
      StreamProviderError:class StreamProviderError extends Error{
        constructor(code,httpStatus=502,transient=false){super(code);this.code=code;this.httpStatus=httpStatus;this.transient=transient;}
      },
      deleteStreamVideo:async()=>({accepted:true,alreadyAbsent:false,requestId:null}),
      verifyStreamVideoAbsent:async()=>({absent:true,requestId:null}),
      safeFilename:value=>String(value??'video'),
      sanitizeProviderError:error=>({code:error?.code??'provider_error',message:error?.code??'provider_error',status:error?.httpStatus??502}),
      streamApiBase:()=> 'https://api.cloudflare.test/accounts/account/stream',
      streamFetch:async()=>{throw new Error('public_stream_path_forbidden');},
      streamToken:()=> 'test-token',
      validateStreamMime:value=>['video/mp4','video/quicktime','video/webm'].includes(String(value))?String(value):null,
      validateStreamSize:value=>Number(value)>0&&Number(value)<=200_000_000?Number(value):null,
    },
  },{
    crypto:{randomUUID:()=>assetId},
    fetch:async(url,init)=>{
      providerCalls.push({
        url:String(url),method:init.method,
        headers:Object.fromEntries(new Headers(init.headers).entries()),
      });
      return new Response(null,{status:201,headers:{Location:providerTusUrl,'stream-media-id':providerUid}});
    },
    Deno:{
      env:{get:name=>name==='PUBLICATION_DRAFT_VIDEO_UPLOADS_ENABLED'?(enabled?'true':'false')
        :name==='DENO_DEPLOYMENT_ID'?'deployment':undefined},
      serve(fn){handler=fn;},
    },
  });
  return{handler,providerCalls,rpcCalls,callerRpcCalls,updates};
}

const reelUpload={
  purpose:'publication_draft_video',draft_id:draftId,
  mime_type:'video/mp4',size_bytes:10_485_760,file_name:'draft-reel.mp4',
};

test('authenticated Reel upload capability reads canonical policy only when enabled and never allocates',async()=>{
  for(const enabled of [false,true]){
    const loaded=loadCreateUpload({enabled});
    const {response,body}=await post(loaded.handler,{purpose:'publication_draft_video',capability_only:true});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'private, no-store');
    assert.deepEqual(body,{success:true,data:{uploadEnabled:enabled,scheduleEnabled:false}});
    for(const key of ['providerCalls','rpcCalls','updates'])assert.equal(loaded[key].length,0);
    assert.equal(loaded.callerRpcCalls.length,enabled?1:0);
    if(enabled) assert.equal(loaded.callerRpcCalls[0].name,'get_my_publication_reel_schedule_capability_v1');
  }
  for(const [value,error,expected] of [[true,null,true],[true,{code:'PGRST202'},false],['true',null,false]]){
    const loaded=loadCreateUpload({enabled:true,scheduleEnabled:value,capabilityError:error});
    const result=await post(loaded.handler,{purpose:'publication_draft_video',capability_only:true});
    assert.deepEqual(result.body,{success:true,data:{uploadEnabled:true,scheduleEnabled:expected}});
    assert.equal(loaded.callerRpcCalls.length,1);
    for(const key of ['providerCalls','rpcCalls','updates'])assert.equal(loaded[key].length,0);
  }
  for(const body of [
    {purpose:'publication_draft_video',capability_only:false},
    {purpose:'feed_video',capability_only:true},
    {purpose:'publication_draft_video',capability_only:true,draft_id:draftId},
    {capability_only:true},
    null,
    [],
  ]){
    const loaded=loadCreateUpload({enabled:true});
    const result=await post(loaded.handler,body);
    assert.equal(result.response.status,400);
    for(const key of ['providerCalls','rpcCalls','callerRpcCalls','updates'])assert.equal(loaded[key].length,0);
  }
  const signedOut=loadCreateUpload({user:null});
  const unauthorized=await post(signedOut.handler,{purpose:'publication_draft_video',capability_only:true});
  assert.equal(unauthorized.response.status,401);
  for(const key of ['providerCalls','rpcCalls','callerRpcCalls','updates'])assert.equal(signedOut[key].length,0);
});

test('publication draft video is a first-class signed-private purpose with a 60-second ceiling',()=>{
  const helper=execute(
    read('supabase/functions/_shared/premiumStreamSecurity.ts'),
    'premiumStreamSecurity.ts',
    {'./stream.ts':{
      STREAM_MAX_DURATION_SECONDS:60,
      StreamProviderError:class StreamProviderError extends Error{},
      durationOrNull:value=>Number.isFinite(Number(value))?Number(value):null,
      positiveDimensionOrNull:value=>Number.isInteger(Number(value))?Number(value):null,
      progressOrNull:value=>Number.isFinite(Number(value))?Number(value):null,
    }},
    {Deno:{env:{get:()=>undefined}}},
  );
  assert.equal(helper.isPrivateStreamPurpose('publication_draft_video'),true);
  assert.equal(helper.privateStreamMaxDurationSeconds('publication_draft_video'),60);
  const unsigned=helper.reconcilePrivateStreamVideo({
    uid:providerUid,status:{state:'ready',pctComplete:100},readyToStream:true,
    requireSignedURLs:false,duration:42,
  },providerUid,'publication_draft_video',60);
  assert.equal(unsigned.status,'failed');
  assert.match(unsigned.error_code,/draft|signed/i);
});

test('reel draft upload is feature-gated before reservation or provider access',async()=>{
  const host=loadCreateUpload({enabled:false});
  const result=await post(host.handler,reelUpload);
  assert.equal(result.response.status,503);
  assert.equal(result.body.error,'publication_draft_video_uploads_disabled');
  assert.equal(host.rpcCalls.length,0);
  assert.equal(host.providerCalls.length,0);
});

test('enabled reel draft allocation authorizes the draft and provisions only private TUS',async()=>{
  const denied=loadCreateUpload({enabled:true,authorized:false});
  assert.equal((await post(denied.handler,reelUpload)).response.status,403);
  assert.equal(denied.rpcCalls.length,0);
  assert.equal(denied.providerCalls.length,0);

  const host=loadCreateUpload({enabled:true});
  const result=await post(host.handler,reelUpload);
  assert.equal(result.response.status,200);
  assert.equal(result.response.headers.get('Cache-Control'),'private, no-store');
  assert.equal(result.response.headers.get('Pragma'),'no-cache');
  assert.equal(result.body.data.protocol,'tus');
  assert.equal(result.body.data.method,'PATCH');
  assert.equal(result.body.data.maxDurationSeconds,60);
  assert.equal(result.body.data.assetId,assetId);
  assert.equal(result.body.data.draftId,draftId);
  assert.equal(result.body.data.generation,1);
  assert.equal(host.callerRpcCalls.length,1);
  assert.match(host.callerRpcCalls[0].name,/publication_draft.*(?:reel|video).*upload/i);
  assert.deepEqual(host.callerRpcCalls[0].args,{p_draft_id:draftId});
  assert.equal(host.rpcCalls.some(call=>call.args?.p_owner_id===ownerId&&call.args?.p_draft_id===draftId),true);
  assert.equal(host.providerCalls.length,1);
  const metadata=decodeTusMetadata(host.providerCalls[0].headers['upload-metadata']);
  assert.equal(metadata.requiresignedurls,'');
  assert.equal(metadata.maxDurationSeconds,'60');
  assert.equal(metadata.purpose,'publication_draft_video');
  assert.equal(metadata.draft_id,draftId);
  assert.equal(metadata.asset_id,assetId);
  assert.doesNotMatch(JSON.stringify(host.updates),/upload\.cloudflarestream|upload\.videodelivery/i);
});

function rowsChain(rows){
  const filters=[];
  const chain={
    select(){return chain;},eq(field,value){filters.push([field,value]);return chain;},limit(){return chain;},
    maybeSingle:async()=>({data:rows.find(row=>filters.every(([field,value])=>row[field]===value))??null,error:null}),
    then(resolve,reject){
      return Promise.resolve({data:rows.filter(row=>filters.every(([field,value])=>row[field]===value)),error:null})
        .then(resolve,reject);
    },
  };
  return chain;
}

const draft={
  id:draftId,kind:'reel',state:'draft',revision:2,asset_ids:[assetId],video_status:'ready',
};
const link={asset_id:assetId,owner_id:ownerId,entity_type:'publication_draft',entity_id:draftId,slot:'media',position:0};
const asset={
  id:assetId,owner_id:ownerId,purpose:'publication_draft_video',provider:'cloudflare_stream',
  visibility:'private',status:'ready',deleted_at:null,cloudflare_uid:providerUid,
  hls_url:null,dash_url:null,thumbnail_url:null,provider_metadata:{require_signed_urls:true},
  duration_seconds:42,max_duration_seconds:60,
};

function loadPlayback({ownedDraft=draft,links=[link],assets=[asset],user={id:ownerId}}={}){
  let handler,privilegedReads=0;
  const rpcCalls=[],grantCalls=[];
  const caller={
    async rpc(name,args){
      rpcCalls.push({name,args:structuredClone(args)});
      if(/publication_draft/i.test(name)) return{data:ownedDraft,error:null};
      return{data:null,error:{code:'unexpected_rpc'}};
    },
    from(){throw new Error('ordinary table read forbidden for reel draft preview');},
  };
  const db={from(table){
    privilegedReads++;
    return rowsChain(table==='video_asset_links'?links:assets);
  }};
  execute(read('supabase/functions/get-stream-playback/index.ts'),'get-stream-playback.ts',{
    '../_shared/publishedReelPlayback.ts':{getPublishedReelPlaybackGrant:()=>{throw new Error('unexpected_published_reel_grant');}},
    '../_shared/mediaAuth.ts':{
      authenticatedUser:async()=>user,authenticatedClient:()=>caller,admin:()=>db,corsHeaders:{},json,
    },
    '../_shared/premiumStreamSecurity.ts':{
      CREATOR_PREMIUM_STREAM_PURPOSE:'creator_premium_video',
      STORY_STREAM_PURPOSE:'story_video',
      PUBLICATION_DRAFT_VIDEO_STREAM_PURPOSE:'publication_draft_video',
      isPrivateStreamPurpose:value=>[
        'creator_premium_video','story_video','publication_draft_video',
      ].includes(value),
      reconcilePrivateStreamVideo:()=>({}),
      createPrivateStreamPlaybackGrant:async input=>{grantCalls.push(input);return grant;},
      createPremiumStreamPlaybackGrant:async input=>{grantCalls.push(input);return grant;},
    },
    '../_shared/stream.ts':{
      isUuid:value=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value),
      monotonicStreamUpdates:()=>null,reconcileStreamVideo:()=>({}),
      sanitizeProviderError:()=>({code:'unavailable',status:503}),
      streamCustomerCode:()=> 'test',streamFetch:async()=>{throw new Error('network_forbidden');},
    },
  },{Deno:{serve(fn){handler=fn;}}});
  return{
    rpcCalls,grantCalls,reads:()=>privilegedReads,
    async call(body={draft_id:draftId}){return post(handler,body);},
  };
}

test('owner-only READY reel draft preview returns an ephemeral no-store grant',async()=>{
  const host=loadPlayback();
  const result=await host.call();
  assert.equal(result.response.status,200);
  assert.equal(result.response.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(result.body,{success:true,data:{draftId,assetId,...grant}});
  assert.equal(host.rpcCalls.length,1);
  assert.deepEqual(host.rpcCalls[0].args,{p_draft_id:draftId});
  assert.equal(host.grantCalls.length,1);
  assert.doesNotMatch(JSON.stringify(result.body),new RegExp(providerUid));
  assert.doesNotMatch(JSON.stringify(result.body),/provider_metadata|owner_id|upload/i);
});

for(const [label,options,expected] of [
  ['missing owner-visible draft',{ownedDraft:null},404],
  ['wrong kind',{ownedDraft:{...draft,kind:'photo'}},403],
  ['ambiguous links',{links:[link,link]},409],
  ['wrong link owner',{links:[{...link,owner_id:otherOwnerId}]},403],
  ['wrong asset owner',{assets:[{...asset,owner_id:otherOwnerId}]},403],
  ['public asset',{assets:[{...asset,visibility:'public'}]},403],
  ['wrong purpose',{assets:[{...asset,purpose:'story_video'}]},403],
  ['processing asset',{assets:[{...asset,status:'processing'}]},409],
  ['unsigned asset',{assets:[{...asset,provider_metadata:{require_signed_urls:false}}]},403],
  ['durable playback URL',{assets:[{...asset,hls_url:'https://public.example/raw.m3u8'}]},403],
]) test(`reel draft preview rejects ${label} without signing`,async()=>{
  const host=loadPlayback(options);
  const result=await host.call();
  assert.equal(result.response.status,expected);
  assert.equal(host.grantCalls.length,0);
  assert.doesNotMatch(JSON.stringify(result.body),/https:|provider_metadata|owner_id/);
});

test('generic webhook reconciliation remains monotonic for every shared private purpose',()=>{
  const source=read('supabase/functions/stream-webhook/index.ts');
  assert.match(source,/isPrivateStreamPurpose\s*\(\s*asset\.purpose\s*\)/);
  assert.match(source,/reconcilePrivateStreamVideo\s*\(/);
  assert.match(source,/\['deleted','delete_pending'\]\.includes\(asset\.status\)/);
  assert.doesNotMatch(source,/publication_draft_video[\s\S]{0,200}(?:hls_url|dash_url|thumbnail_url)\s*:/i);
});

test('cleanup consumer recognizes reel draft video without introducing a second cleanup authority',()=>{
  const source=read('supabase/functions/cleanup-stale-media-uploads/index.ts');
  assert.match(source,/publication_draft_video/);
  assert.doesNotMatch(source,/create\s+table|new\s+(?:Reel|PublicationDraft)Cleanup|reelCleanup/i);
});
