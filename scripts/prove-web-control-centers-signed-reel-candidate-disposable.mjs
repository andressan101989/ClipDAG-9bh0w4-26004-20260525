// Real predecessor-chain proof for WEB-CONTROL-CENTERS-C2.
// Applies the actual B1, B2, C1 and C2 migrations to loopback PostgreSQL 17.
// It accepts no project URL or production credential and removes its container.
import assert from 'node:assert/strict';
import { proveSignedReelCandidate } from './prove-web-control-centers-signed-reel-candidate.mjs';
import { join, resolve } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { canonicalJson, CREATOR_STUDIO_MIGRATION_NAMES, sha256Hex } from './nelyon-production-release.mjs';
import { createWebControlDisposablePostgres } from './web-control-centers-disposable-postgres.mjs';

const repo=resolve(import.meta.dirname,'..');
let database;

const read=relative=>readFileSync(join(repo,relative),'utf8');
const oneMigration=suffix=>{
  const names=readdirSync(join(repo,'supabase/migrations')).filter(name=>name.endsWith(suffix));
  assert.equal(names.length,1,`${suffix} migration missing or ambiguous`);
  return `supabase/migrations/${names[0]}`;
};
const c1Path=oneMigration('_web_control_centers_c1_reel_private_drafts.sql');
const c2Path=oneMigration('_web_control_centers_c2_reel_scheduling_adapter.sql');

// Only the reviewed DDL and the renamed B2 cores define the catalog scope.
// This deliberately excludes auxiliary fixture relations, triggers and RPCs.
const migrations = CREATOR_STUDIO_MIGRATION_NAMES.map(name => {
  const source = read('supabase/migrations/' + name + '.sql').replace(/\r\n/g, '\n');
  return { version: name.slice(0, 14), sha256: sha256Hex(source), source };
});
function catalogScope() {
  const relations = new Set();
  const functions = new Set();
  for (const { source } of migrations) {
    for (const [, kind, identity] of source.matchAll(/^(?:create(?: or replace)?|alter) (table|function) ((?:public|private)\.[a-z0-9_]+)/gm)) {
      (kind === 'table' ? relations : functions).add(identity);
    }
    for (const [, schema, renamed] of source.matchAll(/^alter function (public|private)\.[a-z0-9_]+\([^)]*\)\s+rename to ([a-z0-9_]+);/gm)) {
      functions.add(schema + '.' + renamed);
    }
  }
  return { relations: [...relations].sort(), functions: [...functions].sort() };
}

const scope = catalogScope();
const scopeList = names => names.map(name => "'" + name + "'").join(',');
// Use stable identities instead of OIDs, normalize the search path, and omit
// volatile timestamps. Only digests and counts are emitted outside PostgreSQL.
const catalogSql = `begin read only;
set local search_path = '';
with relations as (
  select c.*, n.nspname || '.' || c.relname as identity
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r','p') and n.nspname || '.' || c.relname in (${scopeList(scope.relations)})
), routines as (
  select p.*, n.nspname || '.' || p.proname as name
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f' and n.nspname || '.' || p.proname in (${scopeList(scope.functions)})
), records as (
  select 'relation' as kind, identity,
    jsonb_build_array(pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity,
      (select jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull,
        pg_get_expr(d.adbin,d.adrelid)) order by a.attnum)
       from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
       where a.attrelid=r.oid and a.attnum>0 and not a.attisdropped),
      (select jsonb_agg(jsonb_build_array(k.conname,pg_get_constraintdef(k.oid)) order by k.conname)
       from pg_constraint k where k.conrelid=r.oid)) as definition,
    coalesce(relacl,acldefault('r',relowner)) as acl
  from relations r
  union all select 'function', p.oid::regprocedure::text,
    jsonb_build_array(pg_get_userbyid(proowner),prosecdef,proconfig,pg_get_functiondef(p.oid),
      has_function_privilege('anon',p.oid,'EXECUTE'),has_function_privilege('authenticated',p.oid,'EXECUTE'),
      has_function_privilege('service_role',p.oid,'EXECUTE')),
    coalesce(proacl,acldefault('f',proowner)) from routines p
  union all select 'index', r.identity || '.' || i.relname,
    jsonb_build_array(pg_get_indexdef(i.oid),x.indisvalid,x.indisready),null
    from relations r join pg_index x on x.indrelid=r.oid join pg_class i on i.oid=x.indexrelid
  union all select 'trigger', r.identity || '.' || t.tgname,
    jsonb_build_array(pg_get_triggerdef(t.oid),t.tgenabled),null
    from relations r join pg_trigger t on t.tgrelid=r.oid where not t.tgisinternal
  union all select 'policy', r.identity || '.' || p.polname,
    jsonb_build_array(p.polcmd,p.polpermissive,pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid),
      (select jsonb_agg(grantee order by grantee) from (
        select case when role=0 then 'PUBLIC' else pg_get_userbyid(role) end as grantee
        from unnest(p.polroles) role) roles)),null
    from relations r join pg_policy p on p.polrelid=r.oid
)
select jsonb_agg(jsonb_build_array(kind,identity,definition,(
  select jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),
    case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
    a.privilege_type,a.is_grantable) order by pg_get_userbyid(a.grantor),
    case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,a.privilege_type)
  from aclexplode(acl) a)) order by kind,identity) from records;
commit;`;

