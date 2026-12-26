import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

function load(path) {
  const exports = {};
  const source = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, {
    exports,
    require(name) { assert.fail(`unexpected runtime import ${name}`); },
    Uint8Array, AbortController, AbortSignal, crypto: webcrypto,
    setTimeout, clearTimeout, Request, Response, TextEncoder, TextDecoder,
  }, { filename: path });
  return exports;
}

const workerPath = 'supabase/functions/process-scheduled-publications/worker.ts';
const worker = load(workerPath);
const run = (...args) => worker.processScheduledPublicationBatch(...args);
const scheduleId = '10000000-0000-4000-8000-000000000001';
const operationId = '20000000-0000-4000-8000-000000000001';
const claimToken = '30000000-0000-4000-8000-000000000001';
const providerReference = 'opaque-provider-reference';
const claim = Object.freeze({
  schedule_id: scheduleId, generation: 4, claim_token: claimToken,
  claim_expires_at: '2026-11-08T12:05:00Z', attempt_count: 1, revision: 2,
});
const prepared = Object.freeze({
  schedule_id: scheduleId, generation: 4, claim_expires_at: claim.claim_expires_at,
  adapter_kind: 'stream_reel_visibility_v1', operation_id: operationId,
  operation_state: 'reserved', provider_reference: providerReference,
  desired_require_signed_urls: false,
});
const counters = Object.freeze({ claimed: 1, published: 0, retried: 0, terminal: 0, stale: 0 });

function fixture(options = {}) {
  const calls = [];
  const provider = [];
  let claimsReturned = false;
  let reconcileReturned = false;
  let observeWrites = 0;
  const db = { async rpc(name, args) {
    calls.push({ name, args: JSON.parse(JSON.stringify(args)) });
    if (options.rpc) {
      const result = await options.rpc(name, args, { observeWrites });
      if (result !== undefined) return result;
    }
    if (name === 'reconcile_publication_schedules_v1') return { data: { recovered: 0, released: 0 }, error: null };
    if (name === 'claim_publication_schedule_stream_reconciliations_v1') {
      if (reconcileReturned || !options.reconciliation) return { data: [], error: null };
      reconcileReturned = true;
      return { data: [{
        operation_id: operationId, schedule_id: scheduleId, generation: 4,
        reconcile_token: '40000000-0000-4000-8000-000000000001',
        reconcile_expires_at: claim.claim_expires_at,
        provider_reference: providerReference,
        desired_require_signed_urls: false, operation_state: options.reconcileState ?? 'reconcile_pending',
      }], error: null };
    }
    if (name === 'claim_publication_schedules_v1') {
      if (claimsReturned || options.reconciliation || options.empty) return { data: [], error: null };
      claimsReturned = true;
      return { data: [claim], error: null };
    }
    if (name === 'prepare_publication_schedule_v1') return { data: prepared, error: null };
    if (name === 'begin_publication_schedule_stream_operation_v1') {
      if (options.beginLost) return { data: null, error: { message: 'private begin response lost' } };
      return { data: {
        operation_id: operationId, schedule_id: scheduleId, generation: 4,
        state: options.beginState ?? (options.mayMutate === false ? 'reconcile_pending' : 'external_pending'),
        may_mutate: options.mayMutate !== false, replayed: options.mayMutate === false,
      }, error: null };
    }
    if (name === 'observe_publication_schedule_stream_operation_v1') {
      observeWrites++;
      if (options.observeWriteLost && observeWrites === 1) return { data: null, error: { message: 'private observation response lost', name: 'TypeError' } };
      return { data: { operation_id: operationId, schedule_id: scheduleId, generation: 4, state: 'external_observed', replayed: observeWrites > 1 }, error: null };
    }
    if (name === 'mark_publication_schedule_stream_unknown_v1') return { data: { operation_id: operationId, state: 'reconcile_pending' }, error: null };
    if (name === 'reconcile_publication_schedule_stream_operation_v1') return { data: { operation_id: operationId, state: 'reconcile_pending' }, error: null };
    if (name === 'fail_publication_schedule_v1') return { data: { schedule_id: scheduleId, state: 'terminal_failed', retryable: false }, error: null };
    assert.fail(`unexpected RPC ${name}`);
  } };
  const reels = {
    async mutateOnce(input) {
      provider.push({ kind: 'mutate', input });
      if (options.mutationLost) throw Object.assign(new Error('private mutation response'), { name: 'TypeError' });
      if (options.mutationHangs) return new Promise(() => {});
    },
    async observeOnce(input) {
      provider.push({ kind: 'observe', input });
      if (options.readbackFails) throw Object.assign(new Error('private readback response'), { name: 'NetworkError' });
      if (options.malformedObservation) return { providerReference: 'wrong-provider', requireSignedUrls: false };
      return { providerReference, requireSignedUrls: options.observedSigned ?? false };
    },
  };
  const objects = {
    get: async () => assert.fail('Reel branch must not call the R2 image adapter'),
    putIfAbsent: async () => assert.fail('Reel branch must not call the R2 image adapter'),
  };
  return { deps: { db, objects, reels, now: () => Date.parse('2026-11-08T12:00:00Z') }, calls, provider };
}

