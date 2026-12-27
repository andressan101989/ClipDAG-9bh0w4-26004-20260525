import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import * as issuer from '../scripts/nelyon-private-authority-issuer.mjs';
import { B2_AI_HANDOFF_V42_ADOPTION, B2_AI_HANDOFF_V42_ADOPTION_SHA256 } from '../scripts/nelyon-b2-function-deployment-proof.mjs';
import { createProtectedB2JournalStore, executeB2PersistentPlanCheckpoint, executeB2PersistentGateCheckpoint,
  executeB2PersistentAuthorityCheckpoint, executeB2PersistentMigrationsCheckpoint,
  executeB2PersistentFunctionCheckpoint, executeB2PersistentWebCheckpoint, executeB2PersistentTerminalCheckpoint,
  verifyCreatorStudioNpmBytes, verifyCreatorStudioWebBuild,
  readCreatorStudioPostcheckInputs } from '../scripts/nelyon-private-authority-cli.mjs';
import { canonicalJson, sha256Hex, CREATOR_STUDIO_PROFILE, CREATOR_STUDIO_MIGRATION_NAMES,
  CREATOR_STUDIO_FUNCTION_SCOPE } from '../scripts/nelyon-production-release.mjs';
import { createB2ReleaseEvidenceRenewal } from '../scripts/nelyon-production-snapshot-adapter.mjs';
import { createLockedB2JournalTransport } from './fixtures/nelyonB2LockedJournalTransport.mjs';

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
  ...(status === 'VERIFIED' && (stages[index].startsWith('function:')
    || ['postcheck', 'baseline', 'final-plan'].includes(stages[index]))
    ? { providerReceiptSha256: '9'.repeat(64) } : {}),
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

test('corrected material requires revocation and retirement of prior unstamped authority', () => {
  const before = state(8, [{ ...row(), checkpoints: [
    checkpoint(0, 'VERIFIED'), checkpoint(1, 'VERIFIED'), checkpoint(2),
  ] }]);
  blocked(before, state(9, [...before.consents, row('2')]));

  const revoked = revoke(before);
  const saved = clone(revoked);
  assert.equal(check(before, revoked), true);
  blocked(revoked, state(10, [...revoked.consents, row('2')]));

  const combined = clone(revoked);
  combined.consents[0].checkpoints.pop();
  blocked(before, combined);
  const retired = advance(revoked, release => { release.checkpoints.pop(); });
  assert.equal(check(revoked, retired), true);
  assert.deepEqual(revoked, saved, 'the revoked history retains the original reservation');
  assert.deepEqual(retired.consents[0].checkpoints, before.consents[0].checkpoints.slice(0, -1));
  assert.equal(check(retired, state(11, [...retired.consents, row('2')])), true);
});