const catalogStates = [];
function captureCatalog() {
  const index = catalogStates.length;
  const records = JSON.parse(database.sql(catalogSql).stdout);
  assert.ok(Array.isArray(records) && records.length > 0);
  const identities = new Set(records.map(([kind, identity]) => kind + ':' + identity));
  assert.equal(identities.size, records.length);
  const policy = index < 2 ? null : JSON.parse(database.sql(`select jsonb_build_array(
    activation_state,publication_boundary_enabled,capability,adapter_version,evidence_digest)
    from private.publication_reel_schedule_policy where singleton;`).stdout);
  if (policy) assert.equal(policy[1], index === migrations.length);
  const catalogSha256 = sha256Hex(canonicalJson({ records, policy }));
  assert.ok(!catalogStates.some(state => state.catalogSha256 === catalogSha256), 'Unchanged catalog');
  const migration = migrations[index - 1];
  catalogStates.push({ index, version: migration?.version ?? null, migrationSha256: migration?.sha256 ?? null,
    catalogSha256, recordCount: records.length, activation: policy?.[0] ?? null });
  if (index === migrations.length) {
    for (const relation of scope.relations) assert.ok(identities.has('relation:' + relation));
    const observed = records.filter(([kind]) => kind === 'function').map(([, identity]) => identity.split('(')[0]).sort();
    assert.deepEqual(observed, scope.functions);
  }
}

