import assert from 'node:assert/strict';
import test from 'node:test';
import * as issuer from '../scripts/nelyon-private-authority-issuer.mjs';
import { createProtectedB2JournalStore } from '../scripts/nelyon-private-authority-cli.mjs';

const stages = ['plan', 'gate', 'authority', 'migrations', 'function:ai-handoff',
  'function:cleanup-stale-media-uploads', 'function:content-safety-scan', 'function:create-media-upload',
  'function:finalize-media-upload', 'function:get-media-url', 'function:process-scheduled-publications',
  'function:video-semantic-index', 'postcheck', 'baseline', 'final-plan'];
const clone = value => structuredClone(value);
const at = second => new Date(Date.UTC(2026, 11, 6, 12, 0, second)).toISOString();
const ref = runId => ({ runId, environmentId: '200' });
const row = (material = '1') => ({
  releaseId: `nelyon-b2-v2-${material.repeat(64)}`, materialSha256: material.repeat(64), status: 'OPEN',
  reviewerId: '7', approvalSha256: 'a'.repeat(64), approvalReference: ref('100'),
  revocationSha256: null, revocationReference: null, checkpoints: [],
});
const state = (revision, consents) => ({ schemaVersion: 2, revision, consents });
const genesis = () => state(0, []);
const approved = () => state(1, [row()]);
const checkpoint = (index = 0, status = 'PENDING') => ({
  stage: stages[index], fence: 2 + 3 * index, status, runId: String(300 + index), runAttempt: 1,
  enteredAt: at(index * 3), dispatchedAt: status === 'VERIFIED' ? at(index * 3 + 1) : null,
  verifiedAt: status === 'VERIFIED' ? at(index * 3 + 2) : null,
  intentId: (index + 1).toString(16).padStart(64, '0'), evidenceSha256: 'e'.repeat(64),
  expectedPostStateSha256: 'f'.repeat(64),
});
const pending = () => { const value = approved(); value.revision = 2; value.consents[0].checkpoints = [checkpoint()]; return value; };
const dispatched = () => { const value = pending(); value.revision = 3; value.consents[0].checkpoints[0].dispatchedAt = at(1); return value; };
const verified = () => state(4, [{ ...row(), checkpoints: [checkpoint(0, 'VERIFIED')] }]);
const revoke = previous => { const value = clone(previous); value.revision += 1;
  Object.assign(value.consents[0], { status: 'REVOKED', revocationSha256: 'b'.repeat(64), revocationReference: ref('101') }); return value; };