test('a verified migration permits one append-only authenticated runtime successor reference before Edge', () => {
  const verifiedMigration = state(13, [{ ...row(), checkpoints: stages.slice(0, 4).map((_, index) => checkpoint(index, 'VERIFIED')) }]);
  const migration = verifiedMigration.consents[0].checkpoints.at(-1);
  const first = { materialSha256: '2'.repeat(64), reviewedSourceSha: '2'.repeat(40),
    reviewedSourceTreeSha: '3'.repeat(40), runtimeClosureSha256: '4'.repeat(64),
    approvalSha256: '5'.repeat(64), approvalReference: { ...ref('110'), evidence: 'eA==' },
    migrationIntentId: migration.intentId, migrationFence: migration.fence,
    migrationExpectedPostStateSha256: migration.expectedPostStateSha256 };
  const withCorrection = clone(verifiedMigration);
  withCorrection.consents[0].runtimeCorrection = first;
  const next = { ...first, materialSha256: '3'.repeat(64), reviewedSourceSha: '6'.repeat(40),
    reviewedSourceTreeSha: '7'.repeat(40), runtimeClosureSha256: '8'.repeat(64),
    approvalSha256: '9'.repeat(64), approvalReference: { ...ref('111'), evidence: 'eQ==' },
    predecessorMaterialSha256: first.materialSha256, predecessorReviewedSourceSha: first.reviewedSourceSha,
    migrationVerifiedAt: migration.verifiedAt };
  const add = previous => advance(previous, value => { value.runtimeSuccessor = clone(next); });
  const both = add(withCorrection);
  assert.equal(check(withCorrection, both), true);
  assert.equal(check(both, revoke(both)), true);
  assert.equal(check(both, advance(both)), true);
  blocked(verifiedMigration, add(verifiedMigration));
  blocked(verifiedMigration, both);
  const pendingMigration = clone(withCorrection);
  Object.assign(pendingMigration.consents[0].checkpoints.at(-1), { status: 'PENDING', verifiedAt: null });
  blocked(pendingMigration, add(pendingMigration));
  const edgeReserved = advance(withCorrection, (value, s) => value.checkpoints.push({ ...checkpoint(4), fence: s.revision }));
  assert.equal(check(withCorrection, edgeReserved), true);
  blocked(edgeReserved, add(edgeReserved));
  const revoked = revoke(withCorrection);
  blocked(revoked, add(revoked));
  for (const [key, value] of [
    ['predecessorMaterialSha256', 'f'.repeat(64)], ['predecessorReviewedSourceSha', 'f'.repeat(40)],
    ['migrationFence', migration.fence + 1], ['migrationIntentId', 'f'.repeat(64)],
    ['migrationVerifiedAt', at(19)], ['migrationExpectedPostStateSha256', 'd'.repeat(64)],
    ['materialSha256', first.materialSha256], ['reviewedSourceSha', first.reviewedSourceSha],
    ['reviewedSourceTreeSha', first.reviewedSourceTreeSha], ['runtimeClosureSha256', first.runtimeClosureSha256],
    ['approvalReference', first.approvalReference],
  ]) blocked(withCorrection, advance(withCorrection, release => {
    release.runtimeSuccessor = { ...next, [key]: value };
  }));
  blocked(withCorrection, advance(withCorrection, release => {
    release.runtimeCorrection.runtimeClosureSha256 = 'f'.repeat(64);
    release.runtimeSuccessor = next;
  }));
  blocked(both, advance(both, value => { delete value.runtimeSuccessor; }));
  blocked(both, advance(both, value => { value.runtimeSuccessor.reviewedSourceSha = 'f'.repeat(40); }));
  blocked(both, advance(both, value => { delete value.runtimeCorrection; }));
  const bothRevoked = revoke(both);
  blocked(bothRevoked, state(bothRevoked.revision + 1, [...bothRevoked.consents, row('3')]));

  const ready = advance(both, (value, s) => value.checkpoints.push({ ...checkpoint(4), fence: s.revision }));
  assert.equal(check(both, ready), true);
  const dispatchedEdge = advance(ready, value => { value.checkpoints.at(-1).dispatchedAt = at(13); });
  assert.equal(check(ready, dispatchedEdge), true);
  const edge = dispatchedEdge.consents[0].checkpoints.at(-1);
  const readback = { ...next, materialSha256: '4'.repeat(64), reviewedSourceSha: 'a'.repeat(40),
    reviewedSourceTreeSha: 'b'.repeat(40), runtimeClosureSha256: 'c'.repeat(64),
    approvalSha256: 'd'.repeat(64), approvalReference: { ...ref('112'), evidence: 'eg==' },
    predecessorMaterialSha256: next.materialSha256, predecessorReviewedSourceSha: next.reviewedSourceSha,
    functionStage: edge.stage, functionIntentId: edge.intentId, functionFence: edge.fence,
    functionExpectedPostStateSha256: edge.expectedPostStateSha256, functionDispatchedAt: edge.dispatchedAt };
  const addReadback = previous => advance(previous, value => { value.runtimeReadbackSuccessor = clone(readback); });
  const all = addReadback(dispatchedEdge);
  assert.equal(check(dispatchedEdge, all), true);
  assert.equal(check(all, revoke(all)), true);
  assert.equal(check(all, advance(all)), true);
  blocked(both, addReadback(both));
  blocked(ready, addReadback(ready));
  blocked(revoke(dispatchedEdge), addReadback(revoke(dispatchedEdge)));
  const withoutSecond = clone(dispatchedEdge); delete withoutSecond.consents[0].runtimeSuccessor;
  blocked(withoutSecond, addReadback(withoutSecond));
  const verifyEdge = previous => advance(previous, value => Object.assign(value.checkpoints.at(-1),
    { status: 'VERIFIED', verifiedAt: at(14), providerReceiptSha256: '9'.repeat(64) }));
  const verifiedEdge = verifyEdge(all);
  assert.equal(check(all, verifiedEdge), true);
  blocked(all, advance(all, (value, s) => value.checkpoints.push({ ...checkpoint(5), fence: s.revision })));
  const nextEdge = advance(verifiedEdge, (value, s) => value.checkpoints.push({ ...checkpoint(5), fence: s.revision }));
  assert.equal(check(verifiedEdge, nextEdge), true);
  const verifiedWithoutReadback = verifyEdge(dispatchedEdge);
  blocked(verifiedWithoutReadback, addReadback(verifiedWithoutReadback));
  const laterEdge = advance(verifiedWithoutReadback, (value, s) => value.checkpoints.push({ ...checkpoint(5), fence: s.revision }));
  const laterDispatched = advance(laterEdge, value => { value.checkpoints.at(-1).dispatchedAt = at(16); });
  blocked(laterDispatched, addReadback(laterDispatched));
  for (const [key, value] of [
    ['predecessorMaterialSha256', first.materialSha256], ['predecessorReviewedSourceSha', first.reviewedSourceSha],
    ['migrationFence', migration.fence + 1], ['migrationIntentId', 'f'.repeat(64)],
    ['migrationVerifiedAt', at(19)], ['migrationExpectedPostStateSha256', 'd'.repeat(64)],
    ['functionStage', 'function:cleanup-stale-media-uploads'], ['functionDispatchedAt', at(12)],
    ['functionIntentId', 'f'.repeat(64)], ['functionFence', edge.fence + 1], ['functionExpectedPostStateSha256', 'd'.repeat(64)],
    ['materialSha256', first.materialSha256], ['materialSha256', next.materialSha256],
    ['reviewedSourceSha', first.reviewedSourceSha], ['reviewedSourceTreeSha', next.reviewedSourceTreeSha],
    ['runtimeClosureSha256', first.runtimeClosureSha256], ['approvalReference', next.approvalReference],
  ]) blocked(dispatchedEdge, advance(dispatchedEdge, release => {
    release.runtimeReadbackSuccessor = { ...readback, [key]: value };
  }));
  blocked(dispatchedEdge, advance(dispatchedEdge, release => {
    release.runtimeSuccessor.runtimeClosureSha256 = 'f'.repeat(64);
    release.runtimeReadbackSuccessor = readback;
  }));
  for (const key of ['runtimeCorrection', 'runtimeSuccessor', 'runtimeReadbackSuccessor']) {
    blocked(all, advance(all, value => { delete value[key]; }));
  }
  blocked(all, advance(all, value => { value.runtimeReadbackSuccessor.reviewedSourceSha = 'f'.repeat(40); }));
  const allRevoked = revoke(all);
  blocked(allRevoked, state(allRevoked.revision + 1, [...allRevoked.consents, row('4')]));

  const adoption = advance(dispatchedEdge, release => {
    release.runtimeReadbackSuccessor = { ...readback, functionAdoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256 };
  });
  assert.equal(check(dispatchedEdge, adoption), true);
  assert.equal(check(adoption, verifyEdge(adoption)), true);
  assert.equal(check(adoption, revoke(adoption)), true);
  for (const invalid of ['0'.repeat(64), null, undefined]) {
    blocked(dispatchedEdge, advance(dispatchedEdge, release => {
      release.runtimeReadbackSuccessor = { ...readback, functionAdoptionSha256: invalid };
    }));
  }
  let coerced = false;
  blocked(dispatchedEdge, advance(dispatchedEdge, release => {
    release.runtimeReadbackSuccessor = { ...readback, functionAdoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256,
      functionDispatchedAt: { [Symbol.toPrimitive]() { coerced = true; return edge.dispatchedAt; } } };
  }));
  assert.equal(coerced, false);
  blocked(adoption, advance(adoption, release => { delete release.runtimeReadbackSuccessor.functionAdoptionSha256; }));
  blocked(all, advance(all, release => {
    release.runtimeReadbackSuccessor.functionAdoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256;
  }));
  const lateDispatch = clone(dispatchedEdge);
  lateDispatch.consents[0].checkpoints.at(-1).dispatchedAt = B2_AI_HANDOFF_V42_ADOPTION.updatedAt;
  blocked(lateDispatch, advance(lateDispatch, release => {
    release.runtimeReadbackSuccessor = { ...readback, functionDispatchedAt: B2_AI_HANDOFF_V42_ADOPTION.updatedAt,
      functionAdoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256 };
  }));

  const repair = { ...adoption.consents[0].runtimeReadbackSuccessor, materialSha256: '5'.repeat(64),
    reviewedSourceSha: 'd'.repeat(40), reviewedSourceTreeSha: 'e'.repeat(40), runtimeClosureSha256: 'f'.repeat(64),
    approvalSha256: 'b'.repeat(64), approvalReference: { ...ref('113'), evidence: 'dw==' },
    predecessorMaterialSha256: readback.materialSha256, predecessorReviewedSourceSha: readback.reviewedSourceSha };
  const addRepair = previous => advance(previous, release => { release.runtimeReadbackRepair = clone(repair); });
  const repaired = addRepair(adoption);
  assert.equal(check(adoption, repaired), true);
  assert.equal(check(repaired, verifyEdge(repaired)), true);
  assert.equal(check(repaired, revoke(repaired)), true);
  assert.equal(check(repaired, advance(repaired)), true);
  blocked(all, addRepair(all));
  blocked(dispatchedEdge, addRepair(dispatchedEdge));
  blocked(verifyEdge(adoption), addRepair(verifyEdge(adoption)));
  blocked(revoke(adoption), addRepair(revoke(adoption)));
  for (const [key, value] of [
    ['materialSha256', first.materialSha256], ['materialSha256', next.materialSha256],
    ['materialSha256', readback.materialSha256], ['reviewedSourceSha', readback.reviewedSourceSha],
    ['predecessorMaterialSha256', next.materialSha256], ['runtimeClosureSha256', first.runtimeClosureSha256],
    ['predecessorReviewedSourceSha', next.reviewedSourceSha], ['approvalReference', readback.approvalReference],
    ['functionAdoptionSha256', '0'.repeat(64)], ['functionFence', edge.fence + 1],
    ['functionIntentId', 'f'.repeat(64)], ['functionExpectedPostStateSha256', 'd'.repeat(64)],
    ['functionDispatchedAt', at(12)], ['functionStage', 'function:cleanup-stale-media-uploads'],
  ]) blocked(adoption, advance(adoption, release => {
    release.runtimeReadbackRepair = { ...repair, [key]: value };
  }));
  blocked(adoption, advance(adoption, release => {
    release.runtimeReadbackRepair = { ...repair }; delete release.runtimeReadbackRepair.functionAdoptionSha256;
  }));
  for (const key of ['runtimeCorrection', 'runtimeSuccessor', 'runtimeReadbackSuccessor', 'runtimeReadbackRepair']) {
    blocked(repaired, advance(repaired, value => { delete value[key]; }));
  }
  blocked(repaired, advance(repaired, value => { value.runtimeReadbackRepair.reviewedSourceSha = 'f'.repeat(40); }));
  const repairedRevoked = revoke(repaired);
  blocked(repairedRevoked, state(repairedRevoked.revision + 1, [...repairedRevoked.consents, row('5')]));

  const archiveRepair = { ...repair, materialSha256: '6'.repeat(64), reviewedSourceSha: 'f'.repeat(40),
    reviewedSourceTreeSha: 'a'.repeat(40), runtimeClosureSha256: '2'.repeat(64), approvalSha256: '3'.repeat(64),
    approvalReference: { ...ref('114'), evidence: 'dg==' }, predecessorMaterialSha256: repair.materialSha256,
    predecessorReviewedSourceSha: repair.reviewedSourceSha };
  const addArchiveRepair = previous => advance(previous, release => { release.runtimeArchiveTransportRepair = clone(archiveRepair); });
  const archiveRepaired = addArchiveRepair(repaired);
  assert.equal(check(repaired, archiveRepaired), true);
  assert.equal(check(archiveRepaired, verifyEdge(archiveRepaired)), true);
  assert.equal(check(archiveRepaired, revoke(archiveRepaired)), true);
  blocked(adoption, addArchiveRepair(adoption));
  blocked(verifyEdge(repaired), addArchiveRepair(verifyEdge(repaired)));
  blocked(repairedRevoked, addArchiveRepair(repairedRevoked));
  for (const [key, value] of [
    ['materialSha256', repair.materialSha256], ['reviewedSourceSha', readback.reviewedSourceSha],
    ['predecessorMaterialSha256', readback.materialSha256], ['predecessorReviewedSourceSha', next.reviewedSourceSha],
    ['approvalReference', repair.approvalReference], ['functionAdoptionSha256', '0'.repeat(64)],
    ['functionFence', edge.fence + 1], ['functionIntentId', 'f'.repeat(64)],
    ['functionExpectedPostStateSha256', 'd'.repeat(64)], ['functionDispatchedAt', at(12)],
    ['functionStage', 'function:cleanup-stale-media-uploads'],
  ]) blocked(repaired, advance(repaired, release => {
    release.runtimeArchiveTransportRepair = { ...archiveRepair, [key]: value };
  }));
  blocked(repaired, advance(repaired, release => {
    release.runtimeArchiveTransportRepair = { ...archiveRepair }; delete release.runtimeArchiveTransportRepair.functionAdoptionSha256;
  }));
  for (const key of ['runtimeCorrection', 'runtimeSuccessor', 'runtimeReadbackSuccessor', 'runtimeReadbackRepair', 'runtimeArchiveTransportRepair']) {
    blocked(archiveRepaired, advance(archiveRepaired, value => { delete value[key]; }));
  }
  const archiveRevoked = revoke(archiveRepaired);
  blocked(archiveRevoked, state(archiveRevoked.revision + 1, [...archiveRevoked.consents, row('6')]));

  const encoding = { ...archiveRepair, materialSha256: '7'.repeat(64), reviewedSourceSha: 'c'.repeat(40),
    reviewedSourceTreeSha: '8'.repeat(40), runtimeClosureSha256: '1'.repeat(64), approvalSha256: '4'.repeat(64),
    approvalReference: { ...ref('115'), evidence: 'dg==' }, predecessorMaterialSha256: archiveRepair.materialSha256,
    predecessorReviewedSourceSha: archiveRepair.reviewedSourceSha };
  const addEncoding = previous => advance(previous, release => { release.runtimeArchiveEncodingRepair = clone(encoding); });
  const encodingRepaired = addEncoding(archiveRepaired);
  assert.equal(check(archiveRepaired, encodingRepaired), true);
  assert.equal(check(encodingRepaired, verifyEdge(encodingRepaired)), true);
  assert.equal(check(encodingRepaired, revoke(encodingRepaired)), true);
  blocked(repaired, addEncoding(repaired));
  blocked(verifyEdge(archiveRepaired), addEncoding(verifyEdge(archiveRepaired)));
  blocked(archiveRevoked, addEncoding(archiveRevoked));
  for (const [key, value] of [
    ['materialSha256', archiveRepair.materialSha256], ['reviewedSourceSha', repair.reviewedSourceSha],
    ['predecessorMaterialSha256', repair.materialSha256], ['predecessorReviewedSourceSha', readback.reviewedSourceSha],
    ['approvalReference', archiveRepair.approvalReference], ['functionAdoptionSha256', '0'.repeat(64)],
    ['functionFence', edge.fence + 1], ['functionIntentId', 'f'.repeat(64)],
    ['functionExpectedPostStateSha256', 'd'.repeat(64)], ['functionDispatchedAt', at(12)],
    ['functionStage', 'function:cleanup-stale-media-uploads'],
  ]) blocked(archiveRepaired, advance(archiveRepaired, release => {
    release.runtimeArchiveEncodingRepair = { ...encoding, [key]: value };
  }));
  blocked(archiveRepaired, advance(archiveRepaired, release => {
    release.runtimeArchiveEncodingRepair = { ...encoding }; delete release.runtimeArchiveEncodingRepair.functionAdoptionSha256;
  }));
  for (const key of ['runtimeCorrection', 'runtimeSuccessor', 'runtimeReadbackSuccessor', 'runtimeReadbackRepair',
    'runtimeArchiveTransportRepair', 'runtimeArchiveEncodingRepair']) {
    blocked(encodingRepaired, advance(encodingRepaired, value => { delete value[key]; }));
  }
  const encodingRevoked = revoke(encodingRepaired);
  blocked(encodingRevoked, state(encodingRevoked.revision + 1, [...encodingRevoked.consents, row('7')]));

  const providerProof = { ...encoding, materialSha256: '8'.repeat(64), reviewedSourceSha: '1'.repeat(40),
    reviewedSourceTreeSha: 'f'.repeat(40), runtimeClosureSha256: '3'.repeat(64), approvalSha256: '6'.repeat(64),
    approvalReference: { ...ref('116'), evidence: 'cg==' }, predecessorMaterialSha256: encoding.materialSha256,
    predecessorReviewedSourceSha: encoding.reviewedSourceSha };
  const addProviderProof = previous => advance(previous, release => { release.runtimeProviderArchiveProof = clone(providerProof); });
  const providerRecorded = addProviderProof(encodingRepaired);
  assert.equal(check(encodingRepaired, providerRecorded), true);
  assert.equal(check(providerRecorded, verifyEdge(providerRecorded)), true);
  assert.equal(check(providerRecorded, revoke(providerRecorded)), true);
  blocked(archiveRepaired, addProviderProof(archiveRepaired));
  blocked(verifyEdge(encodingRepaired), addProviderProof(verifyEdge(encodingRepaired)));
  blocked(encodingRevoked, addProviderProof(encodingRevoked));
  for (const [key, value] of [
    ['materialSha256', encoding.materialSha256], ['reviewedSourceSha', repair.reviewedSourceSha],
    ['predecessorMaterialSha256', repair.materialSha256], ['predecessorReviewedSourceSha', readback.reviewedSourceSha],
    ['approvalReference', encoding.approvalReference], ['functionAdoptionSha256', '0'.repeat(64)],
    ['functionFence', edge.fence + 1], ['functionIntentId', 'f'.repeat(64)],
    ['functionExpectedPostStateSha256', 'd'.repeat(64)], ['functionDispatchedAt', at(12)],
    ['functionStage', 'function:cleanup-stale-media-uploads'],
  ]) blocked(encodingRepaired, advance(encodingRepaired, release => {
    release.runtimeProviderArchiveProof = { ...providerProof, [key]: value };
  }));
  blocked(encodingRepaired, advance(encodingRepaired, release => {
    release.runtimeProviderArchiveProof = { ...providerProof }; delete release.runtimeProviderArchiveProof.functionAdoptionSha256;
  }));
  for (const key of ['runtimeCorrection', 'runtimeSuccessor', 'runtimeReadbackSuccessor', 'runtimeReadbackRepair',
    'runtimeArchiveTransportRepair', 'runtimeArchiveEncodingRepair', 'runtimeProviderArchiveProof']) {
    blocked(providerRecorded, advance(providerRecorded, value => { delete value[key]; }));
  }
  const providerRevoked = revoke(providerRecorded);
  blocked(providerRevoked, state(providerRevoked.revision + 1, [...providerRevoked.consents, row('8')]));

  let completedFunctions = verifyEdge(providerRecorded);
  for (let index = 5; index < stages.indexOf('postcheck'); index++) {
    const reserved = advance(completedFunctions, (value, s) => value.checkpoints.push({ ...checkpoint(index), fence: s.revision }));
    assert.equal(check(completedFunctions, reserved), true);
    const stamped = advance(reserved, value => { value.checkpoints.at(-1).dispatchedAt = at(index * 3 + 1); });
    assert.equal(check(reserved, stamped), true);
    completedFunctions = advance(stamped, value => Object.assign(value.checkpoints.at(-1), {
      status: 'VERIFIED', verifiedAt: at(index * 3 + 2), providerReceiptSha256: '9'.repeat(64),
    }));
    assert.equal(check(stamped, completedFunctions), true);
  }
  const index = stages.indexOf('postcheck');
  const reservedPostcheck = advance(completedFunctions, (value, s) => value.checkpoints.push({ ...checkpoint(index), fence: s.revision }));
  const dispatchedPostcheck = advance(reservedPostcheck, value => { value.checkpoints.at(-1).dispatchedAt = at(index * 3 + 1); });
  assert.equal(check(completedFunctions, reservedPostcheck), true);
  assert.equal(check(reservedPostcheck, dispatchedPostcheck), true);
  const postcheck = dispatchedPostcheck.consents[0].checkpoints.at(-1);
  const postcheckRepair = { ...providerProof, materialSha256: '9'.repeat(64), reviewedSourceSha: '0'.repeat(40),
    reviewedSourceTreeSha: '0'.repeat(40), runtimeClosureSha256: '0'.repeat(64), approvalSha256: '0'.repeat(64),
    approvalReference: { ...ref('117'), evidence: 'cQ==' }, predecessorMaterialSha256: providerProof.materialSha256,
    predecessorReviewedSourceSha: providerProof.reviewedSourceSha, postcheckStage: postcheck.stage,
    postcheckIntentId: postcheck.intentId, postcheckFence: postcheck.fence,
    postcheckExpectedPostStateSha256: postcheck.expectedPostStateSha256, postcheckDispatchedAt: postcheck.dispatchedAt };
  const recordPostcheckRepair = previous => advance(previous, release => { release.runtimePostcheckRpcRepair = clone(postcheckRepair); });
  const repairedPostcheck = recordPostcheckRepair(dispatchedPostcheck);
  assert.equal(check(dispatchedPostcheck, repairedPostcheck), true);
  assert.deepEqual(repairedPostcheck.consents[0].checkpoints, dispatchedPostcheck.consents[0].checkpoints);
  blocked(providerRecorded, recordPostcheckRepair(providerRecorded));
  blocked(completedFunctions, recordPostcheckRepair(completedFunctions));
  blocked(reservedPostcheck, recordPostcheckRepair(reservedPostcheck));
  const revokedPostcheck = revoke(dispatchedPostcheck);
  blocked(revokedPostcheck, recordPostcheckRepair(revokedPostcheck));
  const verifiedPostcheck = previous => advance(previous, value => Object.assign(value.checkpoints.at(-1), {
    status: 'VERIFIED', verifiedAt: at(index * 3 + 2), providerReceiptSha256: '9'.repeat(64),
  }));
  blocked(verifiedPostcheck(dispatchedPostcheck), recordPostcheckRepair(verifiedPostcheck(dispatchedPostcheck)));
  assert.equal(check(repairedPostcheck, verifiedPostcheck(repairedPostcheck)), true);
  assert.equal(check(repairedPostcheck, revoke(repairedPostcheck)), true);
  for (const [key, value] of [
    ['postcheckStage', 'baseline'], ['postcheckFence', postcheck.fence + 1],
    ['postcheckIntentId', 'f'.repeat(64)], ['postcheckExpectedPostStateSha256', 'd'.repeat(64)],
    ['postcheckDispatchedAt', at(index * 3)], ['predecessorMaterialSha256', encoding.materialSha256],
    ['functionAdoptionSha256', '0'.repeat(64)], ['approvalReference', providerProof.approvalReference],
  ]) blocked(dispatchedPostcheck, advance(dispatchedPostcheck, release => {
    release.runtimePostcheckRpcRepair = { ...postcheckRepair, [key]: value };
  }));
  for (const key of ['runtimeCorrection', 'runtimeSuccessor', 'runtimeReadbackSuccessor', 'runtimeReadbackRepair',
    'runtimeArchiveTransportRepair', 'runtimeArchiveEncodingRepair', 'runtimeProviderArchiveProof', 'runtimePostcheckRpcRepair']) {
    blocked(repairedPostcheck, advance(repairedPostcheck, value => { delete value[key]; }));
  }
  const baselineReady = verifiedPostcheck(repairedPostcheck);
  const verified = baselineReady.consents[0].checkpoints.at(-1);
  const baselineProviderRepair = { ...postcheckRepair, materialSha256: 'ab'.repeat(32),
    reviewedSourceSha: '12'.repeat(20), reviewedSourceTreeSha: '34'.repeat(20),
    runtimeClosureSha256: '56'.repeat(32), approvalSha256: '78'.repeat(32),
    approvalReference: { ...ref('118'), evidence: 'cw==' }, predecessorMaterialSha256: postcheckRepair.materialSha256,
    predecessorReviewedSourceSha: postcheckRepair.reviewedSourceSha,
    postcheckVerifiedAt: verified.verifiedAt, postcheckProviderReceiptSha256: verified.providerReceiptSha256 };
  const recordBaselineProviderRepair = previous => advance(previous, release => {
    release.runtimeBaselineProviderRepair = clone(baselineProviderRepair);
  });
  const baselineRepaired = recordBaselineProviderRepair(baselineReady);
  assert.equal(check(baselineReady, baselineRepaired), true);
  assert.deepEqual(baselineRepaired.consents[0].checkpoints, baselineReady.consents[0].checkpoints);
  blocked(repairedPostcheck, recordBaselineProviderRepair(repairedPostcheck));
  const baselineReserved = advance(baselineReady, (value, s) => value.checkpoints.push({
    ...checkpoint(stages.indexOf('baseline')), fence: s.revision,
  }));
  blocked(baselineReserved, recordBaselineProviderRepair(baselineReserved));
  const baselineRevoked = revoke(baselineReady);
  blocked(baselineRevoked, recordBaselineProviderRepair(baselineRevoked));
  for (const [key, value] of [
    ['postcheckStage', 'baseline'], ['postcheckFence', postcheck.fence + 1],
    ['postcheckIntentId', 'f'.repeat(64)], ['postcheckExpectedPostStateSha256', 'd'.repeat(64)],
    ['postcheckVerifiedAt', at(index * 3 + 1)], ['postcheckProviderReceiptSha256', 'd'.repeat(64)],
    ['predecessorMaterialSha256', providerProof.materialSha256],
    ['reviewedSourceSha', postcheckRepair.reviewedSourceSha],
    ['functionAdoptionSha256', '0'.repeat(64)], ['approvalReference', postcheckRepair.approvalReference],
  ]) blocked(baselineReady, advance(baselineReady, release => {
    release.runtimeBaselineProviderRepair = { ...baselineProviderRepair, [key]: value };
  }));
  blocked(baselineRepaired, advance(baselineRepaired, value => { delete value.runtimeBaselineProviderRepair; }));
  const nextBaseline = advance(baselineRepaired, (value, s) => value.checkpoints.push({
    ...checkpoint(stages.indexOf('baseline')), fence: s.revision,
  }));
  assert.equal(check(baselineRepaired, nextBaseline), true);
  assert.equal(check(baselineRepaired, revoke(baselineRepaired)), true);
  const closedBaseline = revoke(baselineRepaired);
  const reusedBaselineMaterial = { ...row(), materialSha256: baselineProviderRepair.materialSha256,
    releaseId: 'nelyon-b2-v2-' + baselineProviderRepair.materialSha256 };
  blocked(closedBaseline, state(closedBaseline.revision + 1, [...closedBaseline.consents, reusedBaselineMaterial]));

  const postcheckRepairRevoked = revoke(repairedPostcheck);
  blocked(postcheckRepairRevoked, state(postcheckRepairRevoked.revision + 1, [...postcheckRepairRevoked.consents, row('9')]));
});