const names = f => f.calls.map(call => call.name);

test('injected Reel adapter authorizes at most one mutation, observes once, and never publishes', async () => {
  const f = fixture();
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), counters);
  assert.deepEqual(f.provider.map(item => item.kind), ['mutate', 'observe']);
  assert.equal(f.provider[0].input.operationId, operationId);
  assert.equal(f.provider[0].input.providerReference, providerReference);
  assert.equal(f.provider[0].input.desiredRequireSignedUrls, false);
  assert.ok(names(f).includes('begin_publication_schedule_stream_operation_v1'));
  assert.ok(names(f).includes('observe_publication_schedule_stream_operation_v1'));
  assert.ok(!names(f).includes('publish_publication_schedule_v1'));
  assert.ok(!names(f).includes('fail_publication_schedule_v1'));
});

test('lost begin response performs zero provider work and never falls into generic retry', async () => {
  const f = fixture({ beginLost: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), counters);
  assert.equal(f.provider.length, 0);
  assert.equal(names(f).filter(name => name === 'mark_publication_schedule_stream_unknown_v1').length, 1);
  assert.ok(!names(f).includes('fail_publication_schedule_v1'));
});

test('begin authorization state must match may_mutate before any provider call', async () => {
  const f = fixture({ beginState: 'reserved' });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), counters);
  assert.equal(f.provider.length, 0);
  assert.equal(names(f).filter(name => name === 'mark_publication_schedule_stream_unknown_v1').length, 1);
  assert.ok(!names(f).includes('fail_publication_schedule_v1'));
});

test('lost mutation response is durable uncertainty with no retry, readback, rollback, or publish', async () => {
  const f = fixture({ mutationLost: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), counters);
  assert.deepEqual(f.provider.map(item => item.kind), ['mutate']);
  assert.equal(names(f).filter(name => name === 'mark_publication_schedule_stream_unknown_v1').length, 1);
  assert.ok(!names(f).includes('fail_publication_schedule_v1'));
  assert.ok(!names(f).includes('publish_publication_schedule_v1'));
});

test('an adopted external operation is observation-only', async () => {
  const f = fixture({ mayMutate: false, observedSigned: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), counters);
  assert.deepEqual(f.provider.map(item => item.kind), ['observe']);
  const observed = f.calls.find(call => call.name === 'observe_publication_schedule_stream_operation_v1');
  assert.equal(observed.args.p_observed_require_signed_urls, true);
});

test('missing production adapter stops before begin and persists only configuration_missing', async () => {
  const f = fixture(); delete f.deps.reels;
  const result = await run(f.deps);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ...counters, terminal: 1 });
  assert.ok(!names(f).includes('begin_publication_schedule_stream_operation_v1'));
  const failed = f.calls.find(call => call.name === 'fail_publication_schedule_v1');
  assert.equal(failed.args.p_error_code, 'configuration_missing');
  assert.equal(failed.args.p_retryable, false);
});

test('readback failure or identity mismatch records uncertainty without leaking provider details', async t => {
  for (const options of [{ readbackFails: true }, { malformedObservation: true }]) {
    await t.test(JSON.stringify(options), async () => {
      const f = fixture(options);
      const result = await run(f.deps);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), counters);
      assert.deepEqual(f.provider.map(item => item.kind), ['mutate', 'observe']);
      assert.equal(names(f).filter(name => name === 'mark_publication_schedule_stream_unknown_v1').length, 1);
      assert.doesNotMatch(JSON.stringify(result), /provider|private|opaque/i);
      assert.ok(!names(f).includes('publish_publication_schedule_v1'));
    });
  }
});

