// Real predecessor-chain proof for WEB-CONTROL-CENTERS-C2.
// Applies the actual B1, B2, C1 and C2 migrations to loopback PostgreSQL 17.
// It accepts no project URL or production credential and removes its container.
import assert from 'node:assert/strict';
import { proveSignedReelCandidate } from './prove-web-control-centers-signed-reel-candidate.mjs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { CREATOR_STUDIO_MIGRATION_NAMES, sha256Hex } from './nelyon-production-release.mjs';
import { creatorStudioCatalogQuery, prepareCreatorStudioCatalog, prepareCreatorStudioCatalogEvidence,
  readCreatorStudioCatalogSnapshot } from './nelyon-production-snapshot-adapter.mjs';
import { createWebControlDisposablePostgres } from './web-control-centers-disposable-postgres.mjs';

const repo=resolve(import.meta.dirname,'..');
const read=relative=>readFileSync(join(repo,relative),'utf8');

const migrations = CREATOR_STUDIO_MIGRATION_NAMES.map(name => {
  const path = 'supabase/migrations/' + name + '.sql';
  const source = read(path).replace(/\r\n/g, '\n');
  return { path, version: name.slice(0, 14), sha256: sha256Hex(source), source };
});
const [c1, c2] = migrations;
const manifestMigrations = migrations.map(({ path, version, sha256 }) => ({ path, version, sha256 }));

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