test('completion is permitted only by verifying the final dispatched checkpoint', () => {
  const checkpoints = stages.map((_, index) => checkpoint(index, 'VERIFIED'));
  const before = state(45, [{ ...row(), checkpoints: clone(checkpoints) }]);
  before.consents[0].checkpoints.at(-1).status = 'PENDING'; before.consents[0].checkpoints.at(-1).verifiedAt = null;
  delete before.consents[0].checkpoints.at(-1).providerReceiptSha256;
  const after = advance(before, value => {
    value.status = 'COMPLETED';
    Object.assign(value.checkpoints.at(-1), { status: 'VERIFIED', verifiedAt: at(44), providerReceiptSha256: '9'.repeat(64) });
  });
  assert.equal(check(before, after), true);
  const receiptMissing = clone(after);
  delete receiptMissing.consents[0].checkpoints.at(-1).providerReceiptSha256;
  blocked(before, receiptMissing);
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

const TEST_REPOSITORY = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
const TEST_WORKFLOW = '.github/workflows/nelyon-production-release.yml';
const TEST_SHA = '1'.repeat(40);
const TEST_TREE = '2'.repeat(40);
const TEST_OWNER_ID = 1_234_567;

function jsonResponse(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  return new Response(bytes, { status: 200, headers: { 'content-type': 'application/json',
    'content-length': String(bytes.length) } });
}

function materialIdentityInput() {
  return { repository: TEST_REPOSITORY, workflowPath: TEST_WORKFLOW, environment: 'production',
    projectRef: 'aewwdlvbwpczqyvkwvvj', reviewedSourceSha: TEST_SHA, reviewedSourceTreeSha: TEST_TREE,
    integrationBaseSha: issuer.B2_AUTHORITY_INTEGRATION_BASE_SHA, baselineSha: '3'.repeat(40),
    publicContractSha256: '4'.repeat(64), manifestSha256: '5'.repeat(64), policySha256: '6'.repeat(64),
    runtimeClosureSha256: '7'.repeat(64) };
}

async function trustedOwnerApproval(materialInput = materialIdentityInput(), runId = '9020', recordedAt = '2026-12-06T11:32:00Z') {
  const { releaseId } = issuer.computeB2ReleaseMaterialScope(materialInput);
  const environment = { name: 'nelyon-release-owner-consent', id: 713 };
  const endpoints = new Map([
    ['', { full_name: TEST_REPOSITORY, owner: { login: 'andressan101989', id: TEST_OWNER_ID } }],
    [`/actions/runs/${runId}`, { id: Number(runId), run_attempt: 1, head_sha: materialInput.reviewedSourceSha, head_branch: 'main',
      path: TEST_WORKFLOW, event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
      display_title: `Nelyon B2 consent | approve | ${releaseId}`, actor: { id: 913 },
      triggering_actor: { id: 913 }, repository: { full_name: TEST_REPOSITORY },
      updated_at: recordedAt }],
    [`/actions/runs/${runId}/approvals`, [{ state: 'approved',
      comment: `NELYON_RELEASE_V2_APPROVE ${releaseId}`,
      user: { login: 'andressan101989', id: TEST_OWNER_ID }, environments: [environment] }]],
    [`/actions/runs/${runId}/attempts/1/jobs`, { total_count: 1, jobs: [{ id: 9030,
      run_id: Number(runId), run_attempt: 1, head_sha: materialInput.reviewedSourceSha, status: 'completed', conclusion: 'success',
      name: 'Record persistent B2 owner consent' }] }],
    [`/git/commits/${materialInput.reviewedSourceSha}`, { sha: materialInput.reviewedSourceSha, tree: { sha: materialInput.reviewedSourceTreeSha } }],
    [`/environments/${environment.name}`, { ...environment, can_admins_bypass: false,
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      protection_rules: [{ type: 'required_reviewers', prevent_self_review: true,
        reviewers: [{ type: 'User', reviewer: { login: 'andressan101989', id: TEST_OWNER_ID } }] }] }],
    [`/environments/${environment.name}/deployment-branch-policies`,
      { total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] }],
  ]);
  const observer = issuer.createB2AuthorityIssuanceGithubObserver({ githubToken: 'fixture-token',
    repository: TEST_REPOSITORY, workflowPath: TEST_WORKFLOW, apiOrigin: 'https://api.github.com',
    fetchImpl: async (url, init) => {
      assert.equal(init.method, 'GET');
      const key = new URL(url).pathname.slice(`/repos/${TEST_REPOSITORY}`.length);
      return endpoints.has(key) ? jsonResponse(endpoints.get(key)) : new Response(null, { status: 404 });
    } });
  return Object.freeze({ materialInput,
    approval: await observer.authenticatePersistentOwnerDecision({ materialInput, runId, dispatcherId: '913',
      environmentId: String(environment.id), decision: 'approve' }) });
}

function evidenceRenewal(releaseId) {
  return createB2ReleaseEvidenceRenewal({ releaseId, approvedSha: TEST_SHA, approvedTreeSha: TEST_TREE,
    repository: TEST_REPOSITORY, token: 'fixture-token',
    backupPolicy: { required_status: 'COMPLETED', require_physical: true, max_age_seconds: 86_400 },
    fetchImpl: async (url, init) => {
      const secretDigest = 'c'.repeat(64);
      if (url.pathname.endsWith('/database/backups')) return jsonResponse({ backups: [{ id: 'fixture',
        inserted_at: new Date(Date.now() - 60_000).toISOString(), status: 'COMPLETED',
        is_physical_backup: true }] });
      if (url.pathname.endsWith('/secrets')) return jsonResponse([{ name: 'CALL_DISPATCH_SECRET', value: secretDigest }]);
      assert.ok(url.pathname.endsWith('/database/query'));
      const nonce = Buffer.from(JSON.parse(init.body).parameters[0], 'hex');
      const tag = createHmac('sha256', Buffer.from(secretDigest, 'hex')).update(nonce).digest('hex');
      return new Response(JSON.stringify([{ snapshot: { schema_version: 1, complete: true, hmac_tag: tag } }]),
        { status: 201, headers: { 'content-type': 'application/json' } });
    } });
}

async function lockedControlFixture() {
  const network = createLockedB2JournalTransport();
  const { materialInput, approval } = await trustedOwnerApproval();
  const effects = new Map();
  const verifyEffect = async entry => effects.get(entry.stage) ?? null;
  const control = issuer.createB2ReleaseConsentControl(network.makeStore(), { verifyEffect });
  await control.record(approval);
  const { releaseId } = issuer.computeB2ReleaseMaterialScope(materialInput);
  return { network, materialInput, approval, effects, verifyEffect, control,
    renewal: evidenceRenewal(releaseId) };
}

function stageInput(stage, runId, expectedPostStateSha256) {
  return { stage, runId, runAttempt: 1, minimumValidityMs: 10_000, expectedPostStateSha256 };
}

async function prepareLockedMigration(fixture) {
  let runId = 9_100;
  for (const [stage, marker] of [['plan', '8'], ['gate', '9'], ['authority', 'a']]) {
    const expected = marker.repeat(64);
    await fixture.control.executeStage(fixture.approval, stageInput(stage, String(runId++), expected), fixture.renewal,
      async () => { fixture.effects.set(stage, expected); });
  }
}

test('locked journal blocks before an effect while indefinite retention is unavailable', async () => {
  const fixture = await lockedControlFixture();
  fixture.network.setLockAvailable(false);
  let effects = 0;
  await assert.rejects(fixture.control.executeStage(fixture.approval,
    stageInput('plan', '9200', 'b'.repeat(64)), fixture.renewal, async () => { effects += 1; }));
  assert.equal(effects, 0);
  fixture.network.setLockAvailable(true);
  const restarted = issuer.createB2ReleaseConsentControl(fixture.network.makeStore(), { verifyEffect: fixture.verifyEffect });
  assert.deepEqual((await restarted.readReleaseProgress(fixture.approval)).checkpoints, []);
});

test('completed mutation survives lock outage and a new control reconciles exact provider state without replay', async () => {
  const fixture = await lockedControlFixture();
  await prepareLockedMigration(fixture);
  const expected = 'b'.repeat(64);
  let mutations = 0;
  await assert.rejects(fixture.control.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9201', expected), fixture.renewal, async (_permit, dispatch) => {
      await dispatch(async () => async () => {
        mutations += 1;
        fixture.effects.set('migrations', expected);
        fixture.network.setLockAvailable(false);
      });
    }));
  assert.equal(mutations, 1);
  let blockedMutation = 0;
  const blockedControl = issuer.createB2ReleaseConsentControl(fixture.network.makeStore(), { verifyEffect: fixture.verifyEffect });
  await assert.rejects(blockedControl.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9202', expected), fixture.renewal, async (_permit, dispatch) => {
      await dispatch(async () => async () => { blockedMutation += 1; });
    }));
  assert.equal(blockedMutation, 0);
  fixture.network.setLockAvailable(true);
  const restarted = issuer.createB2ReleaseConsentControl(fixture.network.makeStore(), { verifyEffect: fixture.verifyEffect });
  const recovered = await restarted.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9203', expected), fixture.renewal,
    async () => assert.fail('verified provider state must not replay the mutation'));
  assert.equal(recovered.status, 'VERIFIED');
  assert.equal(mutations, 1);
});