const advance = (previous, change = () => {}) => { const next = clone(previous); next.revision += 1; change(next.consents[0], next); return next; };
const check = (previous, next) => issuer.validateB2JournalTransition(previous, next);
const blocked = (previous, next) => assert.throws(() => check(previous, next), { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED' });

// The missing export must fail explicitly before any implementation is written.
test('journal history exposes a pure transition gate', () => {
  assert.equal(typeof issuer.validateB2JournalTransition, 'function');
});

test('approval registration preserves the exact existing state shape', () => {
  const before = genesis(), after = approved(), saved = clone([before, after]);
  assert.equal(check(before, after), true);
  assert.deepEqual([before, after], saved);
});

test('revision-only fence bumps preserve data, including after terminal revocation', () => {
  for (const before of [approved(), pending(), revoke(dispatched())]) assert.equal(check(before, advance(before)), true);
});

test('new revocation tombstones are allowed without fabricating prior approval', () => {
  const tombstone = { ...row(), status: 'REVOKED', approvalSha256: null, approvalReference: null,
    revocationSha256: 'b'.repeat(64), revocationReference: ref('101') };
  assert.equal(check(genesis(), state(1, [tombstone])), true);
  blocked(genesis(), state(1, [revoke(approved()).consents[0]]));
});

test('admission appends exactly the next stage with the new revision as fence', () => {
  assert.equal(check(approved(), pending()), true);
  const before = verified(), next = advance(before, (value, s) => value.checkpoints.push({ ...checkpoint(1), fence: s.revision }));
  assert.equal(check(before, next), true);
  const staleFence = clone(next); staleFence.consents[0].checkpoints[1].fence = 3; blocked(before, staleFence);
  const stamped = clone(next); stamped.consents[0].checkpoints[1].dispatchedAt = at(4); blocked(before, stamped);
  const jumped = clone(next); jumped.consents[0].checkpoints[1].stage = 'authority'; blocked(before, jumped);
});

test('dispatch preserves intent identity and may refresh its evidence', () => {
  assert.equal(check(pending(), dispatched()), true);
  const refreshed = dispatched(); refreshed.consents[0].checkpoints[0].evidenceSha256 = 'c'.repeat(64);
  assert.equal(check(pending(), refreshed), true);
  for (const [key, value] of [['intentId', 'd'.repeat(64)], ['runId', '999'], ['fence', 3],
    ['expectedPostStateSha256', 'd'.repeat(64)], ['enteredAt', at(1)]]) {
    const altered = dispatched(); altered.consents[0].checkpoints[0][key] = value; blocked(pending(), altered);
  }
});

test('reconciliation verifies an already dispatched effect without changing evidence', () => {
  assert.equal(check(dispatched(), verified()), true);
  const old = revoke(dispatched()), next = advance(old, value => Object.assign(value.checkpoints[0], { status: 'VERIFIED', verifiedAt: at(2) }));
  assert.equal(check(old, next), true);
  for (const key of ['evidenceSha256', 'expectedPostStateSha256', 'intentId']) {
    const altered = verified(); altered.consents[0].checkpoints[0][key] = 'd'.repeat(64); blocked(dispatched(), altered);
  }
  blocked(pending(), { ...verified(), revision: 3 });
});

test('only the last unstamped pending reservation can be retired', () => {
  const next = advance(pending(), value => { value.checkpoints = []; });
  assert.equal(check(pending(), next), true);
  const revoked = revoke(pending()); assert.equal(check(revoked, advance(revoked, value => { value.checkpoints = []; })), true);
  blocked(dispatched(), advance(dispatched(), value => { value.checkpoints = []; }));
  blocked(verified(), advance(verified(), value => { value.checkpoints = []; }));
  blocked(revoke(dispatched()), advance(revoke(dispatched()), value => { value.checkpoints = []; }));
});

test('revocation preserves checkpoints and becomes sticky', () => {
  for (const before of [approved(), pending(), dispatched(), verified()]) assert.equal(check(before, revoke(before)), true);
  const before = revoke(dispatched());
  blocked(before, advance(before, value => Object.assign(value, { status: 'OPEN', revocationSha256: null, revocationReference: null })));
  blocked(before, advance(before, value => { value.revocationSha256 = 'c'.repeat(64); }));
  blocked(before, advance(before, value => { value.revocationReference.runId = '102'; }));
  const unstamped = revoke(pending()); blocked(unstamped, advance(unstamped, value => { value.checkpoints[0].dispatchedAt = at(1); }));
  const combined = revoke(pending()); combined.consents[0].checkpoints[0].dispatchedAt = at(1); blocked(pending(), combined);
});

test('completion is permitted only by verifying the final dispatched checkpoint', () => {
  const checkpoints = stages.map((_, index) => checkpoint(index, 'VERIFIED'));
  const before = state(45, [{ ...row(), checkpoints: clone(checkpoints) }]);
  before.consents[0].checkpoints.at(-1).status = 'PENDING'; before.consents[0].checkpoints.at(-1).verifiedAt = null;
  const after = advance(before, value => { value.status = 'COMPLETED'; Object.assign(value.checkpoints.at(-1), { status: 'VERIFIED', verifiedAt: at(44) }); });
  assert.equal(check(before, after), true);
  assert.equal(check(after, advance(after)), true);
  blocked(after, advance(after, value => { value.checkpoints.at(-1).verifiedAt = at(45); }));
  blocked(after, revoke(after));
  blocked(after, state(47, []));
});

test('journal cannot erase or rewrite another consent while updating one release', () => {
  const before = revoke(approved());
  const next = state(3, [before.consents[0], row('2')]); assert.equal(check(before, next), true);
  const changed = clone(next); changed.consents[0].revocationSha256 = 'c'.repeat(64); blocked(before, changed);
  blocked(next, state(4, [next.consents[1]]));
  const reorder = advance(next); reorder.consents.reverse(); assert.equal(check(next, reorder), true);
  const two = clone(next); two.revision += 1; two.consents[0].reviewerId = '8'; two.consents[1].reviewerId = '8'; blocked(next, two);
});

test('approval identity and ownership cannot be changed by later revisions', () => {
  for (const [key, value] of [['reviewerId', '8'], ['approvalSha256', 'c'.repeat(64)], ['approvalReference', ref('102')]]) {
    blocked(approved(), advance(approved(), release => { release[key] = value; }));
  }
});

test('revision rollback, gaps and unsafe counters are rejected', () => {
  for (const revision of [0, 1, 3, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) blocked(approved(), { ...pending(), revision });
  blocked(state(Number.MAX_SAFE_INTEGER, [row()]), state(Number.MAX_SAFE_INTEGER, [row()]));
});

test('invalid checkpoint shapes, timestamps and global fences are rejected', () => {
  const cases = [
    value => { value.consents[0].checkpoints[0].runAttempt = 2; },
    value => { value.consents[0].checkpoints[0].intentId = 'bad'; },
    value => { value.consents[0].checkpoints[0].enteredAt = '2026-12-06T12:00:00Z'; },
    value => { value.consents[0].checkpoints[0].dispatchedAt = at(-1); },
    value => { value.consents[0].checkpoints[0].verifiedAt = at(2); },
    value => { value.consents[0].checkpoints[0].extra = true; },
    value => { value.consents[0].checkpoints[0].fence = 0; },
    value => { value.consents[0].checkpoints[0].fence = 9; },
  ];
  for (const mutate of cases) { const after = pending(); mutate(after); blocked(approved(), after); }
  const duplicate = verified(); duplicate.revision = 9; duplicate.consents.push({ ...row('2'), status: 'REVOKED',
    revocationSha256: 'b'.repeat(64), revocationReference: ref('101'), checkpoints: [checkpoint(0, 'VERIFIED')] });
  blocked(approved(), duplicate);
});

test('untrusted JavaScript objects are rejected without invoking getters or proxy traps', () => {
  let touched = 0;
  const accessor = approved(); Object.defineProperty(accessor.consents[0], 'status', { enumerable: true, get() { touched += 1; return 'OPEN'; } });
  blocked(genesis(), accessor); assert.equal(touched, 0);
  const proxy = new Proxy(approved(), { get() { touched += 1; throw new Error('private'); }, ownKeys() { touched += 1; throw new Error('private'); } });
  blocked(genesis(), proxy); assert.equal(touched, 0);
  const cycle = approved(); cycle.consents[0].checkpoints.push(cycle); blocked(genesis(), cycle);
  const symbols = approved(); symbols[Symbol('private')] = true; blocked(genesis(), symbols);
  const sparse = approved(); sparse.consents = Array(1); blocked(genesis(), sparse);
  const inherited = Object.assign(Object.create({ injected: true }), approved()); blocked(genesis(), inherited);
  const hidden = approved(); Object.defineProperty(hidden, 'private', { value: true }); blocked(genesis(), hidden);
});

test('protected journal stops before reading state if retention is missing or revoked', async () => {
  const environment = {
    NELYON_PRIVATE_AUTHORITY_R2_ACCOUNT_ID: 'a'.repeat(32),
    NELYON_PRIVATE_AUTHORITY_R2_BUCKET: 'nelyon-b2-release-authority-prod',
    NELYON_PRIVATE_AUTHORITY_R2_ACCESS_KEY_ID: 'fixture-key',
    NELYON_PRIVATE_AUTHORITY_R2_SECRET_ACCESS_KEY: 'fixture-secret',
    NELYON_RELEASE_JOURNAL_GENESIS_SHA256: 'a'.repeat(64),
    NELYON_RELEASE_JOURNAL_LOCK_READ_TOKEN: 'fixture-lock-read',
  };
  const calls = [];
  const fetchImpl = async request => {
    calls.push([request.method, new URL(request.url).pathname]);
    return Response.json({ success: true, errors: [], result: { rules: [] } });
  };
  for (const name of ['NELYON_RELEASE_JOURNAL_GENESIS_SHA256', 'NELYON_RELEASE_JOURNAL_LOCK_READ_TOKEN']) {
    const incomplete = { ...environment };
    delete incomplete[name];
    assert.throws(() => createProtectedB2JournalStore({ environment: incomplete, fetchImpl }));
  }
  assert.deepEqual(calls, []);
  const store = createProtectedB2JournalStore({ environment, fetchImpl });
  await assert.rejects(store.readHead(), /provider rejected/u);
  assert.deepEqual(calls, [['GET', `/client/v4/accounts/${'a'.repeat(32)}/r2/buckets/nelyon-b2-release-authority-prod/lock`]]);
});