test('lost observation persistence replays only the exact database write', async () => {
  const f = fixture({ observeWriteLost: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), counters);
  assert.deepEqual(f.provider.map(item => item.kind), ['mutate', 'observe']);
  assert.equal(names(f).filter(name => name === 'observe_publication_schedule_stream_operation_v1').length, 2);
  assert.equal(names(f).filter(name => name === 'mark_publication_schedule_stream_unknown_v1').length, 0);
});

test('reconciliation claims can observe but can never mutate', async () => {
  const f = fixture({ reconciliation: true, observedSigned: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), { ...counters, claimed: 0 });
  assert.deepEqual(f.provider.map(item => item.kind), ['observe']);
  assert.ok(names(f).includes('reconcile_publication_schedule_stream_operation_v1'));
  assert.ok(!names(f).includes('begin_publication_schedule_stream_operation_v1'));
});

test('malformed reconciliation state is rejected before provider observation', async () => {
  const f = fixture({ reconciliation: true, reconcileState: 'reserved' });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps))), { ...counters, claimed: 0 });
  assert.equal(f.provider.length, 0);
  assert.ok(!names(f).includes('reconcile_publication_schedule_stream_operation_v1'));
});

test('provider timeout that ignores abort becomes uncertainty and never starts a second mutation', { timeout: 1500 }, async () => {
  const f = fixture({ mutationHangs: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await run(f.deps, { providerTimeoutMs: 5 }))), counters);
  assert.deepEqual(f.provider.map(item => item.kind), ['mutate']);
  assert.equal(names(f).filter(name => name === 'mark_publication_schedule_stream_unknown_v1').length, 1);
});

test('production Edge entrypoint constructs no Stream adapter or Cloudflare mutation dependency', () => {
  const source = readFileSync('supabase/functions/process-scheduled-publications/index.ts', 'utf8');
  assert.doesNotMatch(source, /reelAdapter|mutateOnce|observeOnce|CLOUDFLARE|cloudflarestream|fetch\s*\(/i);
});


test('signed-only Reel commits the exact fence without any provider or second publication route',async()=>{
  const postId='70000000-0000-4000-8000-000000000001';
  let callsToCommit=0;
  const state=fixture({rpc(name,args){
    if(name==='prepare_publication_schedule_v1') return {data:{
      schedule_id:claim.schedule_id,generation:claim.generation,claim_expires_at:claim.claim_expires_at,
      adapter_kind:'signed_reel_commit_v1',
    },error:null};
    if(name==='publish_publication_schedule_v1'){
      callsToCommit++;
      assert.deepEqual(JSON.parse(JSON.stringify(args)),{
        p_schedule_id:claim.schedule_id,p_generation:claim.generation,p_claim_token:claim.claim_token,
      });
      if(callsToCommit===1)return {data:null,error:{message:'network error',name:'TypeError'}};
      return {data:{schedule_id:claim.schedule_id,generation:claim.generation,state:'published',post_id:postId},error:null};
    }
  }});
  delete state.deps.reels;
  const outcome=await run(state.deps);
  assert.equal(outcome.published,1);
  assert.equal(outcome.claimed,1);
  assert.equal(callsToCommit,2,'lost response retries the exact fenced SQL receipt once');
  assert.equal(state.provider.length,0);
  assert.equal(state.calls.some(c=>c.name==='begin_publication_schedule_stream_operation_v1'),false);
});

test('signed-only Reel rejects surplus provider fields before committing',async()=>{
  const state=fixture({rpc(name){
    if(name==='prepare_publication_schedule_v1')return {data:{
      schedule_id:claim.schedule_id,generation:claim.generation,claim_expires_at:claim.claim_expires_at,
      adapter_kind:'signed_reel_commit_v1',provider_reference:'forbidden',
    },error:null};
  }});
  delete state.deps.reels;
  const outcome=await run(state.deps);
  assert.equal(outcome.terminal,1);
  assert.equal(state.calls.some(c=>c.name==='publish_publication_schedule_v1'),false);
  assert.equal(state.provider.length,0);
});