test('divergent provider effect is rejected after lock recovery and is never replayed', async () => {
  const fixture = await lockedControlFixture();
  await prepareLockedMigration(fixture);
  const expected = 'b'.repeat(64);
  let mutations = 0;
  await assert.rejects(fixture.control.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9301', expected), fixture.renewal, async (_permit, dispatch) => {
      await dispatch(async () => async () => {
        mutations += 1;
        fixture.effects.set('migrations', 'd'.repeat(64));
        fixture.network.setLockAvailable(false);
      });
    }));
  fixture.network.setLockAvailable(true);
  const restarted = issuer.createB2ReleaseConsentControl(fixture.network.makeStore(), { verifyEffect: fixture.verifyEffect });
  await assert.rejects(restarted.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9302', expected), fixture.renewal,
    async () => assert.fail('a divergent provider effect must not replay')),
  { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED' });
  assert.equal(mutations, 1);
  const progress = await restarted.readReleaseProgress(fixture.approval);
  assert.equal(progress.checkpoints.at(-1).stage, 'migrations');
  assert.equal(progress.checkpoints.at(-1).status, 'PENDING');
  assert.notEqual(progress.checkpoints.at(-1).dispatchedAt, null);
  await assert.rejects(restarted.executeStage(fixture.approval,
    stageInput('function:ai-handoff', '9303', 'e'.repeat(64)), fixture.renewal,
    async () => assert.fail('later mutation must remain fenced by divergent state')));
});