function extractFunction(source,signature){
  const start=source.indexOf(signature); assert.ok(start>=0,`missing ${signature}`);
  const tail=source.slice(start); const opening=/\bas\s+(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/i.exec(tail);
  assert.ok(opening); const end=tail.indexOf(opening[1],opening.index+opening[0].length);
  assert.ok(end>=0); return tail.slice(0,tail.indexOf(';',end+opening[1].length)+1);
}

const owner='11111111-1111-4111-8111-111111111111';
const otherOwner='22222222-2222-4222-8222-222222222222';
const restrictedOwner='99999999-9999-4999-8999-999999999999';
const privateAssets=Array.from({length:5},(_,i)=>`30000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const publicAssets=Array.from({length:4},(_,i)=>`40000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const publishers=read('supabase/migrations/20260726106000_serialize_media_asset_linking_and_deletion.sql');
const storiesB1=read('supabase/migrations/20261027042552_stories_v2_interactive_b1.sql');
const storyCleanupWrapper=extractFunction(storiesB1,'create function public.cleanup_stale_creator_premium_video_records(');
const replacements={
  owner,otherOwner,restrictedOwner,
  createCarousel:extractFunction(publishers,'create or replace function public.create_carousel_post('),
  createPhoto:extractFunction(publishers,'create or replace function public.create_photo_post_with_media('),
  scheduleDeletion:extractFunction(read('supabase/migrations/20261023141630_creator_premium_media_lifecycle_c1.sql'),'create or replace function public.schedule_media_asset_deletion('),
};
privateAssets.forEach((id,i)=>{replacements[`privateAssets[${i}]`]=id;});
publicAssets.forEach((id,i)=>{replacements[`publicAssets[${i}]`]=id;});
const baseline=/const setup = `([\s\S]*?)`;/.exec(read('scripts/prove-web-control-centers-b1-disposable.mjs'));
assert.ok(baseline,'B1 controlled baseline unavailable');
const setup=baseline[1].replace(/\$\{([^}]+)\}/g,(_,name)=>{
  assert.ok(Object.hasOwn(replacements,name),`unrecognized baseline variable ${name}`);
  return replacements[name];
});
const c1Proof=read('scripts/prove-web-control-centers-c1-reel-private-drafts-disposable.mjs');
const streamMatch=/const streamSetup=`([\s\S]*?)`;/.exec(c1Proof);
assert.ok(streamMatch,'C1 effective Stream predecessor schema unavailable');
const streamSetup=streamMatch[1].replace('${storyCleanupWrapper}',()=>storyCleanupWrapper);

const liveRequested=process.argv.includes('--live-provider');
let liveProvider, failure,checks=0;
const sql=(source,allow=false)=>{
  // Match the canonical Git LF bytes on Windows and Linux.
  const statement = source.replace(/\r\n/g, '\n');
  const result = database.sql(statement,allow);
  const index = migrations.findIndex(migration => migration.source === statement);
  if (index !== -1 && result.status === 0) {
    assert.equal(index + 1, catalogStates.length, 'Unexpected Creator Studio migration order');
    captureCatalog();
  }
  return result;
};
const scalar=source=>sql(source).stdout.trim();
const asRole=(role,source,actor=null,allow=false)=>sql(`begin;set local role ${role};${actor?`select pg_catalog.set_config('request.jwt.claim.sub','${actor}',true);`:''}${source};commit;`,allow);
const roleScalar=(role,source,actor=null)=>asRole(role,source,actor).stdout.trim().split(/\r?\n/).filter(line=>line!==actor).at(-1);
const denied=(role,source,pattern,actor=null)=>{const result=asRole(role,source,actor,true);assert.notEqual(result.status,0);assert.match(result.stderr,new RegExp(pattern,'i'));checks++;};
try{
  if(liveRequested) {
    const {prepareSignedReelLiveProviderProof}=await import('./prove-web-control-centers-signed-reel-live-provider.mjs');
    try { liveProvider=await prepareSignedReelLiveProviderProof({read}); } finally {
      for(const name of Object.keys(process.env)) {
        if(name.startsWith('NELYON_CREATOR_QA_STREAM_')) delete process.env[name];
      }
    }
  }
  database=createWebControlDisposablePostgres('c2real');
  await database.start();
  sql(setup);
  sql(read('supabase/migrations/20261102065812_web_control_centers_b1_publication_drafts.sql'));
  sql(read('supabase/migrations/20261107053930_web_control_centers_b1_qa_c3_draft_list_recovery.sql'));
  // Existing B2 disposable-only doubles; this proof is for the SQL predecessor chain, not live cron.
  sql(read('tests/fixtures/web-control-centers-b2-cron-stubs.sql'));
  sql(read('supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql'));
  sql(streamSetup);
  captureCatalog();
  sql(read(c1Path));
  const analysisFixture=read('tests/fixtures/web-control-centers-signed-reel-content-analysis-disposable.sql');
  const predecessors=analysisFixture.split('-- Shared analysis predecessors for both disposable proofs.');
  assert.equal(predecessors.length,2,'shared analysis fixture unavailable or ambiguous');
  sql(predecessors[1]);
  sql(read(c2Path));
  // The production insert trigger creates a scan before the receipt and link exist.
  // Reproduce that ordering with synthetic rows and historical activation markers.
  sql('create function private.fixture_enqueue_video_scan() returns trigger language plpgsql as $fixture$'+
    "begin insert into private.content_safety_scans(target_type,target_id) values('video',new.id); return new; end;$fixture$;"+
    'create trigger fixture_enqueue_video_scan after insert on public.videos for each row execute function private.fixture_enqueue_video_scan();'+
    'insert into private.content_safety_audio_transcripts values(gen_random_uuid());'+
    'insert into private.content_safety_visual_analyses values(gen_random_uuid());');
  checks+=await proveSignedReelCandidate({read,sql,scalar,roleScalar,denied,owner,otherOwner,liveProvider});
  assert.equal(catalogStates.length, migrations.length + 1);
}catch(error){failure=error;}finally{
  database?.stop();
}
if(failure) {
  if(!liveRequested) throw failure;
  // Never expose raw provider URLs, JWK, token, UID, SQL or SDK errors.
  const diagnostic=liveProvider?.diagnostic() ?? {stage:'provider_setup'};
  console.error('SIGNED_REEL_LIVE_PROVIDER_FAIL '+JSON.stringify({...diagnostic,containerRemoved:true}));
  process.exitCode=1;
} else if(liveProvider) {
  const evidence=liveProvider.finish({checks});
  const marker=evidence.actualCloudflareStream?'SIGNED_REEL_LIVE_PROVIDER_PASS':'SIGNED_REEL_SIMULATED_TRANSPORT_PASS';
  console.log(marker+' '+JSON.stringify({...evidence,containerRemoved:true}));
} else {
  console.log('CREATOR_STUDIO_DISPOSABLE_CATALOG_PASS '+JSON.stringify({
    runtime:'docker-postgres17', syntheticPredecessor:true, productionAccess:false,
    scopeSha256:sha256Hex(canonicalJson(scope)), querySha256:sha256Hex(catalogSql), states:catalogStates,
  }));
  console.log('SIGNED_REEL_CANDIDATE_DISPOSABLE_PASS '+JSON.stringify({checks,runtime:'docker-postgres17',containerRemoved:true}));
}
