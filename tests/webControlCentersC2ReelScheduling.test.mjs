import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root=path.resolve(import.meta.dirname,'..');
const migrations=path.join(root,'supabase','migrations');
const suffix='_web_control_centers_c2_reel_scheduling_adapter.sql';
const names=()=>readdirSync(migrations).filter(name=>name.endsWith(suffix));
const migration=()=>{
  const found=names();
  assert.equal(found.length,1,'C2 requires exactly one CLI-generated forward-only migration');
  return readFileSync(path.join(migrations,found[0]),'utf8');
};

function body(sql,name){
  const escaped=name.replaceAll('.','\\.');
  const start=sql.search(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${escaped}\\s*\\(`,'i'));
  assert.ok(start>=0,`missing ${name}`);
  const tail=sql.slice(start);
  const opening=/\bas\s+(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/i.exec(tail);
  assert.ok(opening,`missing body delimiter for ${name}`);
  const end=tail.indexOf(opening[1],opening.index+opening[0].length);
  assert.ok(end>=0,`unterminated ${name}`);
  return tail.slice(0,end+opening[1].length);
}

test('C2 is one forward-only extension with production Reel activation NOT_PROVEN',()=>{
  const sql=migration();
  assert.match(sql,/\bbegin\s*;/i);
  assert.match(sql,/\bcommit\s*;/i);
  assert.doesNotMatch(sql,/\brollback\s*;/i);
  assert.match(sql,/create\s+table\s+private\.publication_reel_schedule_policy/i);
  assert.match(sql,/activation_state[\s\S]{0,240}=\s*'not_proven'/i);
  assert.match(sql,/publication_boundary_enabled[\s\S]{0,240}=\s*false/i);
  assert.match(sql,/insert\s+into\s+private\.publication_reel_schedule_policy[\s\S]{0,500}'not_proven'/i);
  assert.match(sql,/insert\s+into\s+private\.publication_reel_schedule_policy[\s\S]{0,700}false/i);
  assert.match(sql,/stream_require_signed_urls_transition/i);
  assert.match(sql,/force\s+row\s+level\s+security/i);
  assert.doesNotMatch(sql,/create\s+table\s+(?:public|private)\.(?:reel_schedules|scheduled_reels|reel_posts)/i);
});

test('C2 durable operation journal binds generation, claim and immutable source identity',()=>{
  const sql=migration();
  assert.match(sql,/create\s+table\s+private\.publication_schedule_stream_operations/i);
  assert.match(sql,/create\s+table\s+private\.publication_schedule_stream_events/i);
  for(const field of ['schedule_id','generation','operation_id','source_asset_id','source_generation','source_fingerprint','desired_require_signed_urls','state','claim_token_hash']){
    assert.match(sql,new RegExp(`\\b${field}\\b`,'i'),`missing ${field}`);
  }
  assert.match(sql,/reserved[\s\S]{0,400}external_pending[\s\S]{0,400}external_observed[\s\S]{0,400}outcome_unknown[\s\S]{0,400}reconcile_pending/i);
  assert.match(sql,/unique[\s\S]{0,300}schedule_id[\s\S]{0,160}generation/i);
  assert.match(sql,/create\s+unique\s+index[\s\S]{0,500}source_asset_id[\s\S]{0,500}outcome_unknown[\s\S]{0,300}reconcile_pending/i);
  assert.match(sql,/foreign\s+key[\s\S]{0,300}video_assets/i);
  assert.match(sql,/force\s+row\s+level\s+security/gi);
  assert.doesNotMatch(sql,/grant\s+(?:select|insert|update|delete|all)[\s\S]{0,160}publication_schedule_stream_(?:operations|events)[\s\S]{0,160}(?:authenticated|anon|service_role)/i);
});

test('owner admission derives identity, serializes limits and fails closed before provider work',()=>{
  const sql=migration();
  const execute=body(sql,'private.execute_publication_schedule_command_v1');
  assert.match(execute,/auth\.uid\s*\(\s*\)/i);
  assert.match(execute,/publication_reel_schedule_not_proven/i);
  assert.match(execute,/publication_reel_schedule_policy/i);
  assert.match(execute,/reconcile_pending/i);
  assert.doesNotMatch(execute,/p_owner|owner_id\s*:=\s*p_/i);
  const capacity=body(sql,'private.require_publication_reel_schedule_capacity_v1');
  assert.match(capacity,/max_active_schedules_per_owner/i);
  assert.match(capacity,/lock_publication_reel_schedule_owner_v1\s*\(\s*p_owner_id\s*\)/i);
  const ownerGate=body(sql,'private.lock_publication_reel_schedule_owner_v1');
  assert.match(ownerGate,/pg_advisory_xact_lock[\s\S]{0,300}owner/i);
  assert.match(capacity,/reconcile_pending/i);
  const source=body(sql,'private.require_publication_reel_source_v1');
  assert.match(source,/publication_draft_video/i);
  assert.match(source,/require_signed_urls/i);
  assert.match(source,/visibility[\s\S]{0,100}'private'/i);
  assert.match(source,/status[\s\S]{0,100}'ready'/i);
  assert.match(source,/publication_draft_generation/i);
  assert.match(source,/duration_seconds/i);
  assert.match(source,/size_bytes/i);
  const guard=body(sql,'private.guard_publication_schedule_draft_kind_c1');
  assert.match(guard,/tg_op\s*=\s*'UPDATE'/i);
  assert.match(guard,/new\.draft_id\s+is\s+distinct\s+from\s+old\.draft_id/i);
  assert.match(guard,/new\.owner_id\s+is\s+distinct\s+from\s+old\.owner_id/i);
  assert.match(guard,/v_kind\s*=\s*'reel'[\s\S]{0,160}return\s+new/i,
    'internal state-only Reel updates must not re-enter the fixed-OFF insert gate');
});

test('typed prepare and journal RPCs retain the B2 claim/generation/token fence',()=>{
  const sql=migration();
  const prepare=body(sql,'public.prepare_publication_schedule_v1');
  assert.match(prepare,/private\.require_publication_claim_v1/i);
  assert.match(prepare,/adapter_kind/i);
  assert.match(prepare,/stream_reel_visibility_v1/i);
  assert.doesNotMatch(prepare,/v_result\s*\|\|[\s\S]{0,160}r2_image_copy_v1/i,
    'the historical image prepare response must remain byte-compatible');
  for(const name of [
    'public.begin_publication_schedule_stream_operation_v1',
    'public.observe_publication_schedule_stream_operation_v1',
    'public.mark_publication_schedule_stream_unknown_v1',
  ]){
    const fn=body(sql,name);
    assert.match(fn,/require_publication_service_v1/i);
    assert.match(fn,/require_publication_(?:claim|stream_operation_claim)_v1|publication_schedule_fence_invalid/i);
    assert.match(fn,/p_schedule_id/i);
    assert.match(fn,/p_generation/i);
    assert.match(fn,/p_claim_token/i);
    assert.match(fn,/set\s+search_path\s*=\s*''/i);
  }
  const reconcile=body(sql,'public.reconcile_publication_schedule_stream_operation_v1');
  assert.match(reconcile,/require_publication_service_v1/i);
  assert.match(reconcile,/p_operation_id/i);
  assert.match(reconcile,/p_reconcile_token/i);
  assert.match(reconcile,/publication_schedule_fence_invalid/i);
  assert.match(reconcile,/set\s+search_path\s*=\s*''/i);
});

test('generic B2 failure and lease recovery cannot requeue an externally uncertain Reel',()=>{
  const sql=migration();
  assert.match(sql,/alter\s+function\s+public\.fail_publication_schedule_v1[\s\S]{0,240}rename\s+to\s+fail_publication_schedule_b2_core_v1/i);
  assert.match(sql,/alter\s+function\s+public\.reconcile_publication_schedules_v1[\s\S]{0,240}rename\s+to\s+reconcile_publication_schedules_b2_core_v1/i);
  const fail=body(sql,'public.fail_publication_schedule_v1');
  assert.match(fail,/publication_schedule_stream_operations/i);
  assert.match(fail,/external_pending|outcome_unknown|reconcile_pending|external_observed/i);
  assert.match(fail,/reconcile_pending/i);
  assert.match(fail,/fail_publication_schedule_b2_core_v1/i);
  const reconcile=body(sql,'public.reconcile_publication_schedules_v1');
  assert.match(reconcile,/publication_schedule_stream_operations/i);
  assert.match(reconcile,/reconcile_pending/i);
  assert.match(reconcile,/reconcile_publication_schedules_b2_core_v1/i);
  for(const core of ['fail_publication_schedule_b2_core_v1','reconcile_publication_schedules_b2_core_v1']){
    assert.match(sql,new RegExp(`revoke\\s+all\\s+on\\s+function\\s+public\\.${core}`,'i'));
  }
});

test('pre-boundary retry, external failure callbacks and reserved lease recovery stay correctly fenced',()=>{
  const sql=migration();
  const fail=body(sql,'public.fail_publication_schedule_v1');
  assert.match(fail,/require_publication_stream_operation_claim_v1/i,
    'an external Reel callback must validate the operation claim token before transition');
  const core=fail.search(/fail_publication_schedule_b2_core_v1/i);
  const abandoned=fail.search(/['"]abandoned['"]/i);
  assert.ok(core>=0&&abandoned>core,
    'reserved may be abandoned only after the B2 core proves a terminal result');
  assert.match(fail,/retryable_failed/i,
    'retryable pre-boundary failure must retain its reserved operation');

  const reconcile=body(sql,'public.reconcile_publication_schedules_v1');
  assert.match(reconcile,/schedule\.state\s+in\s*\(\s*'terminal_failed'\s*,\s*'cancelled'\s*\)/i,
    'only a schedule already proven terminal/cancelled may abandon reserved work');
  assert.doesNotMatch(reconcile,/operation\.state\s*=\s*'reserved'[\s\S]{0,260}schedule\.state\s+in\s*\(\s*'claimed'/i,
    'an active expired reserved operation must reach the B2 retry decision intact');
  assert.match(reconcile,/v_handled[\s\S]{0,1600}reconcile_publication_schedules_b2_core_v1\(v_limit-v_handled\)/i,
    'cleanup, external recovery and B2 recovery must share one bounded budget');
  assert.match(sql,/create\s+index[\s\S]{0,220}publication_schedule_stream_operations[\s\S]{0,220}state\s*=\s*'reserved'/i,
    'reserved cleanup requires a matching partial index');
});

test('owner admission orders locks, replays exact commands before mutable validation and excludes the current draft',()=>{
  const sql=migration();
  const command=body(sql,'private.execute_publication_schedule_command_v1');
  const replay=command.search(/publication_schedule_command_replay/i);
  const policy=command.search(/require_publication_reel_schedule_policy_v1/i);
  const capacity=command.search(/require_publication_reel_schedule_capacity_v1/i);
  assert.ok(replay>=0&&policy>replay&&capacity>policy,
    'exact command replay must precede mutable policy/capacity validation');
  assert.match(command,/v_operation_state\s*=\s*'reserved'[\s\S]{0,420}['"]abandoned['"]/i,
    'reschedule must retire only a pre-boundary reservation after the core advances generation');
  assert.match(command,/require_publication_reel_source_v1[\s\S]{0,260}p_target_id[\s\S]{0,160}v_generation/i,
    'existing schedules must validate their own schedule/generation instead of self-blocking');

  const replayHelper=body(sql,'private.publication_schedule_command_replay_v1');
  const gate=replayHelper.search(/lock_publication_draft_v1/i);
  const owner=replayHelper.search(/lock_publication_reel_schedule_owner_v1/i);
  const receipt=replayHelper.search(/publication_schedule_commands/i);
  assert.ok(gate>=0&&owner>gate&&receipt>owner,
    'owner Reel commands must use draft gate -> owner gate -> command receipt');

  const limit=body(sql,'private.require_publication_reel_schedule_capacity_v1');
  assert.match(limit,/schedule\.draft_id\s*(?:<>|is\s+distinct\s+from)\s*p_draft_id/i,
    'the current draft must not consume its own reschedule/retry slot');
});

test('begin revalidates the exact C1 source before authorizing one external attempt',()=>{
  const sql=migration();
  const begin=body(sql,'public.begin_publication_schedule_stream_operation_v1');
  const source=begin.search(/require_publication_reel_source_v1/i);
  const operationLock=begin.search(/publication_schedule_stream_operations[\s\S]{0,180}for\s+update/i);
  assert.ok(source>=0&&operationLock>source,
    'source identity must be relocked and recomputed before the operation row is authorized');
  assert.match(begin,/source_generation/i);
  assert.match(begin,/source_fingerprint/i);
  assert.match(begin,/source_asset_id/i);
  assert.match(begin,/publication_schedule_identity_conflict/i);
});

test('reconciliation writes a durable exact-command receipt before clearing its active token',()=>{
  const sql=migration();
  assert.match(sql,/create\s+table\s+private\.publication_schedule_stream_reconcile_receipts/i);
  assert.match(sql,/publication_schedule_stream_reconcile_receipts[\s\S]{0,900}primary\s+key\s*\(\s*operation_id\s*,\s*reconcile_token_hash\s*\)/i);
  assert.match(sql,/alter\s+table\s+private\.publication_schedule_stream_reconcile_receipts\s+force\s+row\s+level\s+security/i);
  const reconcile=body(sql,'public.reconcile_publication_schedule_stream_operation_v1');
  const receiptRead=reconcile.search(/publication_schedule_stream_reconcile_receipts/i);
  const fence=reconcile.search(/publication_schedule_fence_invalid/i);
  const receiptWrite=reconcile.lastIndexOf('publication_schedule_stream_reconcile_receipts');
  assert.ok(receiptRead>=0&&receiptRead<fence,
    'an exact committed reconciliation replay must be returned before active-token expiry checks');
  assert.ok(receiptWrite>fence,'first completion must persist a durable receipt');
  assert.match(reconcile,/request_fingerprint/i);
  assert.match(reconcile,/publication_schedule_command_conflict/i);
});

test('journal lock order, reserved adoption and safe pre-mutation cancellation are explicit',()=>{
  const sql=migration();
  assert.match(sql,/create\s+function\s+private\.lock_publication_schedule_stream_operation_v1/i);
  const lock=body(sql,'private.lock_publication_schedule_stream_operation_v1');
  const draftGate=lock.search(/lock_publication_draft_v1/i);
  const scheduleLock=lock.search(/publication_schedules[\s\S]{0,180}for\s+update/i);
  const operationLock=lock.search(/publication_schedule_stream_operations[\s\S]{0,180}for\s+update/i);
  assert.ok(draftGate>=0&&scheduleLock>draftGate&&operationLock>scheduleLock,
    'journal paths must lock draft gate, schedule, then operation');
  const source=body(sql,'private.require_publication_reel_source_v1');
  assert.match(source,/p_schedule_id/i);
  assert.match(source,/p_generation/i);
  assert.match(source,/schedule_id\s*<>|schedule_id\s+is\s+distinct\s+from/i);
  assert.match(sql,/\babandoned\b/i);
  const command=body(sql,'private.execute_publication_schedule_command_v1');
  assert.match(command,/['"]abandoned['"]/i);
  assert.match(command,/['"]reserved['"]/i);
  const fingerprint=body(sql,'private.publication_reel_source_fingerprint_v1');
  assert.match(fingerprint,/max_duration_seconds/i);
});

test('bounded reconciliation records fresh observations without allowing state rollback',()=>{
  const sql=migration();
  const transition=body(sql,'private.transition_publication_schedule_stream_operation_v1');
  assert.match(transition,/p_observed_require_signed_urls/i);
  assert.match(transition,/observed_at/i);
  assert.match(transition,/record_publication_schedule_stream_event_v1/i);
  assert.doesNotMatch(transition,/if\s+v_operation\.state\s*=\s*p_next_state\s+then[\s\S]{0,240}return/i,
    'same-state observation must not return before recording fresh facts');
  const events=body(sql,'private.record_publication_schedule_stream_event_v1');
  assert.match(events,/reconciliation_attempt_count/i);
});

test('unknown provider outcome is reconciliation-first and cannot become publication success',()=>{
  const sql=migration();
  const unknown=body(sql,'public.mark_publication_schedule_stream_unknown_v1');
  assert.match(unknown,/outcome_unknown/i);
  assert.match(unknown,/reconcile_pending/i);
  assert.match(unknown,/state\s*=\s*'external_pending'/i);
  assert.doesNotMatch(unknown,/update[\s\S]{0,180}state\s*=\s*'external_pending'/i);
  const publish=body(sql,'public.publish_publication_schedule_v1');
  assert.match(publish,/publication_reel_schedule_not_proven/i);
  assert.doesNotMatch(sql,/update\s+public\.video_assets[\s\S]{0,300}(?:purpose|visibility|require_signed_urls)/i);
  assert.doesNotMatch(sql,/insert\s+into\s+public\.videos/i);
  assert.doesNotMatch(sql,/insert\s+into\s+private\.publication_receipts/i);
  assert.doesNotMatch(sql,/(?:cloudflare\.com|api\.cloudflare|net\.http|http_request)\s*\(/i);
});

test('cancel and reschedule preserve source media while stale generations cannot finalize',()=>{
  const sql=migration();
  const command=body(sql,'private.execute_publication_schedule_command_v1');
  assert.match(command,/execute_publication_schedule_command_b2_core_v1/i);
  assert.match(sql,/alter\s+function\s+private\.execute_publication_schedule_command_v1[\s\S]{0,240}rename\s+to\s+execute_publication_schedule_command_b2_core_v1/i);
  assert.doesNotMatch(command,/schedule_video_asset_deletion_v1|delete\s+from\s+public\.video_asset_links/i);
  const reconcile=body(sql,'public.reconcile_publication_schedule_stream_operation_v1');
  assert.match(reconcile,/operation_id/i);
  assert.match(reconcile,/reconcile_token/i);
  assert.match(reconcile,/outcome_unknown|reconcile_pending/i);
  assert.doesNotMatch(reconcile,/schedule_video_asset_deletion_v1|delete\s+from\s+public\.video_asset_links/i);
  const retention=body(sql,'private.guard_publication_draft_video_operation_retention_v1');
  assert.match(retention,/tg_op\s+(?:=\s*'delete'|in\s*\([^)]*'delete')/i);
  assert.match(retention,/publication_schedule_stream_operations/i);
  assert.match(retention,/outcome_unknown|reconcile_pending|external_pending/i);
});

test('C2 ACL keeps policy and provider journal private and owner output redacted',()=>{
  const sql=migration();
  for(const table of ['publication_reel_schedule_policy','publication_schedule_stream_operations','publication_schedule_stream_reconcile_receipts','publication_schedule_stream_events']){
    assert.match(sql,new RegExp(`alter\\s+table\\s+private\\.${table}\\s+enable\\s+row\\s+level\\s+security`,'i'));
    assert.match(sql,new RegExp(`alter\\s+table\\s+private\\.${table}\\s+force\\s+row\\s+level\\s+security`,'i'));
    assert.match(sql,new RegExp(`revoke\\s+all\\s+on[\\s\\S]{0,400}private\\.${table}[\\s\\S]{0,400}from\\s+public\\s*,?\\s*anon\\s*,?\\s*authenticated\\s*,?\\s*service_role`,'i'));
  }
  assert.doesNotMatch(sql,/create\s+(?:or\s+replace\s+)?function\s+private\.publication_schedule_json_v1/i);
  const b2=readFileSync(path.join(migrations,'20261108061946_web_control_centers_b2_scheduled_publishing.sql'),'utf8');
  const projection=body(b2,'private.publication_schedule_json_v1');
  assert.doesNotMatch(projection,/cloudflare_uid|operation_id|claim_token|claim_expires_at|source_fingerprint|provider_error|playback|upload_url/i);
});

test('C2 disposable proof: admission, races, uncertainty, source retention and image regression',{timeout:650_000},t=>{
  const result=spawnSync(process.execPath,['scripts/prove-web-control-centers-c2-reel-scheduling-disposable.mjs'],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:600_000,
    env:{...process.env,TEMP:'D:/CodexTemp/web-control-centers-c2/tmp',TMP:'D:/CodexTemp/web-control-centers-c2/tmp'},
  });
  assert.equal(result.status,0,`${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout,/C2_REEL_SCHEDULING_DISPOSABLE_PASS/);
  assert.match(result.stdout,/"serverStopped":true,"directoryRemoved":true/);
  t.diagnostic(result.stdout.trim());
});

test('C2 real predecessor-chain proof applies B1, B2, C1 and C2 together',{timeout:650_000},t=>{
  const result=spawnSync(process.execPath,['scripts/prove-web-control-centers-c2-real-integration-disposable.mjs'],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:600_000,
    env:{...process.env,TEMP:'D:/CodexTemp/web-control-centers-c2/tmp',TMP:'D:/CodexTemp/web-control-centers-c2/tmp'},
  });
  assert.equal(result.status,0,`${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout,/C2_REAL_INTEGRATION_DISPOSABLE_PASS/);
  assert.match(result.stdout,/"serverStopped":true,"directoryRemoved":true/);
  t.diagnostic(result.stdout.trim());
});