test('locked-store pre-launch failure retires the unstamped migration reservation and leaves no replay hazard', async () => {
  const fixture = await lockedControlFixture();
  await prepareLockedMigration(fixture);
  const expected = 'b'.repeat(64);
  let mutations = 0;
  let failure;
  await assert.rejects(fixture.control.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9401', expected), fixture.renewal, async (_permit, dispatch) => {
      await dispatch(async () => { throw new Error('credential budget expired before launch'); });
    }), error => { failure = error; return true; });
  const restarted = issuer.createB2ReleaseConsentControl(fixture.network.makeStore(), { verifyEffect: fixture.verifyEffect });
  const progress = await restarted.readReleaseProgress(fixture.approval);
  assert.equal(progress.checkpoints.at(-1).stage, 'authority');
  assert.equal(progress.checkpoints.length, 3);
  assert.match(failure.message, /credential budget expired before launch/u);
  const completed = await restarted.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9402', expected), fixture.renewal, async (_permit, dispatch) => {
      await dispatch(async () => async () => {
        mutations += 1;
        fixture.effects.set('migrations', expected);
      });
    });
  assert.equal(completed.status, 'VERIFIED');
  const replay = await restarted.executeMigrationStage(fixture.approval,
    stageInput('migrations', '9403', expected), fixture.renewal,
    async () => assert.fail('verified migration must not replay'));
  assert.equal(replay.status, 'VERIFIED');
  assert.equal(mutations, 1);
});

