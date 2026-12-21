/* eslint-disable import/no-unresolved */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from 'npm:@aws-sdk/client-s3@3.637.0';
import { getSignedUrl } from 'npm:@aws-sdk/s3-request-presigner@3.637.0';

export const R2_PUT_URL_TTL_SECONDS=300;

function required(name:string):string {
  const value=Deno.env.get(name)?.trim();
  if(!value) throw new Error(`missing_${name.toLowerCase()}`);
  return value;
}
export const R2_PUBLIC_BUCKET=()=>required('R2_PUBLIC_BUCKET');
export const R2_PRIVATE_BUCKET=()=>required('R2_PRIVATE_BUCKET');
export const R2_PUBLIC_BASE_URL=()=>required('R2_PUBLIC_BASE_URL').replace(/\/+$/,'');
export function r2Client() {
  return new S3Client({
    region:'auto',
    endpoint:`https://${required('CLOUDFLARE_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials:{accessKeyId:required('R2_ACCESS_KEY_ID'),secretAccessKey:required('R2_SECRET_ACCESS_KEY')},
  });
}
export const signPutIfAbsent=(bucket:string,key:string,mime:string,metadata:Record<string,string>)=>getSignedUrl(
  r2Client(),
  new PutObjectCommand({Bucket:bucket,Key:key,ContentType:mime,Metadata:metadata,IfNoneMatch:'*'}),
  {
    expiresIn:R2_PUT_URL_TTL_SECONDS,
    signableHeaders:new Set(['content-type','if-none-match']),
    unhoistableHeaders:new Set(['x-amz-meta-sha256']),
  },
);
export const signGet=(bucket:string,key:string,expiresIn=300)=>getSignedUrl(r2Client(),new GetObjectCommand({Bucket:bucket,Key:key}),{expiresIn});
export const signHead=(bucket:string,key:string,expiresIn=60)=>getSignedUrl(r2Client(),new HeadObjectCommand({Bucket:bucket,Key:key}),{expiresIn});
export const signDelete=(bucket:string,key:string,expiresIn=60)=>getSignedUrl(r2Client(),new DeleteObjectCommand({Bucket:bucket,Key:key}),{expiresIn});
const r2AbortSignal=(signal?:AbortSignal|null)=>{
  const timeout=AbortSignal.timeout(15_000);
  return signal?AbortSignal.any([signal,timeout]):timeout;
};
export const headObject=(bucket:string,key:string,signal?:AbortSignal|null)=>r2Client().send(
  new HeadObjectCommand({Bucket:bucket,Key:key}),
  {abortSignal:r2AbortSignal(signal)},
);
export const deleteObject=(bucket:string,key:string,signal?:AbortSignal|null)=>r2Client().send(
  new DeleteObjectCommand({Bucket:bucket,Key:key}),
  {abortSignal:r2AbortSignal(signal)},
);
function safeR2RequestId(result:unknown):string|null {
  if(!result||typeof result!=='object'||!('$metadata' in result)) return null;
  const metadata=(result as {$metadata?:{requestId?:unknown}}).$metadata;
  const value=typeof metadata?.requestId==='string'?metadata.requestId.trim():'';
  return /^[A-Za-z0-9._:-]{1,128}$/.test(value)?value:null;
}
export async function deleteObjectWithReceipt(
  bucket:string,key:string,signal?:AbortSignal|null,
):Promise<{
  accepted:boolean;
  alreadyAbsent:boolean;
  requestId:string|null;
}> {
  try {
    const result=await deleteObject(bucket,key,signal);
    return {accepted:true,alreadyAbsent:false,requestId:safeR2RequestId(result)};
  } catch(error) {
    if(isR2NotFound(error)) return {accepted:true,alreadyAbsent:true,requestId:safeR2RequestId(error)};
    throw error;
  }
}
export async function verifyObjectAbsent(
  bucket:string,key:string,signal?:AbortSignal|null,
):Promise<{
  absent:boolean;
  requestId:string|null;
}> {
  try {
    const result=await headObject(bucket,key,signal);
    return {absent:false,requestId:safeR2RequestId(result)};
  } catch(error) {
    if(isR2NotFound(error)) return {absent:true,requestId:safeR2RequestId(error)};
    throw error;
  }
}
type R2ReadableBody={
  getReader?:()=>ReadableStreamDefaultReader<Uint8Array>;
  stream?:()=>ReadableStream<Uint8Array>;
  [Symbol.asyncIterator]?:()=>AsyncIterator<Uint8Array>;
  destroy?:()=>unknown;
};

/** Bound consumption itself: ContentLength is advisory, never an allocation authority. */
async function readObjectBody(body:unknown,maxBytes:number,declared:number,signal:AbortSignal):Promise<Uint8Array> {
  if(!body) throw new Error('r2_object_empty');
  const candidate=body as R2ReadableBody;
  // AWS browser/Deno bodies are streams (or Blob.stream()); Node bodies are async iterables.
  const stream=typeof candidate.getReader==='function'?candidate:
    typeof candidate.stream==='function'?candidate.stream():null;
  const reader=stream?.getReader?.();
  const iterator=!reader&&typeof candidate[Symbol.asyncIterator]==='function'
    ?candidate[Symbol.asyncIterator]!():null;
  if(!reader&&!iterator) throw new Error('r2_object_unreadable');
  let stopped=false;
  const stop=()=>{
    if(stopped) return;
    stopped=true;
    try {
      // Cancellation must not itself keep an aborted/oversized request alive.
      if(!reader) candidate.destroy?.();
      const pending=reader?reader.cancel():iterator?.return?.();
      void Promise.resolve(pending).catch(()=>{});
    } catch { /* Preserve the bounded reader's sanitized failure. */ }
  };
  const abortError=()=>Object.assign(new Error('r2_object_read_aborted'),{name:'AbortError'});
  const next=async()=>{
    if(signal.aborted) throw abortError();
    let onAbort!:()=>void;
    const aborted=new Promise<never>((_resolve,reject)=>{
      onAbort=()=>{stop();reject(abortError());};
      signal.addEventListener('abort',onAbort,{once:true});
    });
    try {return await Promise.race([reader?reader.read():iterator!.next(),aborted]);}
    finally {signal.removeEventListener('abort',onAbort);}
  };
  try {
    if(signal.aborted) throw abortError();
    if(declared>maxBytes) throw new Error('r2_object_too_large');
    let bytes=new Uint8Array(Math.min(maxBytes,64*1024));
    let size=0;
    while(true) {
      if(signal.aborted) throw abortError();
      const part=await next();
      if(signal.aborted) throw abortError();
      if(part.done) break;
      if(!(part.value instanceof Uint8Array)) throw new Error('r2_object_unreadable');
      if(part.value.byteLength>maxBytes-size) throw new Error('r2_object_too_large');
      const needed=size+part.value.byteLength;
      if(needed>bytes.length) {
        const grown=new Uint8Array(Math.min(maxBytes,Math.max(needed,bytes.length*2)));
        grown.set(bytes);bytes=grown;
      }
      // Copy only accepted bytes; neither chunk count nor backing buffers can grow unbounded.
      bytes.set(part.value,size);size=needed;
    }
    if(!size) throw new Error('r2_object_empty');
    return bytes.slice(0,size);
  } catch(error) {stop();throw error;}
  finally {
    try {reader?.releaseLock();} catch { /* A pending cancelled read may retain its lock briefly. */ }
  }
}

type R2SignedOperation='get_if_match'|'get'|'put_if_absent';
type R2SignedStage='presign'|'request'|'response'|'body';

function r2AbortFailure(signal:AbortSignal):Error {
  const timeout=signal.reason?.name==='TimeoutError';
  return Object.assign(new Error(timeout?'r2_provider_timeout':'r2_provider_aborted'),{
    name:timeout?'TimeoutError':'AbortError',
  });
}

/** Preserve only canonical classifications and never retain raw transport messages or causes. */
function safeSignedR2Error(error:unknown,signal:AbortSignal):Error {
  if(signal.aborted) return r2AbortFailure(signal);
  const status=r2ErrorStatus(error);
  if(typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599) {
    return Object.assign(new Error('r2_http_error'),{statusCode:status});
  }
  const e=error as {name?:unknown;message?:unknown}|null;
  const message=typeof e?.message==='string'?e.message:'';
  if([
    'missing_cloudflare_account_id','missing_r2_access_key_id','missing_r2_secret_access_key',
    'r2_object_too_large','r2_object_empty','r2_object_unreadable','invalid_r2_object_request',
    'r2_redirect_rejected',
  ].includes(message)) return new Error(message);
  const name=typeof e?.name==='string'?e.name:'';
  if(['AbortError','TimeoutError','TypeError','NetworkError'].includes(name)) {
    return Object.assign(new Error('r2_signed_request_failed'),{name});
  }
  return new Error('r2_signed_request_failed');
}

function reportSignedR2Failure(operation:R2SignedOperation,stage:R2SignedStage,error:Error,started:number) {
  // Never log signed URLs, bucket names, keys, body content, or raw provider exceptions.
  try {
    console.warn('[R2] signed request failed',{
      operation,stage,code:error.message,name:error.name,
      status:r2ErrorStatus(error)??null,elapsedMs:Math.max(0,Date.now()-started),
    });
  } catch { /* Diagnostics cannot replace the classified provider failure. */ }
}

function discardR2Response(response:Response) {
  try {void response.body?.cancel().catch(()=>{});} catch { /* Never wait for an ignored response body. */ }
}

/** Use the same cancellation deadline for signing, native HTTP transport and body consumption. */
async function awaitR2Abort<T>(signal:AbortSignal,operation:()=>Promise<T>):Promise<T> {
  if(signal.aborted) throw r2AbortFailure(signal);
  let onAbort!:()=>void;
  const aborted=new Promise<never>((_resolve,reject)=>{
    onAbort=()=>reject(r2AbortFailure(signal));
    signal.addEventListener('abort',onAbort,{once:true});
  });
  try {return await Promise.race([operation(),aborted]);}
  finally {signal.removeEventListener('abort',onAbort);}
}

async function signedR2Request(
  operation:R2SignedOperation,sign:()=>Promise<string>,init:RequestInit,signal:AbortSignal,started:number,
):Promise<Response> {
  let stage:R2SignedStage='presign';
  try {
    const url=await awaitR2Abort(signal,sign);
    stage='request';
    const response=await awaitR2Abort(signal,async()=>{
      const result=await fetch(url,{...init,signal,redirect:'error'});
      if(signal.aborted) {discardR2Response(result);throw r2AbortFailure(signal);}
      return result;
    });
    stage='response';
    if(response.redirected) {
      discardR2Response(response);
      throw new Error('r2_redirect_rejected');
    }
    // An un-ranged object read must return the complete representation.
    if(!response.ok||(operation!=='put_if_absent'&&response.status!==200)) {
      discardR2Response(response);
      throw Object.assign(new Error('r2_http_error'),{statusCode:response.status});
    }
    return response;
  } catch(error) {
    const failure=safeSignedR2Error(error,signal);
    reportSignedR2Failure(operation,stage,failure,started);
    throw failure;
  }
}

/** Native fetch avoids SDK Node HTTP transport in the Deno Edge runtime. */
export async function getObjectBytes(bucket:string,key:string,maxBytes:number,options:{ifMatch?:string;signal?:AbortSignal|null}={}):Promise<{bytes:Uint8Array;contentType:string|null;etag:string|null}> {
  if(!bucket.trim()||!key.trim()||!Number.isInteger(maxBytes)||maxBytes<1) throw new Error('invalid_r2_object_request');
  const started=Date.now();
  const signal=r2AbortSignal(options.signal);
  const ifMatch=options.ifMatch?'"'+options.ifMatch+'"':undefined;
  const operation:R2SignedOperation=ifMatch?'get_if_match':'get';
  const response=await signedR2Request(operation,
    ()=>getSignedUrl(r2Client(),new GetObjectCommand({Bucket:bucket,Key:key,...(ifMatch?{IfMatch:ifMatch}:{})}),
      {expiresIn:60,...(ifMatch?{signableHeaders:new Set(['if-match'])}:{})}),
    {method:'GET',headers:{'Cache-Control':'no-cache',...(ifMatch?{'If-Match':ifMatch}:{})}},signal,started,
  );
  try {
    const bytes=await readObjectBody(response.body,maxBytes,Number(response.headers.get('content-length')??0),signal);
    return {bytes,contentType:response.headers.get('content-type'),etag:response.headers.get('etag')?.replace(/^"|"$/g,'').toLowerCase()??null};
  } catch(error) {
    const failure=safeSignedR2Error(error,signal);
    reportSignedR2Failure(operation,'body',failure,started);
    throw failure;
  }
}
export const publicUrl=(key:string)=>`${R2_PUBLIC_BASE_URL()}/${key.split('/').map(encodeURIComponent).join('/')}`;

export function r2ErrorStatus(error:unknown):number|undefined {
  if(!error||typeof error!=='object') return undefined;
  const value=error as {name?:string;$metadata?:{httpStatusCode?:number};statusCode?:number};
  return value.$metadata?.httpStatusCode??value.statusCode;
}
export function isR2NotFound(error:unknown):boolean {
  const name=error&&typeof error==='object'?'name' in error?String(error.name):'':'';
  return r2ErrorStatus(error)===404||name==='NoSuchKey'||name==='NotFound';
}
export function isR2Transient(error:unknown):boolean {
  const status=r2ErrorStatus(error);
  const name=error&&typeof error==='object'?'name' in error?String(error.name):'':'';
  return status===429||Boolean(status&&status>=500)||name==='TimeoutError'||name==='AbortError';
}

/** Server-side write-once materialization; existing objects are never overwritten. */
export async function putObjectIfAbsent(
  bucket:string,key:string,bytes:Uint8Array,
  options:{contentType:string;signal?:AbortSignal|null},
):Promise<void> {
  if(!bucket.trim()||!key.trim()||!options.contentType.trim()||bytes.byteLength<1) throw new Error('invalid_r2_object_request');
  const started=Date.now();
  const signal=r2AbortSignal(options.signal);
  const response=await signedR2Request('put_if_absent',
    ()=>signPutIfAbsent(bucket,key,options.contentType,{}),
    {method:'PUT',headers:{'Content-Type':options.contentType,'If-None-Match':'*'},body:bytes as BodyInit},
    signal,started,
  );
  discardR2Response(response);
}