// Replay the approved historical Stream DDL, retaining the original order and
// constraints. Only take the relevant statements from mixed-purpose migrations.
function streamPredecessor(approvedSha) {
  const historical = name => execFileSync('git', ['--no-replace-objects', 'show',
    approvedSha + ':supabase/migrations/' + name + '.sql'], {
    cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
  function section(source, start, end) {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first + start.length);
    assert.ok(first >= 0 && last > first, 'Missing historical Stream DDL boundary: ' + start);
    return source.slice(first, last);
  }
  const publish = historical('20260726113000_publish_cloudflare_stream_video_posts');
  const immutable = historical('20260916045152_canonical_media_ready_identity_immutability_v1');
  const business = historical('20260916204028_business_media_library_bw_e');
  const premium = historical('20261008213002_creator_premium_b3_signed_stream_playback');
  const final = historical('20261018211327_creator_premium_qa_final_f1');
  const lifecycle = historical('20261023141630_creator_premium_media_lifecycle_c1');
  const stories = historical('20261027042552_stories_v2_interactive_b1');
  const safety = historical('20261019201914_creator_premium_content_safety_p3_contextual_violence_policy_v2');
  // The shared fixture already supplies the wrappers. Rebuild
  // the private routines that Stories B1 renamed, with their original bodies
  // and the exact revocations from that migration.
  function storyCore(source, name, args) {
    const original = 'create or replace function ' + name + '(';
    const core = 'private.' + name.split('.')[1] + '_b1_core';
    const definition = extractFunction(source, original).replace(original, 'create function ' + core + '(');
    const revoke = 'revoke all on function ' + core + '(' + args + ')';
    const start = stories.indexOf(revoke);
    const end = stories.indexOf(';', start);
    assert.ok(start >= 0 && end > start, 'Missing Stories B1 revocation: ' + core);
    return definition + '\n' + stories.slice(start, end + 1);
  }
  return [
    historical('20260726110000_create_cloudflare_stream_video_assets'),
    historical('20260726112000_enforce_cloudflare_stream_ready_invariants'),
    section(publish, 'create unique index video_asset_links_one_feed_post_per_asset_idx', 'create or replace function'),
    extractFunction(immutable, 'create or replace function private.guard_ready_video_asset_identity()'),
    section(immutable, 'drop trigger if exists video_assets_guard_ready_identity', 'revoke all on function'),
    section(business, 'alter table public.video_assets', 'create or replace function public.search_my_business_media('),
    section(premium, 'alter table public.video_assets', 'create or replace function private.guard_creator_premium_media_link_v1()'),
    section(premium, 'drop policy video_assets_select_own', 'comment on function public.authorize_my_creator_premium_video_upload_v1'),
    section(final, 'alter table public.video_assets', '-- Keep the public-feed 60 second contract'),
    section(lifecycle, 'alter table public.video_assets', 'create index media_assets_c1_cleanup_due_idx'),
    section(lifecycle, 'create index video_assets_c1_cleanup_due_idx', '-- Extend the existing identity guards'),
    extractFunction(lifecycle, 'create or replace function private.guard_ready_video_asset_identity()'),
    extractFunction(lifecycle, 'create or replace function private.guard_video_asset_link_lifecycle_v1()'),
    section(lifecycle, 'drop trigger if exists video_asset_links_guard_lifecycle_c1', '-- One generic Stream scheduler'),
    extractFunction(lifecycle, 'create or replace function private.schedule_video_asset_deletion_v1('),
    extractFunction(lifecycle, 'create function public.cleanup_stale_creator_premium_video_records('),
    extractFunction(lifecycle, 'create or replace function private.record_media_lifecycle_audit_v1('),
    section(lifecycle, 'revoke all on function private.guard_ready_video_asset_identity()', 'revoke all on function private.guard_media_asset_link_lifecycle_v1()'),
    section(lifecycle, 'revoke all on function private.guard_video_asset_link_lifecycle_v1()', 'revoke all on function private.schedule_creator_premium_video_deletion_v1('),
    section(lifecycle, 'revoke all on function private.record_media_lifecycle_audit_v1(', 'revoke all on function public.reserve_stream_upload_asset('),
    storyCore(final, 'private.content_safety_audio_source', 'text,uuid'),
    storyCore(final, 'private.content_safety_visual_source', 'text,uuid'),
    storyCore(final, 'public.claim_content_safety_audio_scans', 'integer'),
    storyCore(safety, 'private.claim_content_safety_visual_scans_for_prompts', 'integer,text[]'),
    // P3 granted this routine to supabase_admin before Stories renamed it.
    'create role supabase_admin nologin;',
    section(safety, 'grant execute on function private.claim_content_safety_visual_scans_for_prompts(integer,text[])',
      'create or replace function public.claim_content_safety_visual_scans(')
      .replace('claim_content_safety_visual_scans_for_prompts(', 'claim_content_safety_visual_scans_for_prompts_b1_core('),
    section(stories, 'alter table public.video_assets', '-- One create authority accepts either'),
    section(stories, 'create table private.story_b1_worker_lane_state(', '-- Audio claims use the same public RPC'),
    section(stories, 'alter function public.cleanup_stale_creator_premium_video_records(integer)', 'alter function private.create_story_with_media_core('),
  ].join('\n');
}

async function runProof(catalog, liveProvider) {
  creatorStudioCatalogQuery(catalog, 0);
  assert.deepEqual(catalog.migrations, manifestMigrations);
  const catalogStates = [];
  let database, checks = 0;
  function captureCatalog() {
    const index = catalogStates.length;
    const query = creatorStudioCatalogQuery(catalog, index);
    const snapshot = JSON.parse(database.sql(query).stdout);
    if (index === 0) {
      const safety = snapshot.records.filter(([kind, identity]) =>
        kind === 'function' && /^private\.(?:claim_)?content_safety_.*_b1_core\(/u.test(identity));
      assert.deepEqual(safety.map(([, identity]) => identity).sort(), [
        'private.claim_content_safety_audio_scans_b1_core(integer)',
        'private.claim_content_safety_visual_scans_for_prompts_b1_core(integer,text[])',
        'private.content_safety_audio_source_b1_core(text,uuid)',
        'private.content_safety_visual_source_b1_core(text,uuid)',
      ]);
      const video = snapshot.records.filter(([, identity]) => /^public\.video_asset(?:s|_links)\./u.test(identity));
      // Five constraint-backed indexes and fourteen explicit secondary indexes.
      assert.equal(video.filter(([kind]) => kind === 'index').length, 19);
      assert.deepEqual(video.filter(([kind]) => kind === 'trigger').map(([, identity]) => identity).sort(), [
        'public.video_asset_links.video_asset_links_guard_creator_premium',
        'public.video_asset_links.video_asset_links_guard_lifecycle_c1',
        'public.video_asset_links.video_asset_links_guard_story_video',
        'public.video_assets.video_assets_guard_ready_identity',
        'public.video_assets.video_assets_set_updated_at',
      ]);
      assert.equal(video.filter(([kind]) => kind === 'policy').length, 2);
    }
    catalogStates.push(readCreatorStudioCatalogSnapshot({ catalog, index, body: [{ snapshot }] }));
  }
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
  try {
    database=createWebControlDisposablePostgres('c2real');
    await database.start();
    sql(setup);
    sql(read('supabase/migrations/20261102065812_web_control_centers_b1_publication_drafts.sql'));
    sql(read('supabase/migrations/20261107053930_web_control_centers_b1_qa_c3_draft_list_recovery.sql'));
    // Existing B2 disposable-only doubles; this proof is for the SQL predecessor chain, not live cron.
    sql(read('tests/fixtures/web-control-centers-b2-cron-stubs.sql'));
    sql(read('supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql'));
    // The historical guards need the fixture's auxiliary Story and Premium types.
    const analysisFixture=read('tests/fixtures/web-control-centers-signed-reel-content-analysis-disposable.sql');
    const predecessors=analysisFixture.split('-- Shared analysis predecessors for both disposable proofs.');
    assert.equal(predecessors.length,2,'shared analysis fixture unavailable or ambiguous');
    sql(predecessors[1]);
    sql(streamPredecessor(catalog.approvedSha));
    captureCatalog();
    sql(c1.source);
    sql(c2.source);
    // The production insert trigger creates a scan before the receipt and link exist.
    // Reproduce that ordering with synthetic rows and historical activation markers.
    sql('create function private.fixture_enqueue_video_scan() returns trigger language plpgsql as $fixture$'+
      "begin insert into private.content_safety_scans(target_type,target_id) values('video',new.id); return new; end;$fixture$;"+
      'create trigger fixture_enqueue_video_scan after insert on public.videos for each row execute function private.fixture_enqueue_video_scan();'+
      'insert into private.content_safety_audio_transcripts values(gen_random_uuid());'+
      'insert into private.content_safety_visual_analyses values(gen_random_uuid());');
    checks+=await proveSignedReelCandidate({read,sql,scalar,roleScalar,denied,owner,otherOwner,liveProvider});
    assert.equal(catalogStates.length, migrations.length + 1);
    const states = Object.freeze(catalogStates);
    const digests = prepareCreatorStudioCatalogEvidence({ catalog, states });
    return Object.freeze({ states, digests, checks });
  } finally {
    database?.stop();
  }
}

// Isolated-only programmatic entry. It never evaluates command-line switches,
// reads Stream credentials or opens an external provider connection.
export function runCreatorStudioDisposableCatalogProof({ catalog }) {
  return runProof(catalog, null);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const liveRequested = process.argv.includes('--live-provider');
  let liveProvider;
  try {
    const approvedSha = execFileSync('git', ['--no-replace-objects', 'rev-parse', 'HEAD'], {
      cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    }).trim();
    const catalog = prepareCreatorStudioCatalog({ repositoryRoot: repo, approvedSha, migrations: manifestMigrations });
    if(liveRequested) {
      const {prepareSignedReelLiveProviderProof}=await import('./prove-web-control-centers-signed-reel-live-provider.mjs');
      try { liveProvider=await prepareSignedReelLiveProviderProof({read}); } finally {
        for(const name of Object.keys(process.env)) {
          if(name.startsWith('NELYON_CREATOR_QA_STREAM_')) delete process.env[name];
        }
      }
    }
    const { states, checks } = await runProof(catalog, liveProvider);
    if (liveProvider) {
      const evidence = liveProvider.finish({ checks });
      const marker = evidence.actualCloudflareStream ? 'SIGNED_REEL_LIVE_PROVIDER_PASS' : 'SIGNED_REEL_SIMULATED_TRANSPORT_PASS';
      console.log(marker + ' ' + JSON.stringify({ ...evidence, containerRemoved: true }));
    } else {
      console.log('CREATOR_STUDIO_DISPOSABLE_CATALOG_PASS ' + JSON.stringify({
        runtime: 'docker-postgres17', syntheticPredecessor: true, productionAccess: false,
        approvedSha, scopeSha256: catalog.scopeSha256, querySha256: catalog.querySha256, states,
      }));
      console.log('SIGNED_REEL_CANDIDATE_DISPOSABLE_PASS ' + JSON.stringify({ checks, runtime: 'docker-postgres17', containerRemoved: true }));
    }
  } catch (error) {
    if (!liveRequested) throw error;
    // Never expose raw provider URLs, JWK, token, UID, SQL or SDK errors.
    const diagnostic = liveProvider?.diagnostic() ?? { stage: 'provider_setup' };
    console.error('SIGNED_REEL_LIVE_PROVIDER_FAIL ' + JSON.stringify({ ...diagnostic, containerRemoved: true }));
    process.exitCode = 1;
  }
}