// This profile shares the locked journal, owner review and renewable evidence
// with the original B2 release. Only the synthetic provider state is mutable.
async function creatorFixture({ nativeRollback = false, runtimeRepair = false } = {}) {
  const profile = CREATOR_STUDIO_PROFILE;
  const migrations = CREATOR_STUDIO_MIGRATION_NAMES.map(name => ({
    path: 'supabase/migrations/' + name + '.sql', version: name.slice(0, 14), sha256: sha256Hex(name),
  }));
  const functions = CREATOR_STUDIO_FUNCTION_SCOPE.map(({ name, verifyJwt }) => ({
    name, verify_jwt: verifyJwt, source_sha256: sha256Hex('source:' + name), config_sha256: sha256Hex('config:' + name),
  }));
  const manifest = { schemaVersion: 2, profile, migrations, functions,
    cron: { name: 'process-scheduled-publications-b2', schedule: '* * * * *',
      command: 'select public.wake_scheduled_publications_b2_v1()' },
    web: { worker: 'nelyon-web', route: '/creators/studio', sourceSha256: sha256Hex('web-source'),
      artifactSha256: sha256Hex('web-build') } };
  const materialInput = { ...materialIdentityInput(), profile, integrationBaseSha: '8'.repeat(40),
    manifestSha256: sha256Hex(canonicalJson(manifest)) };
  const material = { ...issuer.computeB2ReleaseMaterialScope(materialInput), manifest };
  const { releaseId } = material;
  const network = createLockedB2JournalTransport();
  const control = issuer.createB2ReleaseConsentControl(network.makeStore());
  const keys = runtimeRepair ? generateKeyPairSync('ed25519') : null;
  const review = async (input, runId, recordedAt) => {
    const { approval } = await trustedOwnerApproval(input, runId, recordedAt);
    if (!keys) return { approval };
    const bytes = issuer.signB2PersistentOwnerDecision(approval, keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'));
    return { bytes, approval: issuer.authenticateArchivedB2PersistentOwnerDecision({ bytes, materialInput: input,
      runId, dispatcherId: '913', environmentId: '713', decision: 'approve',
      publicKeyDerBase64: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }) };
  };
  const { approval, bytes } = await review(materialInput, '9020');
  await control.record(approval, bytes);
  let firstApproval;
  const correction = async (overrides = {}) => {
    const input = { ...materialInput, reviewedSourceSha: '9'.repeat(40), reviewedSourceTreeSha: 'a'.repeat(40),
      runtimeClosureSha256: 'b'.repeat(64), publicContractSha256: 'c'.repeat(64), ...overrides };
    const next = await review(input, '9050', new Date(Date.now() + 60_000).toISOString());
    const result = await control.recordRuntimeCorrection(approval, next.approval, next.bytes);
    assert.deepEqual(await control.verifyRuntimeCorrection(approval, next.approval), result);
    firstApproval = next.approval;
    return result;
  };
  const webSuccessor = async (overrides = {}) => {
    const next = await review({ ...materialInput, reviewedSourceSha: '5'.repeat(40), reviewedSourceTreeSha: '6'.repeat(40),
      runtimeClosureSha256: 'e'.repeat(64), publicContractSha256: '8'.repeat(64), ...overrides },
    '9060', new Date(Date.now() + 120_000).toISOString());
    const result = await control.recordRuntimeSuccessor(approval, firstApproval, next.approval, next.bytes);
    assert.deepEqual(await control.verifyRuntimeSuccessor(approval, firstApproval, next.approval), result);
    return result;
  };
  const bytesByDigest = new Map();
  const archive = {
    async getBySha256(sha) {
      assert.ok(bytesByDigest.has(sha), 'missing checkpoint');
      return Buffer.from(bytesByDigest.get(sha));
    },
    async publishBySha256(sha, bytes) {
      assert.equal(sha256Hex(bytes), sha);
      if (bytesByDigest.has(sha)) assert.deepEqual(bytes, bytesByDigest.get(sha));
      bytesByDigest.set(sha, Buffer.from(bytes));
    },
  };
  const renewal = evidenceRenewal(releaseId);
  const options = runId => {
    const execution = { runId, runAttempt: 1 };
    return { material, approval, archive, renewal, store: network.makeStore(), execution,
      verifyExecution: async () => ({ ...execution, releaseId }) };
  };
  const ledger = index => sha256Hex('ledger:' + index);
  const cronSha256 = sha256Hex('existing B2 scheduler');
  const migrationPrestate = { ledgerSha256: ledger(0), cronSha256 };
  const activeVersion = '22222222-2222-4222-8222-222222222222';
  const webPrestate = { worker: 'nelyon-web', versionIds: [activeVersion], activeVersion,
    ...(nativeRollback ? { rollback: {
      versionId: activeVersion, deploymentId: '44444444-4444-4444-8444-444444444444',
      moduleSha256: sha256Hex('old code'), configSha256: sha256Hex('old config'),
      routingSha256: sha256Hex('old domains'), httpSha256: sha256Hex('old responses'),
      servedCount: 40, redirectCount: 13, missingCount: 4,
    } } : { artifactSha256: sha256Hex('previous-version') }) };
  const successorCatalog = Array.from({ length: 7 }, (_, index) => sha256Hex('catalog:' + index));
  const items = functions.filter(item => item.name !== 'get-published-reel-playback').map(item => ({
    slug: item.name, status: 'ACTIVE', version: 4, verify_jwt: item.verify_jwt, ezbr_sha256: sha256Hex('prior:' + item.name),
  }));
  for (let i = 0; i < 28; i++) {
    const slug = 'other-' + String(i).padStart(2, '0');
    items.push({ slug, status: 'ACTIVE', version: 1, verify_jwt: true, ezbr_sha256: sha256Hex(slug) });
  }
  items.sort((a, b) => a.slug.localeCompare(b.slug));
  const functionPrestate = { complete: true, count: items.length, items, sha256: sha256Hex(canonicalJson(items)) };
  const readiness = options('9500');
  await executeB2PersistentPlanCheckpoint({ ...readiness, capturePlan: async () => ({
    source_sha: TEST_SHA, project_ref: materialInput.projectRef, pending_files: migrations.map(item => item.path),
    pending_versions: migrations.map(item => item.version), remote_migration_inventory_sha256: ledger(0),
  }) });
  await executeB2PersistentGateCheckpoint({ ...readiness, inspectGate: async () => ({
    manifestSha256: materialInput.manifestSha256, policySha256: materialInput.policySha256,
    baselineSha: materialInput.baselineSha,
  }) });
  await executeB2PersistentAuthorityCheckpoint({ ...readiness, prepareAuthority: async () => ({
    approvedSha: TEST_SHA, publicContractSha256: materialInput.publicContractSha256,
    migrationPrestate, successorCatalog, functionPrestate, webPrestate,
  }) });
  return { material, approval, network, renewal, options, ledger, cronSha256, successorCatalog, functionPrestate, webPrestate,
    correction, webSuccessor, progress: () => control.readReleaseProgress(approval) };
}

test('Creator Studio pins the exact bundled npm bytes for each supported platform', () => {
  const linux = Buffer.from("#!/usr/bin/env node\nrequire('../lib/cli.js')(process)\n");
  const windows = Buffer.from(linux.toString().replaceAll('\n', '\r\n'));
  verifyCreatorStudioNpmBytes('linux', linux);
  verifyCreatorStudioNpmBytes('win32', windows);
  assert.throws(() => verifyCreatorStudioNpmBytes('win32', linux), { message: 'blocked' });
  assert.throws(() => verifyCreatorStudioNpmBytes('linux', windows), { message: 'blocked' });
  assert.throws(() => verifyCreatorStudioNpmBytes('linux', Buffer.concat([linux, Buffer.from(' ')])), { message: 'blocked' });
  assert.throws(() => verifyCreatorStudioNpmBytes('darwin', linux), { message: 'blocked' });
});

test('Creator Studio refuses an arbitrary npm executable before touching the build', async () => {
  await assert.rejects(verifyCreatorStudioWebBuild({
    material: { scope: { profile: CREATOR_STUDIO_PROFILE }, manifest: {} },
    repositoryRoot: process.cwd(), npmEntrypoint: new URL('../npm-cli.js', import.meta.url).pathname,
    environment: {},
  }), { message: 'blocked' });
});

test('Creator Studio fixes its profile at consent and rejects legacy, skipped or premature stages', async () => {
  const fixture = await creatorFixture();
  const { approval, material, renewal, network } = fixture;
  const progress = await fixture.progress();
  assert.equal(progress.profile, CREATOR_STUDIO_PROFILE);
  assert.deepEqual(progress.checkpoints.map(item => item.stage), ['plan', 'gate', 'authority']);
  const current = JSON.parse((await network.makeStore().readHead()).bytes);
  blocked(current, advance(current, value => { delete value.profile; }));
  blocked(current, advance(current, value => { value.profile = 'other-profile'; }));
  const control = issuer.createB2ReleaseConsentControl(network.makeStore(), {
    verifyEffect: async () => assert.fail('unadmitted stage must not be reconciled'),
  });
  const { migrations, functions } = material.manifest;
  const early = ['migrations', 'migration:' + migrations[1].version, 'migration:' + migrations.at(-1).version,
    'function:' + functions[0].name, 'web:upload', 'web:promote', 'postcheck'];
  for (const stage of early) {
    const input = stageInput(stage, '9501', 'a'.repeat(64));
    await assert.rejects(control.admit(approval, { ...input, evidence: await renewal.current(input.minimumValidityMs) }));
  }
  await assert.rejects(control.executeStage(approval,
    stageInput('migration:' + migrations[0].version, '9502', 'a'.repeat(64)), renewal,
    () => assert.fail('generic effect cannot substitute for a provider dispatch')));
  assert.deepEqual(await fixture.progress(), progress);
});

async function exerciseCreatorRelease({ loseUploadReceipt, nativeRollback = false, runtimeRepair = false,
  recoverWeb = false, loseRetry = false }) {
  const fixture = await creatorFixture({ nativeRollback, runtimeRepair });
  let runtimeAnchorSha;
  const { material } = fixture;
  const { migrations, functions } = material.manifest;
  const { ledger, cronSha256, successorCatalog, functionPrestate } = fixture;
  const rows = clone(functionPrestate.items);
  const launches = [];
  let runId = 9600;
  let index = 0;
  let catalogDrift = false;
  let loseSqlAck = true;
  let loseFunctionAck = true;
  let rollbackDrift = false;
  const options = () => ({
    ...fixture.options(String(++runId)),
    providerNativeArchiveProof: true,
    captureWebPrestate: async () => {
      const observed = clone(fixture.webPrestate);
      if (rollbackDrift) observed.rollback.configSha256 = sha256Hex('changed config');
      return observed;
    },
    captureProgress: async ({ predecessor, migrations: declared }) => {
      assert.deepEqual(declared, migrations);
      assert.deepEqual(predecessor, { ledgerSha256: ledger(0), cronSha256 });
      return { index, ledgerSha256: ledger(index), cronSha256 };
    },
    verifyCatalog: async ({ index: observed, migrations: declared }) => {
      assert.deepEqual(declared, migrations);
      assert.equal(observed, index);
      return catalogDrift ? sha256Hex('divergent catalog') : successorCatalog[index];
    },
    verifyPrerequisites: async ({ authority, migrations: checkpoint }) => {
      assert.deepEqual(authority.functionPrestate, functionPrestate);
      assert.equal(checkpoint.status, 'VERIFIED');
      assert.equal(checkpoint.stage, 'migration:' + migrations[4].version);
      assert.ok(index >= 5);
      return { index, ledgerSha256: ledger(index), cronSha256, catalog: { count: 104, sha256: successorCatalog[index] } };
    },
    readRows: async () => clone(rows),
    readback: async ({ contract, inventoryRow, expectedVersion }) => {
      assert.equal(inventoryRow.slug, contract.name);
      assert.equal(inventoryRow.version, expectedVersion);
      return { name: contract.name, version: expectedVersion, verifyJwt: inventoryRow.verify_jwt,
        sourceSha256: contract.source_sha256, providerPackageSha256: inventoryRow.ezbr_sha256,
        archiveReadback: { schemaVersion: 1, representation: 'PROVIDER_DECODED_ESZIP',
          decodedSha256: sha256Hex('decoded:' + contract.name), decodedSize: 1024,
          providerDeclaredEzbrSha256: inventoryRow.ezbr_sha256, providerDeclaredEzbrSize: 512,
          deploymentId: 'aewwdlvbwpczqyvkwvvj_' + inventoryRow.id + '_' + expectedVersion } };
    },
    applyMigration: async ({ verifyMutation, dispatchApply, projection }) => {
      assert.deepEqual(projection, { migrations, targetVersion: migrations[index].version });
      const validity = { minimumValidityMs: 125_000 };
      await verifyMutation(validity);
      await dispatchApply(() => async () => {
        launches.push('migration:' + projection.targetVersion);
        index++;
        if (loseSqlAck) {
          loseSqlAck = false;
          throw new Error('lost SQL acknowledgement');
        }
      }, validity);
    },
    verifyFunction: async contract => assert.deepEqual(contract, functions.find(item => item.name === contract.name)),
    prepareLaunch: async contract => async () => {
      launches.push('function:' + contract.name);
      const previous = rows.find(row => row.slug === contract.name);
      const next = { slug: contract.name, status: 'ACTIVE', version: (previous?.version ?? 0) + 1,
        id: '01010101-0202-0303-0404-' + sha256Hex(contract.name).slice(0, 12),
        verify_jwt: contract.verify_jwt, ezbr_sha256: sha256Hex('deployed:' + contract.name) };
      if (previous) Object.assign(previous, next);
      else rows.push(next);
      if (loseFunctionAck) {
        loseFunctionAck = false;
        throw new Error('lost Edge acknowledgement');
      }
      return { exitCode: 0 };
    },
  });
  const migrate = () => executeB2PersistentMigrationsCheckpoint(options());
  const deploy = () => executeB2PersistentFunctionCheckpoint(options());
  const verified = async (operation, stage) => {
    const { checkpoint } = await operation();
    assert.equal(checkpoint.stage, stage);
    assert.equal(checkpoint.status, 'VERIFIED');
    assert.match(checkpoint.providerReceiptSha256, /^[0-9a-f]{64}$/u);
    return checkpoint;
  };
  const sqlStages = migrations.map(item => 'migration:' + item.version);
  const edgeStages = functions.map(item => 'function:' + item.name);
  await assert.rejects(deploy);
  catalogDrift = true;
  await assert.rejects(migrate);
  assert.deepEqual(launches, []);
  catalogDrift = false;
  if (nativeRollback) {
    rollbackDrift = true;
    await assert.rejects(migrate, /creator_web_rollback_drift/u);
    assert.deepEqual(launches, []);
    rollbackDrift = false;
  }
  await assert.rejects(migrate, /lost SQL acknowledgement/u);
  const pendingSql = (await fixture.progress()).checkpoints.at(-1);
  assert.equal(pendingSql.status, 'PENDING');
  assert.ok(pendingSql.dispatchedAt);
  catalogDrift = true;
  await assert.rejects(migrate);
  await assert.rejects(deploy);
  assert.deepEqual(launches, sqlStages.slice(0, 1));
  catalogDrift = false;
  const recovered = await verified(migrate, sqlStages[0]);
  assert.equal(recovered.intentId, pendingSql.intentId);
  assert.equal(recovered.runId, pendingSql.runId);
  for (const stage of sqlStages.slice(1, -1)) await verified(migrate, stage);
  await assert.rejects(migrate);
  assert.deepEqual(launches, sqlStages.slice(0, -1));
  catalogDrift = true;
  await assert.rejects(deploy);
  catalogDrift = false;
  if (nativeRollback) {
    rollbackDrift = true;
    await assert.rejects(deploy, /creator_web_rollback_drift/u);
    assert.deepEqual(launches, sqlStages.slice(0, -1));
    rollbackDrift = false;
  }
  await assert.rejects(deploy, /lost Edge acknowledgement/u);
  const pendingEdge = (await fixture.progress()).checkpoints.at(-1);
  assert.ok(pendingEdge.dispatchedAt);
  await assert.rejects(migrate);
  const first = await verified(deploy, edgeStages[0]);
  assert.equal(first.intentId, pendingEdge.intentId);
  for (const stage of edgeStages.slice(1)) {
    if (runtimeRepair && stage === 'function:process-scheduled-publications') {
      await assert.rejects(fixture.correction());
      loseFunctionAck = true;
      await assert.rejects(deploy, /lost Edge acknowledgement/u);
      const pending = (await fixture.progress()).checkpoints.at(-1);
      assert.equal(pending.status, 'PENDING');
      await assert.rejects(fixture.correction({ manifestSha256: 'd'.repeat(64) }));
      const correction = await fixture.correction();
      runtimeAnchorSha = correction.reviewedSourceSha;
      assert.equal(correction.functionStage, stage);
      assert.equal(correction.functionIntentId, pending.intentId);
      assert.equal(correction.functionFence, pending.fence);
      assert.equal(correction.functionDispatchedAt, pending.dispatchedAt);
      assert.equal(correction.functionExpectedPostStateSha256, pending.expectedPostStateSha256);
      assert.deepEqual((await fixture.progress()).checkpoints.at(-1), pending);
    }
    await verified(deploy, stage);
  }
  assert.equal((await deploy()).complete, true);
  const beforeActivation = [...sqlStages.slice(0, -1), ...edgeStages];
  assert.deepEqual(launches, beforeActivation);
  const target = rows.find(row => row.slug === functions[0].name);
  const packageDigest = target.ezbr_sha256;
  target.ezbr_sha256 = sha256Hex('divergent Edge package');
  await assert.rejects(migrate);
  target.ezbr_sha256 = packageDigest;
  catalogDrift = true;
  await assert.rejects(migrate);
  catalogDrift = false;
  assert.deepEqual(launches, beforeActivation);
  loseSqlAck = true;
  await assert.rejects(migrate, /lost SQL acknowledgement/u);
  target.ezbr_sha256 = sha256Hex('changed after activation');
  await assert.rejects(migrate);
  assert.equal((await fixture.progress()).checkpoints.at(-1).status, 'PENDING');
  target.ezbr_sha256 = packageDigest;
  const activation = await verified(migrate, sqlStages.at(-1));
  assert.equal(activation.stage, 'migration:' + migrations.at(-1).version);
  assert.equal((await deploy()).complete, true);
  await assert.rejects(migrate);
  assert.deepEqual(launches, [...beforeActivation, sqlStages.at(-1)]);
  const { webPrestate: before } = fixture;
  const { web } = fixture.material.manifest;
  const versionId = '33333333-3333-4333-8333-333333333333';
  let uploaded = false;
  let rejectedUpload = recoverWeb;
  let active = before.activeVersion;
  let liveSha = before.artifactSha256;
  let uploadedSha = web.artifactSha256;
  let localSha = web.artifactSha256;
  const webOptions = () => ({ ...options(),
    verifyArtifact: async ({ expectedSha256 }) => {
      assert.equal(expectedSha256, web.artifactSha256);
      return { sha256: localSha, fileCount: 57, approvedSha: TEST_SHA, sourceSha256: web.sourceSha256 };
    },
    readWeb: async ({ worker, versionTag }, confirmation) => {
      if (uploaded && !loseUploadReceipt) assert.equal(confirmation?.versionId, versionId);
      assert.equal(worker, web.worker);
      const version = { id: versionId, annotations: { tag: versionTag, message: 'b:' + web.artifactSha256 } };
      let rollback;
      if (nativeRollback) {
        const { versionId: priorId, moduleSha256, configSha256, routingSha256 } = before.rollback;
        rollback = active === before.activeVersion ? clone(before.rollback)
          : { versionId: priorId, moduleSha256, configSha256, routingSha256 };
        if (rollbackDrift) rollback.moduleSha256 = sha256Hex('different code');
      }
      return { worker, rollback, versions: [{ id: before.activeVersion }, ...(uploaded ? [version] : [])],
        versionView: uploaded ? version : null, deployment: { versions: [{ version_id: active, percentage: 100 }] },
        uploadedArtifactSha256: uploadedSha, activeArtifactSha256: liveSha };
    },
    prepareUpload: async ({ previousVersion, artifactSha256 }, { intentId, verifyMutation }) => async () => {
      await verifyMutation();
      assert.equal(previousVersion, before.activeVersion);
      assert.equal(artifactSha256, web.artifactSha256);
      launches.push('web:upload');
      if (rejectedUpload) {
        rejectedUpload = false;
        throw new Error('version request rejected');
      }
      uploaded = true;
      if (loseUploadReceipt || loseRetry) throw new Error('lost upload acknowledgement');
      return { versionId, intentId, proof: sha256Hex('provider receipt') };
    },
    preparePromotion: async (request, { verifyMutation }) => async () => {
      await verifyMutation();
      assert.equal(request.versionId, versionId);
      launches.push('web:promote');
      active = versionId;
      liveSha = web.artifactSha256;
      throw new Error('lost promotion acknowledgement');
    },
  });
  const publish = () => executeB2PersistentWebCheckpoint(webOptions());
  const readPostcheck = () => readCreatorStudioPostcheckInputs(webOptions());
  const closePostcheck = () => executeB2PersistentTerminalCheckpoint({ ...webOptions(), stage: 'postcheck', runtimeAnchorSha,
    observe: async ({ binding, lastMutationAt, runIds, web: liveWeb }) => {
      const proof = await readPostcheck();
      assert.deepEqual(binding, { ...proof.binding, previous: {} });
      assert.equal(lastMutationAt, proof.lastMutationAt);
      assert.deepEqual(liveWeb, proof.web);
      assert.ok(proof.mutationRunIds.every(id => runIds.includes(id)));
      return { result: 'POSTCHECK_VERIFIED', ...proof.binding, operation: { web: liveWeb } };
    },
  });
  await assert.rejects(readPostcheck);
  localSha = sha256Hex('wrong build');
  await assert.rejects(publish);
  assert.equal(uploaded, false);
  localSha = web.artifactSha256;
  if (recoverWeb) {
    await assert.rejects(fixture.webSuccessor());
    await assert.rejects(publish, /version request rejected/u);
    const pending = (await fixture.progress()).checkpoints.at(-1);
    assert.equal((await publish()).checkpoint.status, 'PENDING');
    await assert.rejects(fixture.webSuccessor({ manifestSha256: 'd'.repeat(64) }));
    await assert.rejects(fixture.webSuccessor({ runtimeClosureSha256: material.scope.runtimeClosureSha256 }));
    const successor = await fixture.webSuccessor();
    assert.equal(successor.webIntentId, pending.intentId);
    assert.equal(successor.webFence, pending.fence);
    assert.equal(successor.webRunId, pending.runId);
    assert.equal(successor.webExpectedPostStateSha256, pending.expectedPostStateSha256);
    runtimeAnchorSha = successor.reviewedSourceSha;
    rollbackDrift = true;
    await assert.rejects(publish);
    rollbackDrift = false;
    assert.deepEqual((await fixture.progress()).checkpoints.at(-1), pending);
    if (loseRetry) {
      await assert.rejects(publish, /lost upload acknowledgement/u);
      await assert.rejects(publish);
      assert.equal((await fixture.progress()).checkpoints.at(-1).status, 'PENDING');
      assert.equal(launches.filter(stage => stage === 'web:upload').length, 2);
      assert.equal(active, before.activeVersion);
      return;
    }
  }
  if (loseUploadReceipt) {
    await assert.rejects(publish, /lost upload acknowledgement/u);
    if (runtimeRepair) await fixture.webSuccessor();
    await assert.rejects(publish);
    await assert.rejects(readPostcheck);
    assert.equal((await fixture.progress()).checkpoints.at(-1).status, 'PENDING');
    assert.deepEqual(launches, [...beforeActivation, sqlStages.at(-1), 'web:upload']);
    assert.equal(active, before.activeVersion);
    return;
  }
  if (recoverWeb) {
    const attempts = await Promise.allSettled([publish(), publish()]);
    assert.equal(attempts.filter(attempt => attempt.value?.checkpoint?.status === 'VERIFIED').length, 1);
    assert.equal(launches.filter(stage => stage === 'web:upload').length, 2);
  } else await verified(publish, 'web:upload');
  await assert.rejects(closePostcheck);
  assert.equal((await fixture.progress()).checkpoints.at(-1).stage, 'web:upload');
  if (nativeRollback) {
    rollbackDrift = true;
    await assert.rejects(publish, /creator_web_rollback_drift/u);
    assert.equal(active, before.activeVersion);
    rollbackDrift = false;
  }
  uploadedSha = sha256Hex('wrong version');
  await assert.rejects(publish);
  uploadedSha = web.artifactSha256;
  await assert.rejects(readPostcheck);
  await assert.rejects(publish, /lost promotion acknowledgement/u);
  liveSha = sha256Hex('wrong served bytes');
  await assert.rejects(publish);
  liveSha = web.artifactSha256;
  await verified(publish, 'web:promote');
  await verified(publish, 'web:promote');
  assert.deepEqual(launches, [...beforeActivation, sqlStages.at(-1), ...(recoverWeb ? ['web:upload'] : []),
    'web:upload', 'web:promote']);
  const progress = await fixture.progress();
  assert.deepEqual(progress.checkpoints.map(entry => entry.stage), ['plan', 'gate', 'authority', ...new Set(launches)]);
  assert.ok(progress.checkpoints.every(entry => entry.status === 'VERIFIED'));
  assert.equal(progress.status, 'OPEN');
  assert.equal(progress.approvalReference.runId, '9020');
  await assert.rejects(readCreatorStudioPostcheckInputs({ ...webOptions(), verifyPrerequisites: async () => undefined }));
  await assert.rejects(readCreatorStudioPostcheckInputs({ ...webOptions(), providerNativeArchiveProof: false }));
  await assert.rejects(readCreatorStudioPostcheckInputs({ ...webOptions(), readback: async input => {
    const value = await options().readback(input);
    return { ...value, archiveReadback: { ...value.archiveReadback, decodedSha256: sha256Hex('different archive') } };
  } }));
  const proof = await readPostcheck();
  assert.deepEqual(proof.web, { worker: web.worker, route: web.route, versionId, artifactSha256: web.artifactSha256 });
  assert.equal(proof.binding.authoritySha256, progress.checkpoints.find(entry => entry.stage === 'authority').expectedPostStateSha256);
  assert.equal(proof.binding.authoritySha256, proof.authoritySha256);
  assert.equal(proof.binding.releaseId, material.releaseId);
  assert.equal(proof.binding.materialSha256, material.sha256);
  assert.equal(proof.binding.manifestSha256, material.scope.manifestSha256);
  assert.equal(proof.binding.approvedSha, material.scope.reviewedSourceSha);
  assert.equal(proof.binding.approvedTreeSha, material.scope.reviewedSourceTreeSha);
  assert.deepEqual(proof.binding.migrationReceiptSha256s, sqlStages.map(stage =>
    progress.checkpoints.find(entry => entry.stage === stage).providerReceiptSha256));
  assert.deepEqual(proof.binding.functionReceiptSha256s, edgeStages.map(stage =>
    progress.checkpoints.find(entry => entry.stage === stage).providerReceiptSha256));
  assert.deepEqual(proof.binding.webReceiptSha256s, progress.checkpoints.slice(-2).map(entry => entry.providerReceiptSha256));
  assert.equal(proof.lastMutationAt, progress.checkpoints.at(-1).verifiedAt);
  assert.equal(proof.ledgerSha256, ledger(6));
  assert.equal(proof.catalogSha256, successorCatalog[6]);
  assert.deepEqual(proof.database.catalog, { count: 104, sha256: proof.catalogSha256 });
  assert.equal(proof.mutationRunIds.length, recoverWeb ? 17 : 16);
  if (recoverWeb) {
    const upload = progress.checkpoints.find(entry => entry.stage === 'web:upload');
    assert.ok(upload.webRecovery.fence > upload.fence);
    assert.ok(proof.mutationRunIds.includes(upload.webRecovery.runId));
    assert.ok(proof.mutationRunIds.includes(upload.runId));
  }
  if (nativeRollback) {
    rollbackDrift = true;
    await assert.rejects(readPostcheck, /creator_web_rollback_drift/u);
    rollbackDrift = false;
  }
  liveSha = sha256Hex('drift after promotion');
  await assert.rejects(readPostcheck);
  liveSha = web.artifactSha256;
  catalogDrift = true;
  await assert.rejects(readPostcheck);
  catalogDrift = false;
  target.ezbr_sha256 = sha256Hex('drift after promotion');
  await assert.rejects(readPostcheck);
  assert.deepEqual(await fixture.progress(), progress);
  if (nativeRollback) {
    await assert.rejects(closePostcheck);
    target.ezbr_sha256 = packageDigest;
    const postcheck = await verified(closePostcheck, 'postcheck');
    assert.deepEqual(await verified(closePostcheck, 'postcheck'), postcheck);
    const release = await fixture.progress();
    assert.equal(release.checkpoints.at(-1).stage, 'postcheck');
    assert.equal(release.status, 'OPEN');
    liveSha = sha256Hex('unverified active version');
    await assert.rejects(closePostcheck);
  }
}

test('Creator Studio resumes SQL and Edge receipts exactly once and activates only after all live readbacks',
  () => exerciseCreatorRelease({ loseUploadReceipt: false }));

test('Creator Studio binds and rechecks a native Cloudflare rollback before promotion and at postcheck',
  () => exerciseCreatorRelease({ loseUploadReceipt: false, nativeRollback: true }));

test('Creator Studio reconciles a signed scheduler correction without repeating production effects',
  () => exerciseCreatorRelease({ loseUploadReceipt: false, nativeRollback: true, runtimeRepair: true }));

test('Creator Studio blocks missing Cloudflare acknowledgements even with a matching tag and refuses replay',
  () => exerciseCreatorRelease({ loseUploadReceipt: true }));

test('Creator Studio recovers a rejected web upload once following the signed successor and verified predecessor',
  () => exerciseCreatorRelease({ nativeRollback: true, runtimeRepair: true, recoverWeb: true }));

test('Creator Studio refuses another attempt after a lost recovery acknowledgement',
  () => exerciseCreatorRelease({ nativeRollback: true, runtimeRepair: true, recoverWeb: true, loseRetry: true }));

test('Creator Studio refuses a matching existing version without a receipt even with a signed successor',
  () => exerciseCreatorRelease({ nativeRollback: true, runtimeRepair: true, loseUploadReceipt: true }));
