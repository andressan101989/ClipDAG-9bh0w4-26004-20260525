import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { posix } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const hex32 = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const qaProject = 'https://nelyonqaproof.supabase.co';
const owner = '11111111-1111-4111-8111-111111111111';
const assetId = '54000000-0000-4000-8000-000000000002';
const draftId = '54000000-0000-4000-8000-000000000099';
const publicPath = post => qaProject + '/functions/v1/get-published-reel-playback/' + post;
const apiClientModule = 'https://esm.sh/@supabase/supabase-js@2.106.1';

function secret(environment, name) {
  const value = environment['NELYON_CREATOR_QA_STREAM_' + name]?.trim();
  assert.ok(value, 'QA provider input missing: ' + name);
  return value;
}

function parseJsonScalar(value) {
  return value == null || value === '' || value === 'null' ? null : JSON.parse(value);
}

function sqlLiteral(value) {
  if (typeof value === 'number') {
    assert.ok(Number.isSafeInteger(value));
    return String(value);
  }
  assert.ok(typeof value === 'string' && /^[a-z0-9_-]{1,100}$/i.test(value));
  return "'" + value + "'";
}

// Only adapter transport is synthetic. All owner/visibility decisions execute
// the actual migrations inside the already isolated disposable PostgreSQL.
function localEdgeHandlers({ read, roleScalar, first, otherOwner, customerCode, keyId, jwkB64 }) {
  const sourceDigests = {};
  const modules = new Map();
  const handlers = {};
  let active;
  const localAnonKey = 'synthetic-local-anon';
  const localServiceKey = 'synthetic-local-service';
  const principals = new Map([['Bearer qa-owner', first.actor], ['Bearer qa-other', otherOwner]]);
  const allowedTables = {
    video_assets: new Set(['id','owner_id','provider','purpose','visibility','status','deleted_at','cloudflare_uid','hls_url','dash_url','thumbnail_url','provider_metadata','duration_seconds']),
    video_asset_links: new Set(['asset_id','owner_id','entity_type','entity_id','slot','position']),
  };
  function createClient(url, key, options) {
    assert.ok(url === qaProject && (key === localAnonKey || key === localServiceKey));
    const actor = principals.get(options?.global?.headers?.Authorization);
    const role = key === localServiceKey ? 'service_role' : actor ? 'authenticated' : 'anon';
    return {
      auth: { async getUser() { return { data: { user: actor ? { id: actor } : null } }; } },
      async rpc(name, args) {
        try {
          const field = name === 'get_published_reel_playback_v1' ? 'p_video_id'
            : name === 'get_my_publication_draft_v1' ? 'p_draft_id' : null;
          assert.ok(field && Object.keys(args).length === 1 && uuid(args[field]));
          assert.ok(role !== 'service_role');
          const result = roleScalar(role, 'select public.' + name + '(' + sqlLiteral(args[field]) + ')', actor);
          return { data: parseJsonScalar(result), error: null };
        } catch {
          return { data: null, error: { code: 'fixture_rpc_denied' } };
        }
      },
      from(table) {
        assert.ok(role === 'service_role' && Object.hasOwn(allowedTables, table));
        let columns, maximum = 2;
        const filters = [];
        function rows() {
          assert.ok(columns && filters.length > 0);
          const query = 'select coalesce(jsonb_agg(row),' + "'[]'::jsonb) from (select " + columns
            + ' from public.' + table + ' where ' + filters.join(' and ') + ' limit ' + maximum + ') row';
          return parseJsonScalar(roleScalar(role, query));
        }
        const chain = {
          select(value) {
            assert.ok(value === '*' || value.split(',').every(column => allowedTables[table].has(column)));
            columns = value;
            return chain;
          },
          eq(field, value) {
            assert.ok(allowedTables[table].has(field));
            filters.push(field + '=' + sqlLiteral(value));
            return chain;
          },
          async limit(value) {
            assert.equal(value, 2);
            maximum = value;
            const data = rows();
            return { data, error: null };
          },
          async maybeSingle() {
            const data = rows();
            assert.ok(data.length <= 1);
            return { data: data[0] ?? null, error: null };
          },
        };
        return chain;
      },
    };
  }
  const env = {
    SUPABASE_URL: qaProject, SUPABASE_ANON_KEY: localAnonKey, SUPABASE_SERVICE_ROLE_KEY: localServiceKey,
    STREAM_CUSTOMER_CODE: customerCode, STREAM_SIGNING_KEY_ID: keyId, STREAM_SIGNING_KEY_JWK_B64: jwkB64,
  };
  const context = vm.createContext({
    Request, Response, Headers, URL, Date, crypto: globalThis.crypto, TextEncoder, TextDecoder,
    btoa, atob, AbortSignal,
    // Edge source must not make provider requests directly during this proof.
    // All billable delivery is explicitly bounded below by the harness.
    fetch() { throw new Error('Unexpected Edge transport'); },
    Deno: { env: { get: name => env[name] }, serve(handler) {
      assert.ok(active && !handlers[active]);
      handlers[active] = handler;
    } },
  });
  function load(path) {
    const cached = modules.get(path);
    if (cached) return cached.exports;
    assert.match(path, /^supabase\/functions\/(?:_shared\/[a-zA-Z0-9_-]+\.ts|(?:get-published-reel-playback|get-stream-playback)\/index\.ts)$/);
    const source = read(path);
    sourceDigests[path] = sha256(source);
    const transpiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    modules.set(path, module);
    const execute = vm.runInContext('(function(module,exports,require){' + transpiled + '\n})', context, { filename: path });
    execute(module, module.exports, name => {
      if (name === apiClientModule) return { createClient };
      assert.ok(name.startsWith('./') || name.startsWith('../'));
      return load(posix.normalize(posix.join(posix.dirname(path), name)));
    });
    return module.exports;
  }
  active = 'public';
  load('supabase/functions/get-published-reel-playback/index.ts');
  active = 'authenticated';
  load('supabase/functions/get-stream-playback/index.ts');
  active = null;
  return {
    sourceDigests,
    public(post, kind = 'manifest.m3u8', forged = false) {
      return handlers.public(new Request(publicPath(post) + '/' + kind,
        forged ? { headers: { Authorization: 'Bearer qa-owner' } } : {}));
    },
    authenticated(body, who) {
      assert.ok(who === 'owner' || who === 'other');
      return handlers.authenticated(new Request(qaProject + '/functions/v1/get-stream-playback', {
        method: 'POST', headers: { Authorization: 'Bearer qa-' + who, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }));
    },
  };
}

async function boundedRead(response, maximum) {
  assert.ok(response.ok && response.body);
  const declared = response.headers.get('Content-Length');
  if (declared !== null) assert.ok(Number(declared) <= maximum);
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      assert.ok(size <= maximum, 'QA response size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  assert.ok(size > 0);
  return Buffer.concat(chunks, size);
}

// Verify the top-level boxes, not just four bytes that might also be
// returned by a truncated fragment or an initialization segment.
function hasFragmentData(bytes) {
  let offset=0;
  let fragment=false;
  let media=false;
  while(offset<bytes.length) {
    const remaining=bytes.length-offset;
    if(remaining<8) return false;
    let size=bytes.readUInt32BE(offset);
    const type=bytes.toString('latin1',offset+4,offset+8);
    let header=8;
    if(size===1) {
      if(remaining<16) return false;
      header=16;
      size=Number(bytes.readBigUInt64BE(offset+8));
    } else if(size===0) size=remaining;
    if(size<header || size>remaining) return false;
    if(type==='moof' && size>header) fragment=true;
    if(type==='mdat' && size>header && fragment) media=true;
    offset+=size;
  }
  return fragment && media;
}

async function expectDenied(response) {
  assert.ok([401,403,404].includes(response.status) && !response.headers.get('Location'));
  await response.body?.cancel();
  return response.status;
}

async function expectGrant(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
  const value = await response.json();
  assert.ok(value.success === true && value.data);
  return value.data;
}

export async function prepareSignedReelLiveProviderProof({ read, environment = process.env, fetchImpl }) {
  // Injected transports are strictly test-only. Their result can never be a
  // live-provider proof or an activation input.
  const liveTransport = fetchImpl === undefined;
  const providerTransport = fetchImpl ?? globalThis.fetch;
  const account = secret(environment,'ACCOUNT_ID'), token = secret(environment,'TOKEN');
  const uid = secret(environment,'UID'), keyId = secret(environment,'SIGNING_KEY_ID');
  const jwkB64 = secret(environment,'SIGNING_KEY_JWK_B64');
  const expectedName = secret(environment,'NAME');
  const clipBytes = Number(secret(environment,'CLIP_BYTES'));
  const clipSha256 = secret(environment,'CLIP_SHA256');
  assert.ok(hex32(account) && hex32(uid) && hex32(keyId));
  assert.match(expectedName,/^nelyon-creator-qa-[0-9a-f-]{36}(?:\.[a-z0-9]+)?$/i);
  assert.ok(Number.isSafeInteger(clipBytes) && clipBytes > 0 && clipBytes <= 200000000 && /^[0-9a-f]{64}$/.test(clipSha256));
  const {kty,n,e}=JSON.parse(Buffer.from(jwkB64,'base64').toString('utf8'));
  const publicKey=createPublicKey({key:{kty,n,e},format:'jwk'});
  // One exact UID GET; never list videos or mutate provider state.
  const evidence = {
    version: 1, runtime: 'actual_edge_source_node_vm_with_disposable_postgres',
    hostedEdgeObserved: false, actualCloudflareStream: liveTransport, syntheticOnly: true,
    uidSha256: sha256(uid), uploadInputSha256:clipSha256, uploadInputBytes:clipBytes, receipts: {}, deliveries: {},
  };
  const apiUrl = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/stream/' + uid;
  async function providerMetadata() {
    const response = await providerTransport(apiUrl, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    assert.equal(response.status, 200);
    const payload = JSON.parse((await boundedRead(response, 262144)).toString('utf8'));
    const result = payload.result;
    assert.ok(payload.success === true && result?.uid === uid && result.readyToStream === true
      && result.requireSignedURLs === true && result.status?.state === 'ready');
    assert.ok(result.creator === owner && result.meta?.asset_id === assetId && result.meta?.draft_id === draftId);
    assert.ok(result.meta?.environment === 'development' && result.meta?.purpose === 'publication_draft_video'
      && result.meta?.name===expectedName);
    const duration = Number(result.duration);
    assert.ok(Number.isFinite(duration) && duration > 0 && duration <= 8.5);
    const stream = new URL(result.playback.hls);
    assert.ok(stream.protocol === 'https:' && /^customer-[a-z0-9]{3,128}\.cloudflarestream\.com$/.test(stream.hostname)
      && stream.pathname === '/' + uid + '/manifest/video.m3u8' && stream.port === '' && !stream.search && !stream.hash);
    const size=Number(result.size);
    if(Number.isFinite(size)&&size>0) assert.equal(size,clipBytes,'Provider-uploaded size differs from input');
    return { duration, size:Number.isFinite(size)&&size>0?size:null, host: stream.hostname };
  }

  const meta = await providerMetadata();
  const customerCode = meta.host.slice('customer-'.length,-'.cloudflarestream.com'.length);
  if (environment.NELYON_CREATOR_QA_STREAM_CUSTOMER_CODE) {
    assert.ok(customerCode === environment.NELYON_CREATOR_QA_STREAM_CUSTOMER_CODE.trim().toLowerCase()
      .replace(/^customer-/,'').replace(/\.cloudflarestream\.com$/,''));
  }
  evidence.durationSeconds = meta.duration;
  evidence.providerReportedBytes=meta.size;
  evidence.providerReady = true;
  evidence.providerSignedOnly = true;
  function streamUrl(url) {
    const parsed = new URL(url);
    assert.ok(parsed.protocol === 'https:' && parsed.hostname === meta.host && parsed.port === ''
      && !parsed.username && !parsed.password && !parsed.hash);
    return parsed;
  }
  function checkToken(tokenValue) {
    const parts=tokenValue.split('.');
    assert.ok(parts.length===3 && parts.every(part=>/^[A-Za-z0-9_-]+$/.test(part)));
    const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    const header=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    assert.ok(header.alg==='RS256' && header.kid===keyId && claims.sub===uid && claims.kid===keyId);
    assert.ok(Number.isSafeInteger(claims.exp) && claims.exp>Date.now()/1000 && claims.exp<=Date.now()/1000+301);
    assert.ok(verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),publicKey,Buffer.from(parts[2],'base64url')));
  }
  let stage = 'provider_ready';
  let httpStatus, resource;
  function begin(name) {
    stage = name;
    httpStatus = undefined;
    resource = undefined;
  }
  function authorizedResource(url, type) {
    // Classify before rejecting, without recording provider-controlled strings.
    const candidate = new URL(url);
    const [,tokenPart,group,...rest] = candidate.pathname.split('/');
    const extension = rest.at(-1)?.split('.').at(-1);
    resource = {
      expectedHost: candidate.hostname === meta.host,
      signedPath: tokenPart?.split('.').length === 3,
      exactAssetPath: tokenPart === uid,
      pathDepth: candidate.pathname.split('/').length - 1,
      group: ['manifest','segments','thumbnails'].includes(group) ? group : 'other',
      extension: ['m3u8','m4s','mp4','ts','aac','jpg'].includes(extension) ? extension : 'other',
      query: Boolean(candidate.search),
    };
    const parsed=streamUrl(candidate);
    assert.ok(!parsed.pathname.includes('%'));
    const parts=parsed.pathname.slice(1).split('/');
    const first=parts.shift();
    assert.ok(parts.length>=2 && parts.every(part=>/^[A-Za-z0-9_.-]+$/.test(part)));
    // A media URI can be an opaque capability returned in a fresh, signed
    // HLS playlist. Only postMedia can supply a segment, never user input.
    // Do not treat a query parameter as an independently verified signature.
    if(type==='segment') {
      assert.ok(!parts.some(p=>hex32(p.toLowerCase()) && p!==uid));
      const parameters = [...parsed.searchParams];
      assert.equal(new Set(parameters.map(([key])=>key.toLowerCase())).size,parameters.length);
      for(const [key,value] of parameters) {
        if(/^(?:uid|video_id|videoId|asset_id|assetId)$/i.test(key)) assert.equal(value,uid);
        if(hex32(value.toLowerCase())) assert.equal(value,uid);
        if(value.split('.').length===3) checkToken(value);
      }
      if(first===uid) {
        assert.ok(parts.at(-1).endsWith('.mp4'));
        assert.ok(!parts.some(p=>/^(?:downloads?|manifest|thumbnails?|iframe|api|admin|keys|images|token|embed|watch)$/i.test(p)));
        assert.ok(parameters.length>0 && parameters.every(([key,value])=>key && value));
        return 'authenticated_playlist';
      }
    }
    checkToken(first);
    if(type==='manifest') assert.ok(parts[0]==='manifest' && /\.m3u8$/.test(parts.at(-1)));
    else if(type==='segment') assert.ok(['manifest','segments'].includes(parts[0]) && /\.(?:m4s|ts|mp4|aac)$/.test(parts.at(-1)));
    else if(type==='thumbnail') assert.ok(parts.join('/')==='thumbnails/thumbnail.jpg');
    else assert.fail('Invalid resource class');
    return 'signed_path';
  }
  async function providerFetch(url,type,label) {
    begin(label+'_url');
    if(type==='unsigned') {
      const parsed=streamUrl(url);
      assert.ok(parsed.pathname==='/'+uid+'/manifest/video.m3u8' && !parsed.search);
    } else {
      const authorization=authorizedResource(url,type);
      if(type==='segment') resource.authorization=authorization;
    }
    stage = label+'_transport';
    // Inspect the status without following a redirect to another resource.
    const response = await providerTransport(url, { signal: AbortSignal.timeout(15_000), redirect: 'manual' });
    httpStatus = response.status;
    stage = label+'_http';
    return response;
  }
  async function unsignedCheck(label) {
    const response = await providerFetch('https://' + meta.host + '/' + uid + '/manifest/video.m3u8','unsigned',label);
    assert.ok([400,401,403,404].includes(response.status), 'Unsigned Stream manifest did not fail closed');
    await response.body?.cancel();
    return response.status;
  }

  evidence.unsignedBeforeStatus = await unsignedCheck('unsigned_before');
  let edge;
  begin('provider_ready');
  function checkSignedUrl(value, suffix) {
    const parsed = streamUrl(value);
    const match = /^\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\//.exec(parsed.pathname);
    assert.ok(match && parsed.pathname.endsWith(suffix) && !parsed.search);
    checkToken(match[1]);
  }
  async function signedManifest(url, tag) {
    const label = tag === 'ownerDraftManifest' ? 'draft_manifest' : tag === 'publishedManifest' ? 'published_manifest' : 'variant_manifest';
    const response = await providerFetch(url,'manifest',label);
    assert.equal(response.status, 200);
    stage = label+'_body';
    const bytes = await boundedRead(response, 262144);
    const playlist = bytes.toString('utf8');
    assert.match(playlist, /^#EXTM3U/);
    evidence.deliveries[tag] = { status: response.status, bytes: bytes.length, sha256: sha256(bytes) };
    return playlist;
  }
  async function postMedia(url) {
    // At most two nested playlist reads, one segment and one thumbnail read.
    let playlist = await signedManifest(url,'publishedManifest');
    let playlistUrl = url;
    for (let depth=0; playlist.includes('#EXT-X-STREAM-INF:') && depth<2; depth++) {
      begin('variant_playlist');
      const lines = playlist.split(/\r?\n/);
      const marker = lines.findIndex(line=>line.startsWith('#EXT-X-STREAM-INF:'));
      const uri = lines[marker+1];
      assert.ok(marker>=0 && uri && !uri.startsWith('#') && !/[\\\u0000-\u0020\u007f#]/.test(uri));
      playlistUrl = new URL(uri,playlistUrl).href;
      playlist = await signedManifest(playlistUrl,'variantManifest'+depth);
    }
    begin('segment_playlist');
    assert.ok(!playlist.includes('#EXT-X-STREAM-INF:'));
    const lines = playlist.split(/\r?\n/);
    const marker = lines.findIndex(line=>line.startsWith('#EXTINF:'));
    assert.ok(marker>=0);
    const advertisedSeconds = Number(lines[marker].slice(8).split(',')[0]);
    assert.ok(Number.isFinite(advertisedSeconds) && advertisedSeconds > 0 && advertisedSeconds <= 8.5);
    const segment = lines[marker+1];
    assert.ok(segment && !segment.startsWith('#'));
    begin('video_segment_url');
    // RFC 8216: resolve against the authenticated playlist containing EXTINF.
    // A relative reference may ascend to the origin and then name this UID.
    // The raw relative path must match that resolution exactly.
    const rawPath=segment.split('?')[0];
    const unsafeCharacters=/[\\\u0000-\u0020\u007f#]/.test(segment);
    resource={
      relative: !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(rawPath),
      leadingParents: (rawPath.match(/^(?:\.\.\/)+/)?.[0].length??0)/3,
      unsafeCharacters,
      escapedPath: rawPath.includes('%'),
    };
    assert.ok(!unsafeCharacters && !resource.escapedPath);
    const segmentUrl=new URL(segment,playlistUrl);
    resource.exactAssetPath=segmentUrl.pathname.startsWith('/'+uid+'/');
    if(resource.exactAssetPath && /(?:^|\/)\.{1,2}(?:\/|$)/.test(rawPath)) {
      const directoryDepth=new URL(playlistUrl).pathname.split('/').length-2;
      resource.playlistDepth=directoryDepth;
      assert.equal(rawPath,'../'.repeat(directoryDepth)+segmentUrl.pathname.slice(1));
    }
    const response = await providerFetch(segmentUrl.href,'segment','video_segment');
    assert.equal(response.status, 200);
    stage = 'video_segment_body';
    const bytes = await boundedRead(response, 16 * 1024 * 1024);
    const isMp4=resource.extension==='mp4'||resource.extension==='m4s';
    assert.ok(isMp4 ? hasFragmentData(bytes) : bytes[0]===0x47,
      'Provider segment was not an MPEG-TS or fMP4 media segment');
    evidence.deliveries.videoSegment = {
      authorization:resource.authorization, status:response.status, advertisedSeconds, bytes:bytes.length, sha256:sha256(bytes),
    };
  }
  async function checkPublicDenied(post, label) {
    evidence.receipts[label] = await expectDenied(await edge.public(post,'manifest.m3u8',true));
  }
  function bind(context) {
    assert.equal(context.first.actor,owner);
    begin('draft_authorization');
    edge = localEdgeHandlers({ read, ...context, customerCode, keyId, jwkB64 });
    evidence.exactEdgeSourceSha256 = edge.sourceDigests;
  }

  return {
    asset: {
      uid, durationSeconds: meta.duration, assetId, draftId,
      sizeBytes: clipBytes,
    },
    diagnostic: () => ({stage,httpStatus,resource}),
    async beforeCommit(context) {
      bind(context);
      const { first } = context;
      begin('draft_public_denial');
      await checkPublicDenied(first.draft.id, 'preCommitPublicDenied');
      begin('draft_non_owner_denial');
      evidence.receipts.nonOwnerDraftDenied = await expectDenied(await edge.authenticated({draft_id:first.draft.id},'other'));
      begin('draft_owner_grant');
      const grant = await expectGrant(await edge.authenticated({draft_id:first.draft.id},'owner'));
      assert.ok(grant.draftId===first.draft.id && grant.assetId===first.asset);
      checkSignedUrl(grant.hlsUrl,'/manifest/video.m3u8');
      await signedManifest(grant.hlsUrl,'ownerDraftManifest');
      evidence.receipts.ownerDraftAuthorized = true;
    },
    async afterCommit({ post, first, roleScalar }) {
      begin('published_receipt');
      const receipt = parseJsonScalar(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"')"));
      assert.ok(receipt?.post_id===post && receipt.asset_id===first.asset && receipt.owner_id===first.actor);
      evidence.receiptSha256 = sha256(JSON.stringify(receipt));
      begin('published_redirect');
      const response = await edge.public(post);
      httpStatus = response.status;
      assert.equal(response.status,307);
      assert.match(response.headers.get('Cache-Control')??'',/no-store/);
      begin('published_redirect_signature');
      const url = response.headers.get('Location');
      checkSignedUrl(url,'/manifest/video.m3u8');
      await postMedia(url);
      begin('thumbnail_redirect');
      const thumbnail = await edge.public(post,'thumbnail.jpg');
      httpStatus = thumbnail.status;
      assert.equal(thumbnail.status,307);
      assert.match(thumbnail.headers.get('Cache-Control')??'',/no-store/);
      begin('thumbnail_redirect_signature');
      const thumbnailUrl=thumbnail.headers.get('Location');
      checkSignedUrl(thumbnailUrl,'/thumbnails/thumbnail.jpg');
      const thumbnailResponse=await providerFetch(thumbnailUrl,'thumbnail','thumbnail');
      assert.equal(thumbnailResponse.status,200);
      stage = 'thumbnail_body';
      const thumbnailBytes=await boundedRead(thumbnailResponse,4*1024*1024);
      assert.ok(thumbnailBytes[0]===0xff && thumbnailBytes[1]===0xd8);
      evidence.deliveries.thumbnail={status:thumbnailResponse.status,bytes:thumbnailBytes.length,sha256:sha256(thumbnailBytes)};
      begin('authenticated_post_grant');
      const grant=await expectGrant(await edge.authenticated({post_id:post},'other'));
      assert.ok(grant.postId===post);
      checkSignedUrl(grant.hlsUrl,'/manifest/video.m3u8');
      evidence.receipts.publicRedirect = response.status;
      evidence.receipts.authenticatedPostAuthorized = true;
      begin('provider_metadata_recheck');
      const rechecked=await providerMetadata();
      assert.ok(rechecked.duration===meta.duration && rechecked.host===meta.host && rechecked.size===meta.size);
      evidence.unsignedAfterStatus=await unsignedCheck('unsigned_after');
    },
    async afterPrivate({post}) {
      begin('private_profile_authorization');
      await checkPublicDenied(post,'privateProfilePublicDenied');
      evidence.receipts.privateProfileNonFollowerDenied=await expectDenied(await edge.authenticated({post_id:post},'other'));
    },
    async afterFollow({post}) {
      begin('follower_authorization');
      const grant=await expectGrant(await edge.authenticated({post_id:post},'other'));
      assert.ok(grant.postId===post);
      checkSignedUrl(grant.hlsUrl,'/manifest/video.m3u8');
      evidence.receipts.followerAuthorized=true;
    },
    async afterBlock({post}) {
      begin('blocked_viewer_authorization');
      evidence.receipts.blockedViewerDenied=await expectDenied(await edge.authenticated({post_id:post},'other'));
    },
    async afterModeration({post}) {
      begin('moderation_authorization');
      await checkPublicDenied(post,'moderatedPublicDenied');
      evidence.receipts.moderatedOwnerDenied=await expectDenied(await edge.authenticated({post_id:post},'owner'));
    },
    finish({checks}) {
      begin('final');
      evidence.sqlChecks=checks;
      evidence.providerWrites=0;
      evidence.providerVideoSegmentsFetched=1;
      return { ...evidence, evidenceSha256:sha256(JSON.stringify(evidence)) };
    },
  };
}
