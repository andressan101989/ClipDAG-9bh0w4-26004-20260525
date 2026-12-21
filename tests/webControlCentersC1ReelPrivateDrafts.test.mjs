import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root=path.resolve(import.meta.dirname,'..');
const migrations=path.join(root,'supabase','migrations');
const suffix='_web_control_centers_c1_reel_private_drafts.sql';
const names=()=>readdirSync(migrations).filter(name=>name.endsWith(suffix));
const migration=()=>{
  const found=names();
  assert.equal(found.length,1,'C1 requires exactly one forward-only Reel private-draft migration');
  return readFileSync(path.join(migrations,found[0]),'utf8');
};

function body(sql,name){
  const start=sql.search(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${name.replaceAll('.','\\.')}\\s*\\(`,'i'));
  assert.ok(start>=0,`missing ${name}`);
  const tail=sql.slice(start);
  const opening=/\bas\s+(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/i.exec(tail);
  assert.ok(opening,`missing body delimiter for ${name}`);
  const end=tail.indexOf(opening[1],opening.index+opening[0].length);
  assert.ok(end>=0,`unterminated ${name}`);
  return tail.slice(0,end+opening[1].length);
}

test('C1 is one forward-only extension and leaves historical B1/B2 source untouched',()=>{
  const sql=migration();
  assert.match(sql,/\bbegin\s*;/i);
  assert.match(sql,/\bcommit\s*;/i);
  assert.doesNotMatch(sql,/\brollback\s*;/i);
  assert.match(sql,/alter\s+table\s+private\.publication_drafts[\s\S]{0,700}\breel\b/i);
  assert.match(sql,/kind\s*<>\s*'reel'|kind\s*=\s*'reel'[\s\S]{0,200}state\s*<>\s*'published'/i);
  assert.doesNotMatch(sql,/create\s+table\s+(?:public|private)\.(?:reel_drafts|video_drafts|reel_schedules)/i);
});

test('publication_draft_video is private, signed, bounded, and never persists playback URLs',()=>{
  const sql=migration();
  assert.match(sql,/publication_draft_video/i);
  assert.match(sql,/add\s+column\s+publication_draft_generation\s+integer/i);
  assert.match(sql,/video_assets_publication_draft_generation_check[\s\S]{0,500}purpose\s*=\s*'publication_draft_video'[\s\S]{0,240}publication_draft_generation\s+is\s+not\s+null[\s\S]{0,160}publication_draft_generation\s*>=\s*1/i);
  assert.match(sql,/video_assets_publication_draft_generation_check[\s\S]{0,700}purpose\s*<>\s*'publication_draft_video'[\s\S]{0,180}publication_draft_generation\s+is\s+null/i);
  assert.match(sql,/video_assets_purpose_check[\s\S]{0,700}publication_draft_video/i);
  assert.match(sql,/publication_draft_video[\s\S]{0,500}max_duration_seconds\s*=\s*60/i);
  assert.match(sql,/publication_draft_video[\s\S]{0,1000}visibility\s*=\s*'private'/i);
  assert.match(sql,/require_signed_urls[\s\S]{0,100}'true'/i);
  assert.match(sql,/hls_url\s+is\s+null[\s\S]{0,180}dash_url\s+is\s+null[\s\S]{0,180}thumbnail_url\s+is\s+null/i);
  assert.match(sql,/duration_seconds\s*>\s*0[\s\S]{0,120}duration_seconds\s*<=\s*max_duration_seconds/i);
});

test('draft Stream link is one owner-matching durable reservation with a narrow lifecycle exception',()=>{
  const sql=migration();
  assert.match(sql,/video_asset_links_entity_type_check[\s\S]{0,900}'publication_draft'/i);
  assert.match(sql,/create\s+unique\s+index[\s\S]{0,300}video_asset_links[\s\S]{0,300}entity_type\s*=\s*'publication_draft'/i);
  const guard=body(sql,'private.guard_publication_draft_video_link_v1');
  assert.match(guard,/draft\.kind\s*(?:<>|=)\s*'reel'/i);
  assert.match(guard,/link|new\.owner_id/i);
  assert.match(guard,/asset\.owner_id|v_asset\.owner_id/i);
  assert.match(guard,/draft\.owner_id|v_draft\.owner_id/i);
  assert.match(guard,/publication_draft_video/i);
  assert.match(guard,/slot\s*(?:<>|=)\s*'media'/i);
  assert.match(guard,/(?:position|"position")\s*(?:<>|=)\s*0/i);
  assert.match(guard,/pending[\s\S]{0,200}uploading[\s\S]{0,200}processing[\s\S]{0,200}ready[\s\S]{0,200}failed/i);
  const lifecycle=body(sql,'private.guard_video_asset_link_lifecycle_v1');
  assert.match(lifecycle,/entity_type\s*=\s*'publication_draft'[\s\S]{0,300}publication_draft_video/i);
  assert.match(lifecycle,/v_status\s*<>\s*'ready'|v_status\s*=\s*'ready'/i);
});

test('allocation and replacement are service-only, draft-scoped, locked, and cleanup canonical',()=>{
  const sql=migration();
  const allocationName=/create\s+(?:or\s+replace\s+)?function\s+private\.([a-z0-9_]*publication_draft[a-z0-9_]*(?:reserve|upload|asset)[a-z0-9_]*)\s*\(/i.exec(sql)?.[1];
  assert.ok(allocationName,'missing private draft-scoped allocation authority');
  const allocation=body(sql,`private.${allocationName}`);
  assert.match(allocation,/p_draft_id/i);
  assert.match(allocation,/p_owner_id/i);
  assert.match(allocation,/for\s+update|pg_advisory_xact_lock/i);
  assert.match(allocation,/public\.reserve_stream_upload_asset/i);
  assert.match(allocation,/public\.video_asset_links/i);
  assert.match(allocation,/publication_draft_generation/i);
  assert.match(allocation,/schedule_video_asset_deletion_v1/i);
  assert.match(sql,new RegExp(`revoke\\s+all\\s+on\\s+function\\s+private\\.${allocationName}[\\s\\S]{0,250}authenticated[\\s\\S]{0,250}service_role`,'i'));
  assert.doesNotMatch(sql,new RegExp(`grant\\s+execute\\s+on\\s+function\\s+private\\.${allocationName}[\\s\\S]{0,180}authenticated`,'i'));

  const wrapper=body(sql,'public.reserve_publication_draft_video_upload_v1');
  assert.match(wrapper,/returns\s+jsonb/i);
  assert.match(wrapper,/jsonb_build_object\s*\([\s\S]{0,300}'status'[\s\S]{0,160}'asset_id'[\s\S]{0,160}'generation'/i);
  assert.match(sql,/revoke\s+all\s+on\s+function\s+public\.reserve_publication_draft_video_upload_v1[\s\S]{0,300}public[\s\S]{0,160}anon[\s\S]{0,160}authenticated[\s\S]{0,160}service_role/i);
  assert.match(sql,/grant\s+execute\s+on\s+function\s+public\.reserve_publication_draft_video_upload_v1[\s\S]{0,250}service_role/i);
});

test('canonical draft CRUD keeps signatures and adds live Reel projection without private delivery data',()=>{
  const sql=migration();
  for(const name of [
    'public.create_my_publication_draft_v1','public.get_my_publication_draft_v1',
    'public.list_my_publication_drafts_v1','public.update_my_publication_draft_v1',
    'public.delete_my_publication_draft_v1',
  ]){
    const fn=body(sql,name);
    assert.match(fn,/set\s+search_path\s*=\s*''/i);
    if(!name.includes('get_')&&!name.includes('list_')) assert.match(fn,/publication_draft_commands/i);
  }
  const projection=body(sql,'private.publication_draft_json_v1');
  assert.match(projection,/video_asset_links/i);
  assert.match(projection,/video_status/i);
  assert.match(projection,/video_error_code/i);
  assert.match(projection,/video_generation/i);
  assert.doesNotMatch(projection,/cloudflare_uid|upload_url|hls_url|dash_url|thumbnail_url|provider_metadata|original_filename|error_message/i);
  assert.match(sql,/schedule_video_asset_deletion_v1/i);
});

test('C1 does not enable Reel publishing or scheduling',()=>{
  const sql=migration();
  assert.doesNotMatch(sql,/create\s+(?:or\s+replace\s+)?function\s+private\.publish_publication_draft_as_actor_v[2-9]/i);
  assert.doesNotMatch(sql,/create\s+(?:or\s+replace\s+)?function\s+public\.schedule_my_reel/i);
  assert.doesNotMatch(sql,/insert\s+into\s+public\.videos/i);
  assert.doesNotMatch(sql,/insert\s+into\s+private\.publication_receipts/i);
  assert.match(sql,/publication_schedule[\s\S]{0,500}(?:photo|carousel)|kind\s+not\s+in\s*\(\s*'photo'\s*,\s*'carousel'/i);
});

test('direct table reads hide Reel draft assets and links while RPC ACL stays least privilege',()=>{
  const sql=migration();
  assert.match(sql,/drop\s+policy\s+(?:if\s+exists\s+)?video_assets_select_own/i);
  assert.match(sql,/create\s+policy\s+video_assets_select_own[\s\S]{0,650}publication_draft_video/i);
  assert.match(sql,/drop\s+policy\s+(?:if\s+exists\s+)?video_asset_links_select_own/i);
  assert.match(sql,/create\s+policy\s+video_asset_links_select_own[\s\S]{0,650}publication_draft/i);
  assert.match(sql,/revoke\s+all\s+on\s+function\s+public\.create_my_publication_draft_v1[\s\S]{0,500}public[\s\S]{0,200}anon[\s\S]{0,200}authenticated[\s\S]{0,200}service_role/i);
  assert.match(sql,/grant\s+execute\s+on\s+function\s+public\.create_my_publication_draft_v1[\s\S]{0,250}authenticated/i);
});

test('C1 extends canonical Stream cleanup instead of deleting provider rows or bytes directly',()=>{
  const sql=migration();
  assert.match(sql,/cleanup_stale_stream_video_records_b1_core/i);
  assert.match(sql,/publication_draft_video/i);
  assert.doesNotMatch(sql,/delete\s+from\s+public\.video_assets/i);
  assert.doesNotMatch(sql,/http(?:_request)?\s*\(|net\.http|cloudflare\.com/i);
});

test('C1 disposable proof: ownership, lifecycle, replay, cleanup, and zero publication side effects',{timeout:650_000},t=>{
  const result=spawnSync(process.execPath,['scripts/prove-web-control-centers-c1-reel-private-drafts-disposable.mjs'],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:600_000,
    env:{...process.env,TEMP:'D:/CodexTemp/web-control-centers-c1-reel-private-drafts/tmp',TMP:'D:/CodexTemp/web-control-centers-c1-reel-private-drafts/tmp'},
  });
  assert.equal(result.status,0,`${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout,/C1_REEL_PRIVATE_DRAFTS_DISPOSABLE_PASS/);
  assert.match(result.stdout,/"serverStopped":true,"directoryRemoved":true/);
  t.diagnostic(result.stdout.trim());
});
