#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { types } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

import { buildPrivateRuntimeClosure } from './nelyon-private-runtime-closure.mjs';
import { createCreatorStudioWebReadAdapter, identifyUploadedVersion, parseActiveDeployment,
  verifyCreatorWebPrestate, verifyUploadedVersionIdentity } from './nelyon-admin-production-release.mjs';

import {
  bootstrapPrivateAuthorityRuntime,
  createPrivateAuthorityRuntime,
  loadProtectedB2RecoveryRuntime,
  readPrivateAuthorityDiagnostic,
  readTrustedR2AccessProbeEnvironment,
  stageProtectedB2RecoverySource,
} from './nelyon-private-authority-runtime.mjs';
import {
  compileB2SourceParity,
  verifyB2DatabaseSourcePreflight,
  createTrustedB2DeployedFunctionInventory,
  createTrustedB2ReviewedTree,
} from './nelyon-b2-source-parity.mjs';
import { createHermeticMigrationWorkspace, readApprovedMigrationFiles, resolveInstalledLinuxCliBinary,
  verifyHermeticGitSource, verifyHermeticMigrationManifest } from './nelyon-b2-hermetic-workspace.mjs';
import { createB2Executor, createB2HttpAdapter, runB2HermeticConnection, runB2ProtectedDryRun,
  planB2FunctionStage, prepareB2FunctionLaunch, reconcileB2FunctionStage, runB2ProtectedFunctions,
  runB2ProtectedMigration, verifyB2FunctionArchiveReadback, verifyB2FunctionArchiveReadbackMatch } from './nelyon-b2-explicit-connection.mjs';
import { canonicalB2FunctionDeploymentProof, B2_AI_HANDOFF_V42_ADOPTION, B2_AI_HANDOFF_V42_ADOPTION_SHA256,
  verifyB2AiHandoffV42Adoption } from './nelyon-b2-function-deployment-proof.mjs';
import { B2_AUTHORITY_CATALOG_RECORD_COUNT_V2, B2_AUTHORITY_DATABASE_RECORD_COUNT_V2 } from './nelyon-b2-authority-preparation.mjs';
import {
  readTrustedB2HistoricalDescriptorBytes,
  readTrustedB2RecoveryFunctionDeploymentProof,
} from './nelyon-b2-recovery-provenance.mjs';
import {
  canonicalJson,
  CREATOR_STUDIO_PROFILE, CREATOR_STUDIO_MIGRATION_VERSIONS, CREATOR_STUDIO_MIGRATION_NAMES, CREATOR_STUDIO_FUNCTION_SCOPE,
  b2HistoricalSnapshotBinding,
  writeB2MigrationConnectionDiagnostic,
  sha256Hex,
  verifyB2IntegratedSource,
  verifyB2ProtectedAuthority,
  verifyB2HistoricalIntegratedSource,
  verifyB2VaultEdgeParity,
  verifyAutomaticAuthorizationHistory,
  verifyAutoDeployExpectation,
  verifyConcurrency,
  verifyEnvironmentSnapshot,
  parseFunctionConfig,
  proposeV2VerifiedBaseline,
  isGenericHighEdgeRelease,
  verifyFunctionContractAtRepository,
  runCli as runReleaseCli,
  validatePolicy,
  validateRequest,
  verifyAdminRecoveryPostcheckChainProvenance,
  verifyAdminRecoverySourceProvenance,
  verifyPendingB2RecoveryAuthority,
  verifyV2BaselineSuccessor,
  verifyV2CronOperation,
  verifyV2FinalPlan,
} from './nelyon-production-release.mjs';
import {
  captureB2AuthorityObservation,
  captureB2ReleaseFinancePrestate,
  captureB2ReleaseFinancePostcheck,
  captureB2ReleaseClosureInfrastructure,
  captureB2ReleaseCronOperation,
  captureB2ReleaseMigrationLedger,
  captureB2ReleaseMigrationPrestate,
  captureB2ReleaseMigrationProgress,
  captureCreatorStudioMigrationProgress,
  prepareCreatorStudioCatalog,
  captureCreatorStudioCatalog,
  creatorStudioCatalogReceipt,
  creatorStudioAdvisorPredecessor,
  captureReviewedB2FunctionReadback,
  planReadOnlyMigrations,
  selectRecentCompletedBackup,
  projectB2BaselineFunctions,
  projectB2ReleaseFinancePoststate,
  captureProductionSnapshot,
  createB2ReleaseEvidenceRenewal,
  readB2EdgeArchive,
  readSnapshotDiagnostic,
  readSnapshotFailureCode,
  verifyB2AuthorityObservation,
  verifyB2FunctionBaselinePrestate,
  verifyFreshB2ReleaseEvidence,
  verifyProductionPreSnapshot,
  verifyProductionRecoverySnapshot,
  verifyProductionSnapshotPair,
} from './nelyon-production-snapshot-adapter.mjs';
import {
  B2_AUTHORITY_INTEGRATION_BASE_SHA,
  authenticateArchivedB2PersistentOwnerDecision,
  createB2AuthorityIssuanceGithubObserver,
  createB2BaselineMergeExecutor,
  createB2BaselineMergePreflight,
  createB2PersistentAuthorityPreparation,
  createB2ReleaseConsentControl,
  issueB2PrivateAuthority,
  prepareB2AuthorityIssuance,
  prepareB2AuthorityPreissuanceFromVerifiedObservation,
  prepareB2ReleaseMaterialScope,
  prepareProtectedB2ReleaseMaterial,
  readB2ApprovedDescriptorMaterialization,
  readB2AuthorityIssuanceDiagnostic,
  readB2AuthorityPreparationSummary,
  readReviewedB2FunctionManifest,
  validateB2JournalTransition,
} from './nelyon-private-authority-issuer.mjs';
import {
  createR2PrivateAuthorityAccessProbe,
  createR2B2CheckpointArchive,
  createR2PrivateAuthorityPublisher,
  createR2B2JournalGenesisInitializer,
  createR2B2ReleaseJournalStore,
  createR2B2JournalRetentionVerifier,
  hasVerifiedR2Publication,
  readR2PrivateAuthorityReadDiagnostic,
  readR2PrivateAuthorityPublisherDiagnostic,
} from './nelyon-private-authority-provider.mjs';

function removeHermeticMigrationWorkspace(workspace, parent) {
  if (realpathSync(workspace.cwd) !== workspace.cwd || path.dirname(workspace.cwd) !== parent
    || !path.basename(workspace.cwd).startsWith('b2-hermetic-')) throw new Error('blocked');
  rmSync(workspace.cwd, { recursive: true, force: false });
}

const ACTIONS = new Set([
  'authority-observe',
  'authority-issue',
  'r2-access-probe',
  'authority-proof',
  'preflight-release',
  'authorize-refresh',
  'dryrun-migrations',
  'apply-migrations',
  'deploy-functions',
  'stage-b2-recovery-source',
  'revalidate',
  'verify-gate',
  'pre-snapshot',
  'verify-pre-snapshot',
  'post-snapshot',
  'postcheck',
  'verify-recovery-source',
  'recovery-authority-proof',
  'revalidate-b2-recovery',
  'revalidate-b2-admin-recovery',
  'verify-b2-recovery-gate',
  'verify-b2-admin-recovery-gate',
  'admin-recovery-authority-proof',
  'recovery-snapshot',
  'postcheck-recovery',
  'verify-admin-recovery-source',
  'verify-admin-recovery-postcheck-chain',
  'postcheck-admin-recovery',
  'verify-admin-recovery-cloudflare-prestate',
]);
let functionProofCheckpointSequence = 0;
let authorityIssuanceMetadataSequence = 0;
let authorityObservationMetadataSequence = 0;
let r2AccessProbeReceiptSequence = 0;
export function writeFunctionProofCheckpoint(target, proof) {
  const temporary = `${target}.tmp-${process.pid}-${++functionProofCheckpointSequence}`;
  let descriptor;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, canonicalB2FunctionDeploymentProof(proof), { encoding: 'utf8' });
    fsyncSync(descriptor);
    closeSync(descriptor); descriptor = undefined;
    renameSync(temporary, target);
    if (process.platform !== 'win32') {
      const directory = openSync(path.dirname(target), 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    try { unlinkSync(temporary); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
}

function migrationNetworkReconciliationRecord(value, expectedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)
    || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw new Error('blocked');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (JSON.stringify(Object.keys(descriptors)) !== JSON.stringify(expectedKeys)
    || Object.values(descriptors).some(descriptor => !Object.hasOwn(descriptor,'value')
      || !descriptor.enumerable)) throw new Error('blocked');
  return Object.fromEntries(expectedKeys.map(key=>[key,descriptors[key].value]));
}

function normalizedMigrationNetworkReconciliationEvidence(value) {
  const common = migrationNetworkReconciliationRecord(value,
    value?.state === 'COMPLETE'
      ? ['schema_version','phase','state','readiness_attempt','reconciliation']
      : ['schema_version','phase','state','readiness_attempt']);
  if (common.schema_version !== 1 || common.phase !== 'dry-run'
    || !['DELETE_INTENT','COMPLETE'].includes(common.state)
    || !Number.isSafeInteger(common.readiness_attempt)
    || common.readiness_attempt < 1 || common.readiness_attempt > 9) throw new Error('blocked');
  if (common.state === 'DELETE_INTENT') return Object.freeze(common);
  const reconciliation = migrationNetworkReconciliationRecord(common.reconciliation,
    ['attempted','succeeded','failed','skippedBudget','lastOutcome','lastHttpStatus','lastElapsedMs']);
  if (reconciliation.attempted !== 1
    || reconciliation.succeeded + reconciliation.failed !== 1
    || reconciliation.skippedBudget !== 0
    || !['SUCCESS','READBACK_MISMATCH','HTTP_REJECTED','TRANSPORT','OUTPUT_INVALID']
      .includes(reconciliation.lastOutcome)
    || !(reconciliation.lastHttpStatus === null
      || (Number.isSafeInteger(reconciliation.lastHttpStatus)
        && reconciliation.lastHttpStatus >= 100 && reconciliation.lastHttpStatus <= 599))
    || !Number.isSafeInteger(reconciliation.lastElapsedMs)
    || reconciliation.lastElapsedMs < 0 || reconciliation.lastElapsedMs > 300000) throw new Error('blocked');
  return Object.freeze({...common,reconciliation:Object.freeze(reconciliation)});
}

function writeMigrationNetworkReconciliationEvidence(trustedProofRoot, evidence) {
  const normalized = normalizedMigrationNetworkReconciliationEvidence(evidence);
  const basename = normalized.state === 'DELETE_INTENT'
    ? 'migration-network-reconciliation-intent.json'
    : 'migration-network-reconciliation-result.json';
  const target = path.join(trustedProofRoot,basename);
  const rootStat = lstatSync(trustedProofRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()
    || realpathSync(trustedProofRoot) !== trustedProofRoot
    || path.dirname(target) !== trustedProofRoot
    || lstatSync(target,{throwIfNoEntry:false})) throw new Error('blocked');
  let descriptor;
  try {
    descriptor = openSync(target,'wx',0o600);
    writeFileSync(descriptor,canonicalJson(normalized),{encoding:'utf8'});
    fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  return true;
}

const AUTHORITY_ISSUANCE_FILE_OPERATIONS = Object.freeze({
  openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync,
});

function trustedAuthorityIssuanceFileOperations(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('blocked');
  const keys = ['closeSync', 'fsyncSync', 'openSync', 'renameSync', 'unlinkSync', 'writeFileSync'];
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (JSON.stringify(Object.keys(descriptors).sort()) !== JSON.stringify(keys)) throw new Error('blocked');
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable
      || typeof descriptor.value !== 'function' || types.isProxy(descriptor.value)) throw new Error('blocked');
  }
  return value;
}

/** Persist the exact public descriptor and sanitized receipt as one committed
 * pair. The receipt is renamed last and is the only completion marker. */
export function writeB2AuthorityIssuanceMetadata(input, operations = AUTHORITY_ISSUANCE_FILE_OPERATIONS) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || types.isProxy(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new Error('blocked');
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (JSON.stringify(Object.keys(descriptors).sort())
      !== JSON.stringify(['descriptorJson', 'descriptorOutput', 'receiptJson', 'receiptOutput'])
    || Object.values(descriptors).some(descriptor => !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)) {
    throw new Error('blocked');
  }
  const descriptorOutput = descriptors.descriptorOutput.value;
  const receiptOutput = descriptors.receiptOutput.value;
  const descriptorJson = descriptors.descriptorJson.value;
  const receiptJson = descriptors.receiptJson.value;
  if (![descriptorOutput, receiptOutput].every(value => typeof value === 'string' && path.isAbsolute(value))
    || path.dirname(descriptorOutput) !== path.dirname(receiptOutput)
    || path.basename(descriptorOutput) !== 'nelyon-web-control-centers-b2-release-descriptor.json'
    || path.basename(receiptOutput) !== 'receipt.json'
    || ![descriptorJson, receiptJson].every(value => typeof value === 'string' && value.endsWith('\n')
      && Buffer.byteLength(value, 'utf8') >= 3 && Buffer.byteLength(value, 'utf8') <= 2 * 1024 * 1024
      && !value.includes('\0'))
    || lstatSync(descriptorOutput, { throwIfNoEntry: false })
    || lstatSync(receiptOutput, { throwIfNoEntry: false })) throw new Error('blocked');
  const parent = path.dirname(descriptorOutput);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || realpathSync(parent) !== parent) throw new Error('blocked');
  const fileOperations = trustedAuthorityIssuanceFileOperations(operations);
  const suffix = `.tmp-${process.pid}-${++authorityIssuanceMetadataSequence}`;
  const descriptorTemporary = `${descriptorOutput}${suffix}`;
  const receiptTemporary = `${receiptOutput}${suffix}`;
  let descriptorFile;
  let receiptFile;
  let descriptorFinal = false;
  let receiptFinal = false;
  let completed = false;
  let primaryError;
  try {
    descriptorFile = fileOperations.openSync(descriptorTemporary, 'wx', 0o600);
    receiptFile = fileOperations.openSync(receiptTemporary, 'wx', 0o600);
    fileOperations.writeFileSync(descriptorFile, descriptorJson, { encoding: 'utf8' });
    fileOperations.fsyncSync(descriptorFile);
    fileOperations.closeSync(descriptorFile); descriptorFile = undefined;
    fileOperations.writeFileSync(receiptFile, receiptJson, { encoding: 'utf8' });
    fileOperations.fsyncSync(receiptFile);
    fileOperations.closeSync(receiptFile); receiptFile = undefined;
    fileOperations.renameSync(descriptorTemporary, descriptorOutput); descriptorFinal = true;
    fileOperations.renameSync(receiptTemporary, receiptOutput); receiptFinal = true;
    if (process.platform !== 'win32') {
      const directory = fileOperations.openSync(parent, 'r');
      try { fileOperations.fsyncSync(directory); } finally { fileOperations.closeSync(directory); }
    }
    completed = true;
  } catch (error) {
    primaryError = error;
  }
  const cleanupErrors = [];
  const cleanup = operation => {
    try { operation(); } catch (error) { if (error?.code !== 'ENOENT') cleanupErrors.push(error); }
  };
  if (descriptorFile !== undefined) cleanup(() => fileOperations.closeSync(descriptorFile));
  if (receiptFile !== undefined) cleanup(() => fileOperations.closeSync(receiptFile));
  cleanup(() => fileOperations.unlinkSync(descriptorTemporary));
  cleanup(() => fileOperations.unlinkSync(receiptTemporary));
  if (!completed) {
    if (receiptFinal) cleanup(() => fileOperations.unlinkSync(receiptOutput));
    if (descriptorFinal) cleanup(() => fileOperations.unlinkSync(descriptorOutput));
  }
  if (primaryError) throw primaryError;
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
}

/** Persist the sanitized preissuance summary and observation as one committed
 * pair. Observation is renamed last and is the completion marker. */
export function writeB2AuthorityObservationMetadata(input, operations = AUTHORITY_ISSUANCE_FILE_OPERATIONS) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || types.isProxy(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new Error('blocked');
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (JSON.stringify(Object.keys(descriptors).sort())
      !== JSON.stringify(['observationJson', 'observationOutput', 'preissuanceJson', 'preissuanceOutput'])
    || Object.values(descriptors).some(descriptor => !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)) {
    throw new Error('blocked');
  }
  const observationOutput = descriptors.observationOutput.value;
  const preissuanceOutput = descriptors.preissuanceOutput.value;
  const observationJson = descriptors.observationJson.value;
  const preissuanceJson = descriptors.preissuanceJson.value;
  if (![observationOutput, preissuanceOutput].every(value => typeof value === 'string' && path.isAbsolute(value))
    || path.dirname(observationOutput) !== path.dirname(preissuanceOutput)
    || path.basename(observationOutput) !== 'observation.json'
    || path.basename(preissuanceOutput) !== 'preissuance.json'
    || ![observationJson, preissuanceJson].every(value => typeof value === 'string' && value.endsWith('\n')
      && Buffer.byteLength(value, 'utf8') >= 3 && Buffer.byteLength(value, 'utf8') <= 2 * 1024 * 1024
      && !value.includes('\0'))
    || lstatSync(observationOutput, { throwIfNoEntry: false })
    || lstatSync(preissuanceOutput, { throwIfNoEntry: false })) throw new Error('blocked');
  const parent = path.dirname(observationOutput);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || realpathSync(parent) !== parent) throw new Error('blocked');
  const fileOperations = trustedAuthorityIssuanceFileOperations(operations);
  const suffix = `.tmp-${process.pid}-${++authorityObservationMetadataSequence}`;
  const observationTemporary = `${observationOutput}${suffix}`;
  const preissuanceTemporary = `${preissuanceOutput}${suffix}`;
  let observationFile;
  let preissuanceFile;
  let observationFinal = false;
  let preissuanceFinal = false;
  let completed = false;
  let primaryError;
  try {
    preissuanceFile = fileOperations.openSync(preissuanceTemporary, 'wx', 0o600);
    observationFile = fileOperations.openSync(observationTemporary, 'wx', 0o600);
    fileOperations.writeFileSync(preissuanceFile, preissuanceJson, { encoding: 'utf8' });
    fileOperations.fsyncSync(preissuanceFile);
    fileOperations.closeSync(preissuanceFile); preissuanceFile = undefined;
    fileOperations.writeFileSync(observationFile, observationJson, { encoding: 'utf8' });
    fileOperations.fsyncSync(observationFile);
    fileOperations.closeSync(observationFile); observationFile = undefined;
    fileOperations.renameSync(preissuanceTemporary, preissuanceOutput); preissuanceFinal = true;
    fileOperations.renameSync(observationTemporary, observationOutput); observationFinal = true;
    if (process.platform !== 'win32') {
      const directory = fileOperations.openSync(parent, 'r');
      try { fileOperations.fsyncSync(directory); } finally { fileOperations.closeSync(directory); }
    }
    completed = true;
  } catch (error) {
    primaryError = error;
  }
  const cleanupErrors = [];
  const cleanup = operation => {
    try { operation(); } catch (error) { if (error?.code !== 'ENOENT') cleanupErrors.push(error); }
  };
  if (preissuanceFile !== undefined) cleanup(() => fileOperations.closeSync(preissuanceFile));
  if (observationFile !== undefined) cleanup(() => fileOperations.closeSync(observationFile));
  cleanup(() => fileOperations.unlinkSync(preissuanceTemporary));
  cleanup(() => fileOperations.unlinkSync(observationTemporary));
  if (!completed) {
    if (observationFinal) cleanup(() => fileOperations.unlinkSync(observationOutput));
    if (preissuanceFinal) cleanup(() => fileOperations.unlinkSync(preissuanceOutput));
  }
  if (primaryError) throw primaryError;
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
}

function writeR2AccessProbeReceipt(target, receiptJson,
  operations = AUTHORITY_ISSUANCE_FILE_OPERATIONS) {
  if (typeof target !== 'string' || !path.isAbsolute(target)
    || path.basename(target) !== 'r2-runtime-access.json'
    || typeof receiptJson !== 'string' || !receiptJson.endsWith('\n')
    || Buffer.byteLength(receiptJson, 'utf8') < 3
    || Buffer.byteLength(receiptJson, 'utf8') > 64 * 1024
    || receiptJson.includes('\0') || lstatSync(target, { throwIfNoEntry: false })) throw new Error('blocked');
  const parent = path.dirname(target);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || realpathSync(parent) !== parent) {
    throw new Error('blocked');
  }
  const fileOperations = trustedAuthorityIssuanceFileOperations(operations);
  const temporary = `${target}.tmp-${process.pid}-${++r2AccessProbeReceiptSequence}`;
  let descriptor;
  let completed = false;
  let primaryError;
  try {
    descriptor = fileOperations.openSync(temporary, 'wx', 0o600);
    fileOperations.writeFileSync(descriptor, receiptJson, { encoding: 'utf8' });
    fileOperations.fsyncSync(descriptor);
    fileOperations.closeSync(descriptor); descriptor = undefined;
    fileOperations.renameSync(temporary, target);
    if (process.platform !== 'win32') {
      const directory = fileOperations.openSync(parent, 'r');
      try { fileOperations.fsyncSync(directory); } finally { fileOperations.closeSync(directory); }
    }
    completed = true;
  } catch (error) {
    primaryError = error;
  } finally {
    if (descriptor !== undefined) {
      try { fileOperations.closeSync(descriptor); } catch { /* preserve primary failure */ }
    }
    try { fileOperations.unlinkSync(temporary); } catch (error) {
      if (error?.code !== 'ENOENT' && !primaryError) primaryError = error;
    }
    if (!completed) {
      try { fileOperations.unlinkSync(target); } catch (error) {
        if (error?.code !== 'ENOENT' && !primaryError) primaryError = error;
      }
    }
  }
  if (primaryError) throw primaryError;
  if (!completed) throw new Error('blocked');
}
const COMMON_FLAGS = Object.freeze({
  '--policy': 'policy',
  '--request': 'request',
  '--bundle': 'bundle',
  '--verification-output': 'verificationOutput',
});
const AUTHORITY_OBSERVE_FLAGS = Object.freeze({
  '--policy': 'policy',
  '--approved-sha': 'approvedSha',
  '--approved-tree': 'approvedTree',
  '--integration-base-sha': 'integrationBaseSha',
  '--preissuance-output': 'preissuanceOutput',
  '--verification-output': 'verificationOutput',
});
const AUTHORITY_ISSUE_FLAGS = Object.freeze({
  '--policy': 'policy',
  '--approved-sha': 'approvedSha',
  '--approved-tree': 'approvedTree',
  '--integration-base-sha': 'integrationBaseSha',
  '--observation-run': 'observationRun',
  '--observation-sha256': 'observationSha256',
  '--release-id': 'releaseId',
  '--approved-descriptor-output': 'approvedDescriptorOutput',
  '--verification-output': 'verificationOutput',
});
const R2_ACCESS_PROBE_FLAGS = Object.freeze({
  '--approved-sha': 'approvedSha',
  '--approved-tree': 'approvedTree',
  '--verification-output': 'verificationOutput',
});
const CHAIN_FLAGS = Object.freeze({ '--chain-run': 'chainRun', '--chain-artifacts': 'chainArtifacts',
  '--chain-release-bundle': 'chainReleaseBundle', '--chain-gate-evidence': 'chainGateEvidence',
  '--chain-recovery-evidence': 'chainRecoveryEvidence' });
const CHAIN_ACTIONS = new Set(['admin-recovery-authority-proof', 'revalidate-b2-admin-recovery', 'verify-b2-admin-recovery-gate', 'verify-admin-recovery-source', 'postcheck-admin-recovery',
  'verify-admin-recovery-cloudflare-prestate']);
const ACTION_ADDITIONAL_FLAGS = Object.freeze({
  'authority-proof': {},
  'dryrun-migrations': { '--current-gate':'currentGate', '--pre-snapshot':'preSnapshot', '--binary-path':'binaryPath', '--stage-output':'stageOutput' },
  'apply-migrations': { '--current-gate':'currentGate', '--pre-snapshot':'preSnapshot', '--binary-path':'binaryPath', '--stage-output':'stageOutput' },
  'deploy-functions': { '--current-gate':'currentGate', '--pre-snapshot':'preSnapshot', '--binary-path':'binaryPath', '--stage-output':'stageOutput' },
  'stage-b2-recovery-source': { '--recovery-source-run': 'recoverySourceRun' },
  'preflight-release': { '--compiler-sha256': 'compilerSha256', '--remote-evidence': 'remoteEvidence', '--stage-output': 'stageOutput' },
  'authorize-refresh': { '--policy-sha256': 'policySha256', '--compiler-sha256': 'compilerSha256',
    '--environment': 'environmentEvidence', '--branch-policies': 'branchPolicies', '--approvals': 'approvals',
    '--runs': 'runs', '--auto-deploy-expected': 'autoDeployExpected', '--stage-output': 'stageOutput' },
  revalidate: { '--compiler-sha256': 'compilerSha256', '--remote-evidence': 'remoteEvidence',
    '--stage-output': 'stageOutput' },
  'verify-gate': { '--policy-sha256': 'policySha256', '--compiler-sha256': 'compilerSha256',
    '--environment': 'environmentEvidence', '--branch-policies': 'branchPolicies', '--approvals': 'approvals',
    '--runs': 'runs', '--auto-deploy-expected': 'autoDeployExpected', '--stage-output': 'stageOutput' },
  'pre-snapshot': { '--snapshot-output': 'snapshotOutput' },
  'verify-pre-snapshot': { '--manifest': 'manifest', '--pre-snapshot': 'preSnapshot', '--stage-output': 'stageOutput' },
  'post-snapshot': { '--pre-snapshot': 'preSnapshot', '--snapshot-output': 'snapshotOutput' },
  postcheck: { '--manifest': 'manifest', '--pre-snapshot': 'preSnapshot', '--post-snapshot': 'postSnapshot',
    '--function-deployment-proof': 'functionDeploymentProof', '--stage-output': 'stageOutput' },
  'verify-recovery-source': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--stage-output': 'stageOutput' },
  'recovery-authority-proof': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence' },
  'revalidate-b2-recovery': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--compiler-sha256': 'compilerSha256', '--remote-evidence': 'remoteEvidence', '--stage-output': 'stageOutput' },
  'revalidate-b2-admin-recovery': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--admin-evidence': 'adminEvidence', '--compiler-sha256': 'compilerSha256',
    '--remote-evidence': 'remoteEvidence', '--stage-output': 'stageOutput' },
  'verify-b2-recovery-gate': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--policy-sha256': 'policySha256', '--compiler-sha256': 'compilerSha256', '--environment': 'environmentEvidence',
    '--branch-policies': 'branchPolicies', '--approvals': 'approvals', '--runs': 'runs',
    '--auto-deploy-expected': 'autoDeployExpected', '--revalidated': 'revalidated', '--stage-output': 'stageOutput' },
  'verify-b2-admin-recovery-gate': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence', '--admin-evidence': 'adminEvidence',
    '--policy-sha256': 'policySha256', '--compiler-sha256': 'compilerSha256', '--environment': 'environmentEvidence',
    '--branch-policies': 'branchPolicies', '--approvals': 'approvals', '--runs': 'runs',
    '--auto-deploy-expected': 'autoDeployExpected', '--revalidated': 'revalidated', '--stage-output': 'stageOutput' },
  'admin-recovery-authority-proof': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--admin-evidence': 'adminEvidence' },
  'recovery-snapshot': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--current-gate': 'currentGate', '--snapshot-output': 'snapshotOutput' },
  'postcheck-recovery': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--current-gate': 'currentGate', '--verified-source': 'verifiedSource',
    '--current-snapshot': 'currentSnapshot', '--stage-output': 'stageOutput' },
  'verify-admin-recovery-source': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--admin-evidence': 'adminEvidence', '--stage-output': 'stageOutput' },
  'verify-admin-recovery-postcheck-chain': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--postcheck-recovery-evidence': 'postcheckRecoveryEvidence', '--stage-output': 'stageOutput' },
  'postcheck-admin-recovery': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--admin-evidence': 'adminEvidence',
    '--current-gate': 'currentGate', '--verified-source': 'verifiedSource', '--current-snapshot': 'currentSnapshot',
    '--admin-manifest': 'adminManifest', '--build': 'build',
    '--stage-output': 'stageOutput' },
  'verify-admin-recovery-cloudflare-prestate': { '--recovery-source-run': 'recoverySourceRun', '--run': 'run',
    '--artifacts': 'artifacts', '--release-bundle': 'releaseBundle', '--gate-evidence': 'gateEvidence',
    '--admin-evidence': 'adminEvidence',
    '--verified-source': 'verifiedSource', '--previous': 'previous', '--routes': 'routes', '--stage-output': 'stageOutput' },
});
const KNOWN_CODES = new Set([
  'PRIVATE_AUTHORITY_PROVIDER_UNCONFIGURED',
  'PRIVATE_AUTHORITY_PROVIDER_INVALID',
  'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE',
  'RELEASE_AUTHORITY_CONTEXT_INVALID',
  'AUTHORITY_RECEIPT_MISMATCH',
  'PRIVATE_AUTHORITY_STAGE_INVALID',
  'PRIVATE_AUTHORITY_SOURCE_INVALID',
  'PRIVATE_AUTHORITY_STAGE_BLOCKED',
  'PRIVATE_AUTHORITY_OUTPUT_INVALID',
  'PRIVATE_AUTHORITY_CLEANUP_FAILED',
]);
const SUCCESS = Object.freeze({ schemaVersion: 1, result: 'VERIFIED', releaseReady: false });
const authorityIssuanceDiagnostics = new WeakMap();
const AUTHORITY_ISSUANCE_CATEGORIES = new Set([
  'OBSERVER_CONFIGURATION',
  'OBSERVATION_AUTHENTICATION',
  'AUTHORITY_PREPARATION',
  'PUBLIC_IDENTITY',
  'OWNER_APPROVAL',
  'PUBLISHER_CONFIGURATION',
  'AUTHORITY_BUILD_OR_RECEIPT',
  'DESCRIPTOR_MATERIALIZATION',
  'METADATA_WRITE',
]);

export function readAuthorityIssuanceDiagnostic(error) {
  return authorityIssuanceDiagnostics.get(error) ?? readB2AuthorityIssuanceDiagnostic(error);
}

function closedAuthorityIssuanceError(category) {
  if (!AUTHORITY_ISSUANCE_CATEGORIES.has(category)) throw new Error('invalid');
  const error = new Error('Private authority operation blocked');
  Object.defineProperty(error, 'code', { value: 'PRIVATE_AUTHORITY_STAGE_BLOCKED', enumerable: true });
  Object.defineProperty(error, 'stack', { value: 'Error: Private authority operation blocked' });
  authorityIssuanceDiagnostics.set(error, Object.freeze({ phase: 'AUTHORITY_ISSUANCE', category }));
  return Object.freeze(error);
}

async function authorityIssuanceBoundary(category, operation) {
  try { return await operation(); }
  catch (error) {
    if (readAuthorityIssuanceDiagnostic(error)) throw error;
    throw closedAuthorityIssuanceError(category);
  }
}

function arrayData(value) {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype
    || Object.getOwnPropertySymbols(value).length !== 0) throw new Error('invalid');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || Object.keys(descriptors).length !== length + 1) throw new Error('invalid');
  const result = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new Error('invalid');
    result.push(descriptor.value);
  }
  return result;
}

function text(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 4096
    || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('invalid');
  return value;
}

function parse(argv) {
  const values = arrayData(argv);
  if (values.length < 1 || !ACTIONS.has(values[0])) throw new Error('invalid');
  const requiredFlags = values[0] === 'authority-observe'
    ? AUTHORITY_OBSERVE_FLAGS
    : values[0] === 'authority-issue'
      ? AUTHORITY_ISSUE_FLAGS
      : values[0] === 'r2-access-probe'
        ? R2_ACCESS_PROBE_FLAGS
        : { ...COMMON_FLAGS, ...ACTION_ADDITIONAL_FLAGS[values[0]] };
  const flags = Object.freeze({ ...requiredFlags, ...(CHAIN_ACTIONS.has(values[0]) ? CHAIN_FLAGS : {}) });
  const required = Object.keys(requiredFlags);
  const parsed = new Map();
  for (let index = 1; index < values.length; index += 2) {
    const flag = values[index];
    const value = values[index + 1];
    if (typeof flag !== 'string' || !Object.hasOwn(flags, flag) || parsed.has(flag)
      || index + 1 >= values.length) throw new Error('invalid');
    parsed.set(flag, text(value));
  }
  if (required.some(flag => !parsed.has(flag))) throw new Error('invalid');
  if (Object.keys(CHAIN_FLAGS).some(flag => parsed.has(flag))
    && Object.keys(CHAIN_FLAGS).some(flag => !parsed.has(flag))) throw new Error('invalid');
  const inputs = {};
  for (const [flag, key] of Object.entries(flags)) {
    if (!['verificationOutput', 'approvedDescriptorOutput', 'preissuanceOutput'].includes(key) && parsed.has(flag)) {
      inputs[key] = parsed.get(flag);
    }
  }
  const invocation = {
    action: values[0],
    inputs: Object.freeze(inputs),
    verificationOutput: parsed.get('--verification-output'),
  };
  if (values[0] === 'authority-issue') {
    invocation.approvedDescriptorOutput = parsed.get('--approved-descriptor-output');
  }
  if (values[0] === 'authority-observe') invocation.preissuanceOutput = parsed.get('--preissuance-output');
  return Object.freeze(invocation);
}

function trustedHost(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('invalid');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors);
  if (keys.length !== 3 || ['execute', 'stdout', 'stderr'].some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error('invalid');
  }
  for (const key of keys) if (!Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable) throw new Error('invalid');
  const execute = descriptors.execute.value;
  const stdout = descriptors.stdout.value;
  const stderr = descriptors.stderr.value;
  if (typeof execute !== 'function' || types.isProxy(execute)) throw new Error('invalid');
  const sinks = [];
  for (const sink of [stdout, stderr]) {
    if (!sink || typeof sink !== 'object' || types.isProxy(sink)) throw new Error('invalid');
    let current = sink;
    let write;
    while (current && !write) {
      write = Object.getOwnPropertyDescriptor(current, 'write');
      current = Object.getPrototypeOf(current);
    }
    if (!write || !Object.hasOwn(write, 'value') || typeof write.value !== 'function' || types.isProxy(write.value)) throw new Error('invalid');
    sinks.push(Object.freeze({ write: write.value.bind(sink) }));
  }
  return { execute, stdout: sinks[0], stderr: sinks[1] };
}

function sanitizedCode(error) {
  try {
    if (types.isProxy(error) || !(error instanceof Error)) return 'PRIVATE_AUTHORITY_STAGE_BLOCKED';
    const descriptors = Object.getOwnPropertyDescriptors(error);
    const code = descriptors.code;
    const message = descriptors.message;
    const stack = descriptors.stack;
    if (!code || !message || !stack || !Object.hasOwn(code, 'value')
      || !Object.hasOwn(message, 'value') || !Object.hasOwn(stack, 'value')
      || !KNOWN_CODES.has(code.value)
      || message.value !== 'Private authority operation blocked'
      || stack.value !== 'Error: Private authority operation blocked') {
      return 'PRIVATE_AUTHORITY_STAGE_BLOCKED';
    }
    return code.value;
  } catch {
    return 'PRIVATE_AUTHORITY_STAGE_BLOCKED';
  }
}

function writeStatus(host, code, diagnostic) {
  const stdout = code === null
    ? '{"schemaVersion":1,"result":"VERIFIED","releaseReady":false}\n'
    : `${JSON.stringify({ schemaVersion: 1, result: 'BLOCKED', releaseReady: false, code,
      ...(diagnostic ? { diagnostic } : {}) })}\n`;
  try {
    host.stdout.write(stdout);
    if (code !== null) host.stderr.write(`DENY ${code}\n`);
  } catch {
    return false;
  }
  return true;
}

function isClosedSuccess(value) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Object.keys(descriptors);
    if (keys.length !== 3 || !['schemaVersion', 'result', 'releaseReady'].every(key => Object.hasOwn(descriptors, key))) {
      return false;
    }
    if (keys.some(key => !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) return false;
    return descriptors.schemaVersion.value === SUCCESS.schemaVersion
      && descriptors.result.value === SUCCESS.result
      && descriptors.releaseReady.value === SUCCESS.releaseReady;
  } catch {
    return false;
  }
}

function boundedRead(file, maximum) {
  let descriptor;
  try {
    descriptor = openSync(file, 'r');
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size < 1 || stat.size > maximum) throw new Error('blocked');
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (count < 1) throw new Error('blocked');
      offset += count;
    }
    const overflow = Buffer.allocUnsafe(1);
    if (readSync(descriptor, overflow, 0, 1, offset) !== 0) throw new Error('blocked');
    return bytes;
  } catch {
    throw new Error('blocked');
  } finally {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* closed fail-safe by caller */ }
    }
  }
}

function loadProductionPublicInputs(inputs, repositoryRoot) {
  const bundle = path.resolve(inputs.bundle);
  return Object.freeze({
    descriptorBytes: boundedRead(path.resolve(repositoryRoot,
      '.github/nelyon-web-control-centers-b2-release-descriptor.json'), 256 * 1024),
    manifestBytes: boundedRead(path.resolve(bundle, 'manifest.json'), 2 * 1024 * 1024),
    manifestDigestBytes: boundedRead(path.resolve(bundle, 'manifest.sha256'), 128),
    policyBytes: boundedRead(path.resolve(inputs.policy), 2 * 1024 * 1024),
    requestBytes: boundedRead(path.resolve(inputs.request), 256 * 1024),
  });
}

export function assertProductionInvocationIdentity(publicInputs, environment) {
  const request = jsonBytes(publicInputs.requestBytes);
  const expected = {
    runId: environmentText(environment, 'GITHUB_RUN_ID', /^[1-9][0-9]*$/u),
    runAttempt: Number(environmentText(environment, 'GITHUB_RUN_ATTEMPT', /^[1-9][0-9]*$/u)),
    approvedSha: environmentText(environment, 'NELYON_APPROVED_SHA', /^[0-9a-f]{40}$/u),
    repository: environmentText(environment, 'GITHUB_REPOSITORY', /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
    workflowRef: environmentText(environment, 'GITHUB_WORKFLOW_REF', /^.{1,1024}$/u),
  };
  if (String(request.runId) !== expected.runId || request.runAttempt !== expected.runAttempt
    || request.approvedSha !== expected.approvedSha || request.mainSha !== expected.approvedSha
    || request.repository !== expected.repository || request.workflowRef !== expected.workflowRef) throw new Error('blocked');
}

function closureEnvironment(environment) {
  const descriptor = Object.getOwnPropertyDescriptor(environment,
    'NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256');
  if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'string') {
    throw new Error('blocked');
  }
  return Object.freeze({ NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256: descriptor.value });
}

// Node's native process.env has an exotic prototype. Adapt only that exact
// object (or plain test inputs), after bootstrap; never weaken runtime intake.
export function copyProductionEnvironment(environment) {
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)
    || types.isProxy(environment)
    || (environment !== process.env && ![Object.prototype, null].includes(Object.getPrototypeOf(environment)))
    || Object.getOwnPropertySymbols(environment).length !== 0) throw new Error('blocked');
  const copy = Object.create(null);
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(environment))) {
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable || typeof descriptor.value !== 'string') {
      throw new Error('blocked');
    }
    copy[name] = descriptor.value;
  }
  return Object.freeze(copy);
}

function jsonBytes(bytes) {
  const value = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('blocked');
  return value;
}

function environmentText(environment, name, pattern) {
  const descriptor = Object.getOwnPropertyDescriptor(environment, name);
  if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable
    || typeof descriptor.value !== 'string' || !pattern.test(descriptor.value)) throw new Error('blocked');
  return descriptor.value;
}

export function adminRecoveryRequiresProtectedB2Runtime({ request, environment }) {
  if (request?.mode !== 'admin_recovery') return true;
  return environmentText(environment, 'NELYON_ADMIN_RECOVERY_B2_REQUIRED', /^(?:true|false)$/u) === 'true';
}

function safeRunnerPath(environment, value, existing) {
  const declaredRoot = path.resolve(environmentText(environment, 'RUNNER_TEMP', /^.{1,4096}$/u));
  let root;
  try { root = realpathSync(declaredRoot); } catch { throw new Error('blocked'); }
  const rootStat = lstatSync(root);
  if (root !== declaredRoot || rootStat.isSymbolicLink() || !rootStat.isDirectory()
    || typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('blocked');
  const target = path.resolve(value);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('blocked');
  }
  const parent = path.dirname(target);
  let actualParent;
  try { actualParent = realpathSync(parent); } catch { throw new Error('blocked'); }
  const parentStat = lstatSync(parent);
  if (actualParent !== parent || parentStat.isSymbolicLink() || !parentStat.isDirectory()) throw new Error('blocked');
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || realpathSync(target) !== target) throw new Error('blocked');
  } else if (stat) throw new Error('blocked');
  return target;
}

const safeStageOutput = (environment, value) => safeRunnerPath(environment, value, false);
const safeStageInput = (environment, value) => safeRunnerPath(environment, value, true);

async function deployedFunctionRows(environment, fetchImpl) {
  const token = environmentText(environment, 'SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u);
  const response = await fetchImpl('https://api.supabase.com/v1/projects/aewwdlvbwpczqyvkwvvj/functions', {
    method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response?.ok) throw new Error('blocked');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 2 || bytes.length > 2 * 1024 * 1024) throw new Error('blocked');
  const rows = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(rows) || rows.length > 500) throw new Error('blocked');
  return rows;
}

function createProtectedB2FunctionExecutor({ binary, repositoryRoot, projectRef, token, home, execute }) {
  return specification => new Promise((resolve, reject) => {
    const s = specification;
    if (s?.executable !== binary || s.cwd !== repositoryRoot || s.shell !== false
      || s.timeoutMs !== 120_000 || s.maxBuffer !== 1_048_576 || !Array.isArray(s.args) || s.args.length !== 6
      || s.args[0] !== 'functions' || s.args[1] !== 'deploy' || typeof s.args[2] !== 'string'
      || s.args[3] !== '--project-ref' || s.args[4] !== projectRef || s.args[5] !== '--use-api'
      || Object.keys(s.env ?? {}).join(',') !== 'SUPABASE_ACCESS_TOKEN' || s.env.SUPABASE_ACCESS_TOKEN !== token) {
      reject(new Error('blocked'));
      return;
    }
    execute(binary, s.args, { cwd: repositoryRoot, env: { SUPABASE_ACCESS_TOKEN: token,
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, DO_NOT_TRACK: '1',
      SUPABASE_NO_UPDATE_NOTIFIER: '1', SUPABASE_TELEMETRY_DISABLED: '1' },
    shell: false, windowsHide: true, timeout: 120_000, maxBuffer: 1_048_576, encoding: 'utf8' },
    error => error ? reject(new Error('blocked')) : resolve({ exitCode: 0 }));
  });
}

function inventoryFromRows(rows, capturedAt) {
  const names = rows.map(row => row?.name ?? row?.slug);
  if (names.some(name => typeof name !== 'string') || new Set(names).size !== names.length) throw new Error('blocked');
  return Object.freeze({ schemaVersion: 1, complete: true, capturedAt, names: [...names].sort() });
}

function readReviewedFile(repositoryRoot, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.includes('\\') || relativePath.startsWith('/')
    || relativePath.split('/').includes('..')) throw new Error('blocked');
  return boundedRead(path.resolve(repositoryRoot, relativePath), 4 * 1024 * 1024);
}

function currentSourceParity({ authorityContext, descriptorBytes, manifest, repositoryRoot, functionRows, capturedAt, integratedSource }) {
  const contracts = manifest.resources?.function_contracts;
  const expected = authorityContext.descriptor.contract.functions;
  if (!Array.isArray(contracts) || !Array.isArray(expected)) throw new Error('blocked');
  const filePaths = new Set([authorityContext.descriptor.contract.productive_changes?.at(-1)?.path]);
  for (const contract of contracts) for (const file of contract.source_files ?? []) filePaths.add(file.path);
  if (filePaths.has(undefined)) throw new Error('blocked');
  const config = parseFunctionConfig(readReviewedFile(repositoryRoot, 'supabase/config.toml').toString('utf8'));
  const reviewedTree = createTrustedB2ReviewedTree({ approvedSha: manifest.identity.approved_sha,
    files: [...filePaths].sort().map(file => ({ path: file, bytes: readReviewedFile(repositoryRoot, file) })),
    functionConfigs: expected.map(item => ({ name: item.name, config: config[item.name] })) });
  const deployedFunctionInventory = createTrustedB2DeployedFunctionInventory({ capturedAt,
    functions: expected.map(item => {
      const row = functionRows.find(candidate => (candidate.name ?? candidate.slug) === item.name);
      const deployedSha256 = row?.ezbr_sha256 ?? row?.source_sha256;
      if (typeof deployedSha256 !== 'string') throw new Error('blocked');
      return { name: item.name, deployedSha256 };
    }) });
  return compileB2SourceParity({ authorityContext, manifest, descriptorBytes, reviewedTree,
    deployedFunctionInventory, capturedAt, ...(integratedSource ? { integratedSource } : {}) });
}

async function historicalGitFile({ environment, fetchImpl, sourceSha, relativePath }) {
  if (typeof sourceSha !== 'string' || !/^[0-9a-f]{40}$/u.test(sourceSha)
    || typeof relativePath !== 'string' || relativePath.includes('\\') || relativePath.startsWith('/')
    || relativePath.split('/').includes('..')) throw new Error('blocked');
  const token = environmentText(environment, 'GITHUB_TOKEN', /^[\x21-\x7e]{1,512}$/u);
  const encoded = relativePath.split('/').map(encodeURIComponent).join('/');
  const response = await fetchImpl(`https://api.github.com/repos/andressan101989/ClipDAG-9bh0w4-26004-20260525/contents/${encoded}?ref=${sourceSha}`, {
    method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response?.ok) throw new Error('blocked');
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length < 2 || body.length > 6 * 1024 * 1024) throw new Error('blocked');
  const value = JSON.parse(body.toString('utf8'));
  if (value?.path !== relativePath || value.type !== 'file' || value.encoding !== 'base64'
    || !Number.isSafeInteger(value.size) || value.size < 1 || value.size > 4 * 1024 * 1024
    || typeof value.content !== 'string' || typeof value.sha !== 'string' || !/^[0-9a-f]{40}$/u.test(value.sha)) {
    throw new Error('blocked');
  }
  const compact = value.content.replaceAll('\n', '');
  const bytes = Buffer.from(compact, 'base64');
  const blob = createHash('sha1').update(Buffer.from(`blob ${bytes.length}\0`, 'utf8')).update(bytes).digest('hex');
  if (bytes.length !== value.size || bytes.toString('base64') !== compact || blob !== value.sha) throw new Error('blocked');
  return bytes;
}

async function historicalSourceParity({ authorityContext, recoveryRuntime, environment, fetchImpl, capturedAt }) {
  const { manifest, edgeFunctions } = b2HistoricalSnapshotBinding({
    verifiedSource: recoveryRuntime.verifiedSource, authorityContext,
  });
  const sourceSha = manifest.identity.approved_sha;
  const contracts = manifest.resources?.function_contracts;
  const expected = authorityContext.descriptor.contract.functions;
  if (!Array.isArray(contracts) || !Array.isArray(expected)) throw new Error('blocked');
  const filePaths = new Set([authorityContext.descriptor.contract.productive_changes?.at(-1)?.path]);
  for (const contract of contracts) for (const file of contract.source_files ?? []) filePaths.add(file.path);
  if (filePaths.has(undefined)) throw new Error('blocked');
  const files = [];
  for (const file of [...filePaths].sort()) files.push({ path: file,
    bytes: await historicalGitFile({ environment, fetchImpl, sourceSha, relativePath: file }) });
  const configBytes = await historicalGitFile({ environment, fetchImpl, sourceSha, relativePath: 'supabase/config.toml' });
  const config = parseFunctionConfig(configBytes.toString('utf8'));
  const reviewedTree = createTrustedB2ReviewedTree({ approvedSha: sourceSha, files,
    functionConfigs: expected.map(item => ({ name: item.name, config: config[item.name] })) });
  const deployedFunctionInventory = createTrustedB2DeployedFunctionInventory({ capturedAt,
    functions: edgeFunctions.map(row => ({ name: row.slug, deployedSha256: row.ezbr_sha256 })) });
  return compileB2SourceParity({ authorityContext, manifest,
    integratedSource: verifyB2HistoricalIntegratedSource(recoveryRuntime),
    descriptorBytes: readTrustedB2HistoricalDescriptorBytes(recoveryRuntime.historicalRuntimeClosure,
      recoveryRuntime.recoveryProvenance),
    reviewedTree, deployedFunctionInventory, capturedAt });
}

function releaseArgs(action, inputs) {
  const common = ['--policy', inputs.policy, '--request', inputs.request];
  const manifest = path.resolve(inputs.bundle, 'manifest.json');
  switch (action) {
    case 'preflight-release':
    case 'revalidate': return [action, ...common, '--bundle', inputs.bundle,
      '--compiler-sha256', inputs.compilerSha256, '--remote-evidence', inputs.remoteEvidence,
      '--output', inputs.stageOutput];
    case 'revalidate-b2-recovery': return ['revalidate-b2-recovery', ...common, '--bundle', inputs.bundle,
      '--compiler-sha256', inputs.compilerSha256, '--remote-evidence', inputs.remoteEvidence, '--output', inputs.stageOutput];
    case 'revalidate-b2-admin-recovery': return ['revalidate-b2-admin-recovery', ...common, '--bundle', inputs.bundle,
      '--compiler-sha256', inputs.compilerSha256, '--remote-evidence', inputs.remoteEvidence, '--output', inputs.stageOutput];
    case 'verify-b2-recovery-gate': return ['verify-b2-recovery-gate', ...common, '--bundle', inputs.bundle,
      '--policy-sha256', inputs.policySha256, '--compiler-sha256', inputs.compilerSha256,
      '--environment', inputs.environmentEvidence, '--branch-policies', inputs.branchPolicies, '--approvals', inputs.approvals,
      '--runs', inputs.runs, '--auto-deploy-expected', inputs.autoDeployExpected, '--revalidated', inputs.revalidated,
      '--output', inputs.stageOutput];
    case 'verify-b2-admin-recovery-gate': return ['verify-b2-admin-recovery-gate', ...common, '--bundle', inputs.bundle,
      '--policy-sha256', inputs.policySha256, '--compiler-sha256', inputs.compilerSha256,
      '--environment', inputs.environmentEvidence, '--branch-policies', inputs.branchPolicies, '--approvals', inputs.approvals,
      '--runs', inputs.runs, '--auto-deploy-expected', inputs.autoDeployExpected, '--revalidated', inputs.revalidated,
      '--output', inputs.stageOutput];
    case 'authorize-refresh':
    case 'verify-gate': return [action, ...common, '--bundle', inputs.bundle,
      '--policy-sha256', inputs.policySha256, '--compiler-sha256', inputs.compilerSha256,
      '--environment', inputs.environmentEvidence, '--branch-policies', inputs.branchPolicies,
      '--approvals', inputs.approvals, '--runs', inputs.runs, '--auto-deploy-expected', inputs.autoDeployExpected,
      '--output', inputs.stageOutput];
    case 'verify-pre-snapshot': return ['verify-pre-snapshot', ...common, '--manifest', inputs.manifest,
      '--pre-snapshot', inputs.preSnapshot, '--output', inputs.stageOutput];
    case 'postcheck': return ['postcheck', ...common, '--manifest', inputs.manifest,
      '--pre-snapshot', inputs.preSnapshot, '--post-snapshot', inputs.postSnapshot,
      '--function-deployment-proof', inputs.functionDeploymentProof, '--output', inputs.stageOutput];
    case 'verify-recovery-source': return ['verify-recovery-source', '--policy', inputs.policy,
      '--recovery-source-run', inputs.recoverySourceRun, '--run', inputs.run, '--artifacts', inputs.artifacts,
      '--release-bundle', inputs.releaseBundle, '--gate-evidence', inputs.gateEvidence, '--output', inputs.stageOutput];
    case 'postcheck-recovery': return ['postcheck-recovery', ...common, '--recovery-manifest', manifest,
      '--verified-source', inputs.verifiedSource, '--current-snapshot', inputs.currentSnapshot,
      '--output', inputs.stageOutput];
    case 'verify-admin-recovery-postcheck-chain': return ['verify-admin-recovery-postcheck-chain',
      ...common, '--recovery-manifest', manifest, '--run', inputs.run, '--artifacts', inputs.artifacts,
      '--release-bundle', inputs.releaseBundle, '--gate-evidence', inputs.gateEvidence,
      '--postcheck-recovery-evidence', inputs.postcheckRecoveryEvidence, '--output', inputs.stageOutput];
    case 'verify-admin-recovery-source': return ['verify-admin-recovery-source', ...common,
      '--recovery-manifest', manifest, '--run', inputs.run, '--artifacts', inputs.artifacts,
      '--release-bundle', inputs.releaseBundle, '--gate-evidence', inputs.gateEvidence,
      '--admin-evidence', inputs.adminEvidence, '--output', inputs.stageOutput];
    case 'postcheck-admin-recovery': return ['postcheck-admin-recovery', ...common,
      '--recovery-manifest', manifest, '--verified-source', inputs.verifiedSource,
      '--current-snapshot', inputs.currentSnapshot, '--admin-manifest', inputs.adminManifest,
      '--build', inputs.build, '--output', inputs.stageOutput];
    case 'verify-admin-recovery-cloudflare-prestate': return ['verify-admin-recovery-cloudflare-prestate',
      '--verified-source', inputs.verifiedSource, '--previous', inputs.previous, '--routes', inputs.routes,
      '--output', inputs.stageOutput];
    default: throw new Error('blocked');
  }
}

function recoveryRuntimeWithCurrentGate(recoveryRuntime, environment, inputs) {
  if (!recoveryRuntime || !inputs.currentGate) return recoveryRuntime;
  return Object.freeze({ ...recoveryRuntime,
    currentGate: JSON.parse(boundedRead(safeStageInput(environment, inputs.currentGate), 2 * 1024 * 1024).toString('utf8')) });
}

function authenticateAdminChain({ inputs, recoveryRuntime, policy, environment, request, manifest, repositoryRoot, authorityContext }) {
  const keys = ['chainRun', 'chainArtifacts', 'chainReleaseBundle', 'chainGateEvidence', 'chainRecoveryEvidence'];
  const present = keys.filter(key => Object.hasOwn(inputs, key));
  if (!recoveryRuntime?.chainProvenance && present.length === 0) {
    return null;
  }
  if (present.length !== keys.length) throw new Error('blocked');
  return verifyAdminRecoveryPostcheckChainProvenance({ policy,
    policySha256: environmentText(environment, 'NELYON_RELEASE_POLICY_SHA256', /^[0-9a-f]{64}$/u),
    recoveryRequest: request, recoveryManifest: manifest,
    run: jsonBytes(boundedRead(inputs.chainRun, 2 * 1024 * 1024)),
    artifacts: JSON.parse(boundedRead(inputs.chainArtifacts, 2 * 1024 * 1024).toString('utf8')),
    releaseBundle: { directory: path.resolve(inputs.chainReleaseBundle) },
    gateEvidence: { directory: path.resolve(inputs.chainGateEvidence) },
    recoveryEvidence: { directory: path.resolve(inputs.chainRecoveryEvidence) },
    adapterSourceSha256: createHash('sha256').update(readFileSync(path.resolve(repositoryRoot,
      'scripts/nelyon-production-snapshot-adapter.mjs'))).digest('hex'),
    ...(recoveryRuntime ? { authorityContext, verifiedB2Source: recoveryRuntime.verifiedSource,
      chainProvenance: recoveryRuntime.chainProvenance } : {}) });
}

function authenticateAdminSource({ inputs, recoveryRuntime, policy, request, manifest, authorityContext, chain }) {
  return verifyAdminRecoverySourceProvenance({ policy, recoveryRequest: request,
    recoveryManifest: manifest, run: jsonBytes(boundedRead(inputs.run, 2 * 1024 * 1024)),
    artifacts: JSON.parse(boundedRead(inputs.artifacts, 2 * 1024 * 1024).toString('utf8')),
    releaseBundle: { directory: path.resolve(inputs.releaseBundle) },
    gateEvidence: { directory: path.resolve(inputs.gateEvidence) },
    adminEvidence: { directory: path.resolve(inputs.adminEvidence) },
    ...(recoveryRuntime ? { authorityContext, verifiedB2Source: recoveryRuntime.verifiedSource } : {}),
    postcheckRecoveryChain: chain });
}

// Trusted in-process controller factory. Its arguments are never populated by
// argv/JSON; the executable constructs them only after closure and public-bundle
// authentication. The export exists so the offline production-graph contract
// can exercise the same controller with fixed fake transports.
export function createPrivateAuthorityProductionHost({ publicInputs, environment, fetchImpl, repositoryRoot, recoveryRuntime, integratedSource, migrationExecFileImpl = execFile, clock = () => new Date().toISOString() }) {
  return Object.freeze({
    async loadPublicInputs() {
      return publicInputs;
    },
    async dispatch({ action, inputs, authorityContext, receipt, manifest, now }) {
      if (manifest?.resources?.web_control_centers_b2_transition) {
        verifyB2DatabaseSourcePreflight({ authorityContext, manifest, descriptorBytes: publicInputs.descriptorBytes,
          ...(integratedSource ? { integratedSource } : {}),
          migrationBytes: readReviewedFile(repositoryRoot, authorityContext.descriptor.contract.productive_changes.at(-1).path) });
      }
      if (action === 'authority-proof') {
        verifyB2VaultEdgeParity(authorityContext, now);
        return receipt;
      }
      const policy = jsonBytes(publicInputs.policyBytes);
      const request = jsonBytes(publicInputs.requestBytes);
      const protectedB2Admin = adminRecoveryRequiresProtectedB2Runtime({ request, environment });
      const historicalAuthorityContext = protectedB2Admin ? authorityContext : undefined;
      if (action === 'recovery-authority-proof') {
        if (!recoveryRuntime || inputs.recoverySourceRun !== String(request.recoverySourceRunId)) throw new Error('blocked');
        return verifyPendingB2RecoveryAuthority({ request, policy, policyBytes: publicInputs.policyBytes, manifest,
          verifiedSource: recoveryRuntime.verifiedSource, authorityContext });
      }
      if (action === 'admin-recovery-authority-proof') {
        if (!protectedB2Admin || !recoveryRuntime || request.mode !== 'admin_recovery'
          || inputs.recoverySourceRun !== String(request.recoverySourceRunId)
          || manifest.result !== 'NO PRODUCTIVE CHANGES' || canonicalJson(manifest.blockers) !== canonicalJson([])
          || manifest.delta?.productive_change_count !== 0) throw new Error('blocked');
        validatePolicy(policy);
        const chain = authenticateAdminChain({ inputs, recoveryRuntime, policy, environment, request, manifest,
          repositoryRoot, authorityContext: historicalAuthorityContext });
        authenticateAdminSource({ inputs, recoveryRuntime, policy, request, manifest,
          authorityContext: historicalAuthorityContext, chain });
        return receipt;
      }
      if (['dryrun-migrations', 'apply-migrations', 'deploy-functions'].includes(action)) {
        // All inputs are authenticated controller state or protected step paths.
        // No JSON flag can supply source provenance, TLS policy, a binary pin or a clock.
        if (request.mode !== 'release' || typeof clock !== 'function' || typeof migrationExecFileImpl !== 'function') throw new Error('blocked');
        const binarySha256 = environmentText(environment, 'NELYON_SUPABASE_CLI_SHA256', /^[0-9a-f]{64}$/u);
        if (!path.isAbsolute(inputs.binaryPath)) throw new Error('blocked');
        const output = safeStageOutput(environment, inputs.stageOutput);
        const currentGate = jsonBytes(boundedRead(safeStageInput(environment, inputs.currentGate), 2 * 1024 * 1024));
        const pre = jsonBytes(boundedRead(safeStageInput(environment, inputs.preSnapshot), 16 * 1024 * 1024));
        verifyProductionPreSnapshot({pre, policy, request, manifest, authorityContext,
          adapterSourceSha256:manifest.compiler.snapshot_adapter_sha256, requestedAt:clock()});
        const files = readApprovedMigrationFiles({repositoryRoot, approvedSha:manifest.identity.approved_sha});
        const parent = realpathSync(environmentText(environment, 'RUNNER_TEMP', /^.{1,4096}$/u));
        const trustedProofRoot=path.join(parent,'nelyon-private-authority-public');
        if(path.dirname(output)!==trustedProofRoot) throw new Error('blocked');
        if(action==='deploy-functions'){
          const binary=realpathSync(inputs.binaryPath),stat=lstatSync(binary);
          if(binary!==inputs.binaryPath||!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1
            ||stat.size<1||stat.size>128*1024*1024||sha256Hex(readFileSync(binary))!==binarySha256)throw new Error('blocked');
          const capturedAt=clock();
          const currentRows=await deployedFunctionRows(environment,fetchImpl);
          const inventory=inventoryFromRows(currentRows,capturedAt);
          const recoveryFunctionProof=recoveryRuntime
            ? readTrustedB2RecoveryFunctionDeploymentProof(recoveryRuntime.recoveryProvenance)
            : null;
          const guardedClock=()=>{const at=clock();verifyB2ProtectedAuthority({manifest,authorityContext,inventory,requestedAt:at,
            ...(recoveryFunctionProof?{functionDeploymentProof:recoveryFunctionProof,functionRows:currentRows}:{})});
            verifyProductionPreSnapshot({pre,policy,request,manifest,authorityContext,
              adapterSourceSha256:manifest.compiler.snapshot_adapter_sha256,requestedAt:at});return at;};
          guardedClock();
          const operation={request,manifest,policy,authorityContext,currentGate,backup:pre.backup,repositoryRoot,
            trustedProofRoot,proofPath:path.join(trustedProofRoot,'protected-stage-proofs.json')};
          const functionProofPath=path.join(trustedProofRoot,'function-deployment-proof.json');
          const approvedFunctionNames=new Set(manifest.resources.web_control_centers_b2_transition.contract.functions.map(row=>row.name));
          const approvedFunctionRows=()=>deployedFunctionRows(environment,fetchImpl)
            .then(rows=>rows.filter(row=>approvedFunctionNames.has(row.slug??row.name)));
          const home=realpathSync(environmentText(environment,'RUNNER_TEMP',/^.{1,4096}$/u));
          const token=environmentText(environment,'SUPABASE_ACCESS_TOKEN',/^[\x21-\x7e]{1,2048}$/u);
          const execute = createProtectedB2FunctionExecutor({ binary, repositoryRoot,
            projectRef: policy.supabase.project_ref, token, home, execute: migrationExecFileImpl });
          const result=await runB2ProtectedFunctions({operation,now:guardedClock,connection:{projectRef:policy.supabase.project_ref,
            binaryPath:binary,repositoryRoot,token,execute,
            initialFunctionProof:recoveryFunctionProof,
            readFunctionRows:approvedFunctionRows,
            recordFunctionAttempt:proof=>writeFunctionProofCheckpoint(functionProofPath,proof),
            verifyFunction:functionName=>verifyFunctionContractAtRepository({manifest,functionName,repositoryRoot}),
            verifyRecoveredFunction:async (checkpoint, inventoryRow)=>{
              verifyFunctionContractAtRepository({manifest,functionName:checkpoint.name,repositoryRoot});
              const contract=manifest.resources.function_contracts.find(item=>item.name===checkpoint.name);
              const recovered=await captureReviewedB2FunctionReadback({
                contract, inventoryRow, token, fetchImpl, readArchive:readB2EdgeArchive,
                projectRef:policy.supabase.project_ref, expectedVersion:(checkpoint.before?.version??0)+1,
              });
              if(recovered.providerPackageSha256!==checkpoint.after.provider_package_sha256)throw new Error('blocked');
            }}});
          const proofBytes=Buffer.from(canonicalB2FunctionDeploymentProof(result.proof));
          writeFileSync(output,canonicalJson({schema_version:1,result:'FUNCTIONS_EXECUTED',manifest_sha256:sha256Hex(canonicalJson(manifest)),
            complete:result.complete,count:result.count,function_deployment_proof_sha256:sha256Hex(proofBytes)}),{encoding:'utf8',flag:'wx'});
          return receipt;
        }
        const workspace = createHermeticMigrationWorkspace({parent, binaryPath:inputs.binaryPath, binarySha256, files});
        try {
          const capturedAt = clock();
          const currentRows = await deployedFunctionRows(environment, fetchImpl);
          const inventory = inventoryFromRows(currentRows,capturedAt);
          const guardedClock = () => {
            const at=clock();
            verifyB2ProtectedAuthority({manifest,authorityContext,inventory,requestedAt:at});
            verifyProductionPreSnapshot({pre,policy,request,manifest,authorityContext,
              adapterSourceSha256:manifest.compiler.snapshot_adapter_sha256,requestedAt:at});
            return at;
          };
          guardedClock();
          const operation = {request,manifest,policy,authorityContext,currentGate,backup:pre.backup,repositoryRoot,
            trustedProofRoot,proofPath:path.join(trustedProofRoot,'protected-stage-proofs.json')};
          const connection = {phase:action === 'apply-migrations' ? 'apply' : 'dry-run',workspace,
            projectRef:policy.supabase.project_ref,host:'db.aewwdlvbwpczqyvkwvvj.supabase.co',
            token:environmentText(environment,'SUPABASE_ACCESS_TOKEN',/^[\x21-\x7e]{1,2048}$/u),
            request:createB2HttpAdapter({fetchImpl}),execute:createB2Executor({workspace,execFileImpl:migrationExecFileImpl}),
            recordNetworkReconciliation:evidence=>{
              if(action!=='dryrun-migrations')throw new Error('blocked');
              return writeMigrationNetworkReconciliationEvidence(trustedProofRoot,evidence);
            },
            ...(action==='apply-migrations'?{recordConnectionDiagnostic:evidence=>
              writeB2MigrationConnectionDiagnostic({trustedProofRoot,evidence})}:{})};
          const result = await (action === 'apply-migrations' ? runB2ProtectedMigration : runB2ProtectedDryRun)({operation,connection,now:guardedClock});
          const evidence = action === 'apply-migrations'
            ? {schema_version:1,result:'MIGRATIONS_EXECUTED',manifest_sha256:sha256Hex(canonicalJson(manifest)),complete:result.complete}
            : result;
          writeFileSync(output,canonicalJson(evidence),{encoding:'utf8',flag:'wx'});
          return receipt;
        } finally {
          removeHermeticMigrationWorkspace(workspace, parent);
        }
      }
      const offlineAuthorization = ['preflight-release', 'authorize-refresh'].includes(action);
      if (offlineAuthorization && (request.mode !== 'release' || Object.hasOwn(environment, 'SUPABASE_ACCESS_TOKEN'))) throw new Error('blocked');
      const readOnlyProofMode = request.mode === 'gate_proof';
      const rows = ['preflight-release', 'authorize-refresh', 'revalidate-b2-recovery', 'revalidate-b2-admin-recovery',
        'verify-b2-recovery-gate', 'verify-b2-admin-recovery-gate', 'recovery-snapshot'].includes(action)
        || (readOnlyProofMode && ['revalidate', 'verify-gate'].includes(action))
        ? [] : await deployedFunctionRows(environment, fetchImpl);
      const inventory = inventoryFromRows(rows, now);
      if (['preflight-release', 'authorize-refresh', 'revalidate', 'revalidate-b2-recovery', 'revalidate-b2-admin-recovery', 'verify-b2-recovery-gate', 'verify-b2-admin-recovery-gate', 'verify-gate', 'verify-pre-snapshot', 'postcheck', 'verify-recovery-source',
        'postcheck-recovery', 'verify-admin-recovery-source', 'verify-admin-recovery-postcheck-chain',
        'postcheck-admin-recovery', 'verify-admin-recovery-cloudflare-prestate'].includes(action)) {
        if (inputs.stageOutput) safeStageOutput(environment, inputs.stageOutput);
        if (action === 'postcheck') safeStageInput(environment, inputs.functionDeploymentProof);
        if (['verify-b2-recovery-gate', 'verify-b2-admin-recovery-gate'].includes(action)) safeStageInput(environment, inputs.revalidated);
        if (['revalidate-b2-admin-recovery', 'verify-b2-admin-recovery-gate'].includes(action) && !protectedB2Admin) {
          throw new Error('blocked');
        }
        let runtimeAuthority = recoveryRuntimeWithCurrentGate(recoveryRuntime, environment, inputs);
        let authenticatedChain = null;
        if (['revalidate-b2-admin-recovery', 'verify-b2-admin-recovery-gate', 'verify-admin-recovery-source', 'postcheck-admin-recovery', 'verify-admin-recovery-cloudflare-prestate'].includes(action)) {
          validatePolicy(policy);
          authenticatedChain = authenticateAdminChain({ inputs, recoveryRuntime, policy, environment, request,
            manifest, repositoryRoot, authorityContext: historicalAuthorityContext });
          if (authenticatedChain) runtimeAuthority = Object.freeze({ ...(runtimeAuthority ?? {}), postcheckRecoveryChain: authenticatedChain });
        }
        if (['revalidate-b2-admin-recovery', 'verify-b2-admin-recovery-gate'].includes(action)) {
          const adminVerifiedSource = authenticateAdminSource({ inputs, recoveryRuntime, policy, request, manifest,
            authorityContext: historicalAuthorityContext, chain: authenticatedChain });
          runtimeAuthority = Object.freeze({ ...runtimeAuthority, adminVerifiedSource,
            ...(action === 'verify-b2-admin-recovery-gate' ? { operationSecrets: {
              SUPABASE_ACCESS_TOKEN: environmentText(environment, 'SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u),
            } } : {}) });
        }
        if (['postcheck-admin-recovery', 'verify-admin-recovery-cloudflare-prestate'].includes(action)) {
          if (protectedB2Admin && !recoveryRuntime) throw new Error('blocked');
          validatePolicy(policy);
          const authenticated = authenticateAdminSource({ inputs, recoveryRuntime, policy, request, manifest,
            authorityContext: historicalAuthorityContext, chain: authenticatedChain });
          const staged = JSON.parse(boundedRead(safeStageInput(environment, inputs.verifiedSource), 2 * 1024 * 1024).toString('utf8'));
          if (canonicalJson(staged) !== canonicalJson(authenticated)) throw new Error('blocked');
          if (protectedB2Admin) runtimeAuthority = Object.freeze({ ...runtimeAuthority, verifiedSource: authenticated });
        }
        const quiet = Object.freeze({ write: () => true });
        const runtimeOptions = Object.freeze({ now: () => now, stdout: quiet, stderr: quiet });
        const status = await runReleaseCli(releaseArgs(action, inputs), offlineAuthorization ? authorityContext : historicalAuthorityContext, inventory,
          runtimeAuthority, runtimeOptions);
        if (status !== 0) throw new Error('blocked');
        return receipt;
      }
      const token = environmentText(environment, 'SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u);
      const adapterSourceSha256 = manifest.compiler?.snapshot_adapter_sha256;
      const common = { policy, request, manifest, token, fetchImpl, observedAt: now,
        requestedAt: now, adapterSourceSha256, authorityContext };
      if (action === 'pre-snapshot') {
        const output = safeStageOutput(environment, inputs.snapshotOutput);
        const pre = await captureProductionSnapshot({ ...common, phase: 'pre' });
        const result = verifyProductionPreSnapshot({ ...common, phase: 'pre', pre });
        writeFileSync(output, `${JSON.stringify(pre)}\n`, { encoding: 'utf8', flag: 'wx' });
        return result;
      }
      if (action === 'post-snapshot') {
        const output = safeStageOutput(environment, inputs.snapshotOutput);
        const pre = JSON.parse(boundedRead(safeStageInput(environment, inputs.preSnapshot),
          16 * 1024 * 1024).toString('utf8'));
        const sourceParity = currentSourceParity({ authorityContext, descriptorBytes: publicInputs.descriptorBytes,
          manifest, repositoryRoot, functionRows: rows, capturedAt: now, integratedSource });
        const post = await captureProductionSnapshot({ ...common, phase: 'post', sourceParity });
        const proofPath=path.join(realpathSync(environmentText(environment,'RUNNER_TEMP',/^.{1,4096}$/u)),
          'nelyon-private-authority-public','function-deployment-proof.json');
        const functionDeploymentProof=jsonBytes(boundedRead(proofPath,2*1024*1024));
        verifyProductionSnapshotPair({ ...common, pre, post, functionDeploymentProof });
        writeFileSync(output, `${JSON.stringify(post)}\n`, { encoding: 'utf8', flag: 'wx' });
        return post.authority_verification;
      }
      if (action === 'recovery-snapshot') {
        if (!recoveryRuntime) throw new Error('blocked');
        const output = safeStageOutput(environment, inputs.snapshotOutput);
        const currentGate = JSON.parse(boundedRead(safeStageInput(environment, inputs.currentGate),
          2 * 1024 * 1024).toString('utf8'));
        const recoveryAuthorization = { verifiedSource: recoveryRuntime.verifiedSource, currentGate };
        const sourceParity = await historicalSourceParity({ authorityContext, recoveryRuntime, environment,
          fetchImpl, capturedAt: now });
        const recovery = await captureProductionSnapshot({ ...common, phase: 'recovery', sourceParity,
          recoveryAuthorization });
        const result = verifyProductionRecoverySnapshot({ ...common, recovery, recoveryAuthorization });
        writeFileSync(output, `${JSON.stringify(recovery)}\n`, { encoding: 'utf8', flag: 'wx' });
        return result;
      }
      throw new Error('blocked');
    },
  });
}

export function materializeB2AuthorityPreissuanceArtifact(summary, runId) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary) || types.isProxy(summary)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(summary))
    || Object.getOwnPropertySymbols(summary).length !== 0
    || JSON.stringify(Object.keys(summary).sort()) !== JSON.stringify([
      'descriptor', 'functionInventory', 'integrationBaseSha', 'kind', 'observation',
      'preissuance', 'releaseId', 'schemaVersion', 'source',
    ])) throw new Error('blocked');
  const exactObject = (value, keys) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
      || Object.getOwnPropertySymbols(value).length !== 0
      || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())) throw new Error('blocked');
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Object.values(descriptors).some(item => !Object.hasOwn(item, 'value') || !item.enumerable)) throw new Error('blocked');
    return value;
  };
  const source = exactObject(summary.source, ['sha', 'tree']);
  const observation = exactObject(summary.observation, ['sha256', 'completedObservedAt', 'expiresAt']);
  const descriptor = exactObject(summary.descriptor, ['path', 'state', 'sha256']);
  const functionInventory = exactObject(summary.functionInventory, ['before', 'after']);
  const preissuance = exactObject(summary.preissuance, ['contract', 'preissuanceSha256']);
  const contract = exactObject(preissuance.contract, [
    'schemaVersion', 'operation', 'repository', 'workflowPath', 'approvedSha', 'approvedTreeSha',
    'publicContractSha256', 'manifestSha256', 'policySha256', 'baselineSha',
    'runtimeClosureSha256', 'observationSha256',
  ]);
  const sha40 = /^[0-9a-f]{40}$/u;
  const hex64 = /^[0-9a-f]{64}$/u;
  const instant = value => typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
    && new Date(value).toISOString() === value;
  if (summary.schemaVersion !== 1 || summary.kind !== 'nelyon-b2-authority-preissuance-summary-v1'
    || typeof runId !== 'string' || !/^[1-9][0-9]*$/u.test(runId) || !Number.isSafeInteger(Number(runId))
    || !sha40.test(source.sha) || !sha40.test(source.tree)
    || summary.integrationBaseSha !== B2_AUTHORITY_INTEGRATION_BASE_SHA
    || descriptor.path !== '.github/nelyon-web-control-centers-b2-release-descriptor.json'
    || !['candidate', 'approved'].includes(descriptor.state) || !hex64.test(descriptor.sha256)
    || !hex64.test(observation.sha256) || !instant(observation.completedObservedAt)
    || !instant(observation.expiresAt) || Date.parse(observation.expiresAt) <= Date.parse(observation.completedObservedAt)
    || !Number.isSafeInteger(functionInventory.before) || functionInventory.before < 1
    || functionInventory.after !== functionInventory.before + 1
    || contract.schemaVersion !== 1 || contract.operation !== 'web-control-centers-b2-authority-issue'
    || contract.repository !== 'andressan101989/ClipDAG-9bh0w4-26004-20260525'
    || contract.workflowPath !== '.github/workflows/nelyon-production-release.yml'
    || contract.approvedSha !== source.sha || contract.approvedTreeSha !== source.tree
    || contract.observationSha256 !== observation.sha256 || !sha40.test(contract.baselineSha)
    || [contract.publicContractSha256, contract.manifestSha256, contract.policySha256,
      contract.runtimeClosureSha256, preissuance.preissuanceSha256].some(value => !hex64.test(value))
    || sha256Hex(`${canonicalJson(contract)}\n`) !== preissuance.preissuanceSha256
    || summary.releaseId !== `b2-authority-${preissuance.preissuanceSha256}`) throw new Error('blocked');
  return Object.freeze({ schemaVersion: 1, kind: summary.kind, source,
    integrationBaseSha: summary.integrationBaseSha,
    observation: Object.freeze({ runId, runAttempt: 1, ...observation }),
    descriptor, functionInventory, preissuance, releaseId: summary.releaseId });
}

export async function executeR2AccessProbe({ invocation, environment, fetchImpl, repositoryRoot,
  now = () => new Date().toISOString(), nodeVersion = process.versions.node }) {
  const expectedRepository = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
  const expectedWorkflow = '.github/workflows/nelyon-production-release.yml';
  const expectedWorkflowRef = `${expectedRepository}/${expectedWorkflow}@refs/heads/main`;
  if (!invocation || typeof invocation !== 'object' || Array.isArray(invocation) || types.isProxy(invocation)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(invocation))
    || Object.getOwnPropertySymbols(invocation).length !== 0 || typeof repositoryRoot !== 'string'
    || typeof fetchImpl !== 'function' || types.isProxy(fetchImpl)
    || typeof now !== 'function' || types.isProxy(now) || nodeVersion !== '24.21.0') throw new Error('blocked');
  const invocationDescriptors = Object.getOwnPropertyDescriptors(invocation);
  if (JSON.stringify(Object.keys(invocationDescriptors).sort())
      !== JSON.stringify(['action', 'inputs', 'verificationOutput'])
    || Object.values(invocationDescriptors).some(descriptor => !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
    || invocationDescriptors.action.value !== 'r2-access-probe') throw new Error('blocked');
  const inputs = invocationDescriptors.inputs.value;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs) || types.isProxy(inputs)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(inputs))
    || Object.getOwnPropertySymbols(inputs).length !== 0
    || JSON.stringify(Object.keys(inputs).sort()) !== JSON.stringify(['approvedSha', 'approvedTree'])) {
    throw new Error('blocked');
  }
  const approvedSha = inputs.approvedSha;
  const approvedTree = inputs.approvedTree;
  const expectedReleaseId = `b2-r2-access-probe-${approvedSha}`;
  if (!/^[0-9a-f]{40}$/u.test(approvedSha) || !/^[0-9a-f]{40}$/u.test(approvedTree)
    || environmentText(environment, 'GITHUB_EVENT_NAME', /^workflow_dispatch$/u) !== 'workflow_dispatch'
    || environmentText(environment, 'GITHUB_REPOSITORY', /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u) !== expectedRepository
    || environmentText(environment, 'GITHUB_REF', /^refs\/heads\/main$/u) !== 'refs/heads/main'
    || environmentText(environment, 'GITHUB_WORKFLOW_REF', /^.{1,1024}$/u) !== expectedWorkflowRef
    || environmentText(environment, 'GITHUB_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== 'andressan101989'
    || environmentText(environment, 'GITHUB_TRIGGERING_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== 'andressan101989'
    || environmentText(environment, 'GITHUB_RUN_ATTEMPT', /^1$/u) !== '1'
    || environmentText(environment, 'GITHUB_SHA', /^[0-9a-f]{40}$/u) !== approvedSha
    || environmentText(environment, 'NELYON_APPROVED_SHA', /^[0-9a-f]{40}$/u) !== approvedSha
    || environmentText(environment, 'NELYON_APPROVED_TREE', /^[0-9a-f]{40}$/u) !== approvedTree
    || environmentText(environment, 'NELYON_R2_PROBE_SCOPE', /^R2_RUNTIME_ACCESS_READ_ONLY$/u)
      !== 'R2_RUNTIME_ACCESS_READ_ONLY'
    || environmentText(environment, 'NELYON_R2_PROBE_RELEASE_ID', /^b2-r2-access-probe-[0-9a-f]{40}$/u)
      !== expectedReleaseId) throw new Error('blocked');
  const runId = environmentText(environment, 'GITHUB_RUN_ID', /^[1-9][0-9]*$/u);
  const root = realpathSync(repositoryRoot);
  if (execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== approvedSha
    || execFileSync('git', ['-C', root, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== approvedTree) {
    throw new Error('blocked');
  }
  const output = safeStageOutput(environment, invocationDescriptors.verificationOutput.value);
  const expectedOutput = path.join(realpathSync(environmentText(environment, 'RUNNER_TEMP', /^.{1,4096}$/u)),
    'nelyon-b2-r2-access-probe', 'r2-runtime-access.json');
  if (output !== expectedOutput) throw new Error('blocked');
  const config = readTrustedR2AccessProbeEnvironment(environment);
  if (config.bucket !== 'nelyon-b2-release-authority-prod') throw new Error('blocked');
  let access;
  try {
    access = await createR2PrivateAuthorityAccessProbe({
      accountId: config.accountId,
      bucket: config.bucket,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      fetch: fetchImpl,
      timeoutMs: config.timeoutMs,
    }).verify();
  } catch {
    const error = new Error('Private authority operation blocked');
    Object.defineProperty(error, 'code', { value: 'PRIVATE_AUTHORITY_PROVIDER_INVALID', enumerable: true });
    Object.defineProperty(error, 'stack', { value: 'Error: Private authority operation blocked' });
    throw Object.freeze(error);
  }
  let completedAt;
  try { completedAt = now(); } catch { throw new Error('blocked'); }
  if (typeof completedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(completedAt)
    || !Number.isFinite(Date.parse(completedAt)) || new Date(completedAt).toISOString() !== completedAt
    || access?.schemaVersion !== 1 || access.result !== 'R2_RUNTIME_ACCESS_VERIFIED'
    || access.operation !== 'HeadBucket' || access.bucket !== config.bucket || access.status !== 200) {
    throw new Error('blocked');
  }
  const receipt = Object.freeze({
    schemaVersion: 1,
    kind: 'nelyon-b2-r2-runtime-access-v1',
    result: 'R2_RUNTIME_ACCESS_VERIFIED',
    approvedSha,
    approvedTree,
    runId,
    runAttempt: 1,
    operation: 'HeadBucket',
    bucket: config.bucket,
    httpStatus: 200,
    authenticated: true,
    completedAt,
  });
  writeR2AccessProbeReceipt(output, `${canonicalJson(receipt)}\n`);
  return SUCCESS;
}

function b2ReadinessCheckpointBytes({ releaseId, sha256: materialSha256 }, stage, value) {
  return Buffer.from(canonicalJson({
    schemaVersion: 2, kind: `nelyon-b2-${stage}-checkpoint`, releaseId, materialSha256, [stage]: value,
  }));
}

function protectedB2JournalConfiguration({ environment, fetchImpl = fetch }) {
  const env = (name, pattern) => environmentText(environment, name, pattern);
  const r2Config = { fetch: fetchImpl,
    accountId: env('NELYON_PRIVATE_AUTHORITY_R2_ACCOUNT_ID', /^[0-9a-f]{32}$/u),
    bucket: env('NELYON_PRIVATE_AUTHORITY_R2_BUCKET', /^nelyon-b2-release-authority-prod$/u),
    accessKeyId: env('NELYON_PRIVATE_AUTHORITY_R2_ACCESS_KEY_ID', /^[\x21-\x7e]{1,512}$/u),
    secretAccessKey: env('NELYON_PRIVATE_AUTHORITY_R2_SECRET_ACCESS_KEY', /^[\x21-\x7e]{1,512}$/u), timeoutMs: 10_000 };
  const lockedHistory = {
    genesisSha256: env('NELYON_RELEASE_JOURNAL_GENESIS_SHA256', /^[0-9a-f]{64}$/u),
    verifyTransition: validateB2JournalTransition,
    verifyRetention: createR2B2JournalRetentionVerifier({ fetch: fetchImpl, accountId: r2Config.accountId,
      bucket: r2Config.bucket, apiToken: env('NELYON_RELEASE_JOURNAL_LOCK_READ_TOKEN', /^[A-Za-z0-9_-]{1,512}$/u) }),
  };
  return { r2Config, lockedHistory };
}

/** A protected V2 release never falls back to a mutable consent head. */
function createProtectedB2JournalRuntime(options) {
  const { r2Config, lockedHistory } = protectedB2JournalConfiguration(options);
  return Object.freeze({ r2Config, store: createR2B2ReleaseJournalStore({ ...r2Config, lockedHistory }) });
}

export function createProtectedB2JournalStore(options) {
  return createProtectedB2JournalRuntime(options).store;
}

export async function initializeProtectedB2JournalGenesis(options) {
  const { r2Config, lockedHistory } = protectedB2JournalConfiguration(options);
  return createR2B2JournalGenesisInitializer({ ...r2Config, lockedHistory })();
}

async function readB2ReadinessCheckpoint(archive, material, stage, sha256) {
  const bytes = await archive.getBySha256(sha256);
  if (!Buffer.isBuffer(bytes) || sha256Hex(bytes) !== sha256) throw new Error('blocked');
  const value = jsonBytes(bytes)[stage];
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !b2ReadinessCheckpointBytes(material, stage, value).equals(bytes)) throw new Error('blocked');
  return value;
}

const GENERIC_EDGE_DIAGNOSTIC_BOUNDARIES = new Set([
  'HISTORICAL_POLICY', 'HISTORICAL_MATERIAL', 'JOURNAL_CONFIGURATION', 'JOURNAL_REFERENCE',
  'ARCHIVED_OWNER_DECISION', 'JOURNAL_PROGRESS', 'CHECKPOINT_CHAIN', 'AUTHORITY_ARCHIVE',
  'POSTCHECK_ARCHIVE', 'POSTCHECK_BINDING', 'INVOCATION_IDENTITY', 'MANIFEST_RUNTIME',
  'GATE_BINDING', 'SNAPSHOT_CONFIGURATION', 'SNAPSHOT_CAPTURE', 'BASELINE_VERIFICATION', 'MIGRATION_PLAN',
  'FUNCTION_STAGE', 'POST_SNAPSHOT_CAPTURE', 'POSTCHECK_VERIFICATION',
]);
const genericEdgeDiagnostics = new WeakMap();
export function readGenericEdgeDiagnostic(error) { return genericEdgeDiagnostics.get(error); }

async function genericEdgeDiagnosticScope(initialBoundary, operation) {
  let boundary = initialBoundary;
  try { return await operation(next => {
    if (!GENERIC_EDGE_DIAGNOSTIC_BOUNDARIES.has(next)) throw new Error('invalid diagnostic boundary');
    boundary = next;
  }); } catch (source) {
    if (genericEdgeDiagnostics.has(source)) throw source;
    const snapshotCode = readSnapshotFailureCode(source);
    const snapshot = readSnapshotDiagnostic(source);
    const provider = readR2PrivateAuthorityReadDiagnostic(source);
    const safeLabel = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/u.test(value);
    const blocked = new Error('Generic Edge operation blocked');
    blocked.stack = 'Error: Generic Edge operation blocked';
    genericEdgeDiagnostics.set(blocked, Object.freeze({
      boundary,
      ...(safeLabel(snapshotCode) ? { snapshotCode } : {}),
      ...(safeLabel(snapshot?.phase) ? { snapshotPhase: snapshot.phase } : {}),
      ...(safeLabel(snapshot?.category) ? { snapshotCategory: snapshot.category } : {}),
      ...(safeLabel(provider?.phase) ? { providerPhase: provider.phase } : {}),
      ...(Number.isInteger(provider?.httpStatus) && provider.httpStatus >= 100 && provider.httpStatus <= 599
        ? { httpStatus: provider.httpStatus } : {}),
    }));
    throw Object.freeze(blocked);
  }
}

/** Read the completed original B2 release as historical evidence only. */
export function loadInstalledB2Baseline(options) {
  return genericEdgeDiagnosticScope('HISTORICAL_POLICY', mark => loadInstalledB2BaselineInternal(options, mark));
}

async function loadInstalledB2BaselineInternal({ policy, repositoryRoot, environment = process.env, fetchImpl = fetch,
  reviewedMaterial }, mark) {
  validatePolicy(policy);
  const reject = () => { throw new Error('blocked'); };
  const root = realpathSync(repositoryRoot);
  const policyPath = '.github/nelyon-production-release-policy.json';
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', root, ...args],
    { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  // A baseline successor changes the checked-out policy. The predecessor
  // still has to be the exact Git blob from the already approved material.
  const currentPolicy = boundedRead(path.join(root, policyPath), 2 * 1024 * 1024);
  const currentPin = environmentText(environment, 'NELYON_RELEASE_POLICY_SHA256', /^[0-9a-f]{64}$/u);
  if (sha256Hex(currentPolicy) !== currentPin || policy.baseline.state !== 'verified'
    || policy.baseline.latest_migration !== '20261108061946_web_control_centers_b2_scheduled_publishing') reject();
  let predecessor = currentPolicy;
  if (reviewedMaterial) {
    readReviewedB2FunctionManifest(reviewedMaterial);
    const { scope } = reviewedMaterial;
    if (scope.profile !== CREATOR_STUDIO_PROFILE || scope.baselineSha !== policy.baseline.sha
      || git('merge-base', scope.reviewedSourceSha, 'HEAD').toString('utf8').trim() !== scope.reviewedSourceSha) reject();
    predecessor = git('show', scope.reviewedSourceSha + ':' + policyPath);
    if (sha256Hex(predecessor) !== scope.policySha256) reject();
  }
  if (canonicalJson(jsonBytes(predecessor)) !== canonicalJson(policy)) reject();
  let baselinePolicy = policy;
  const history = [];
  const b2Release = candidate => /^nelyon-b2-v2-[0-9a-f]{64}$/u.test(candidate.baseline?.prior_release?.release_id ?? '');
  if (!b2Release(baselinePolicy)) {
    const anchor = reviewedMaterial ? policy.baseline.sha : 'HEAD';
    if (git('merge-base', anchor, 'HEAD').toString('utf8').trim() !== anchor) reject();
    const commits = git('log', '-n', '100', '--first-parent', '--format=%H', anchor, '--', policyPath)
      .toString('utf8').trim().split(/\r?\n/u);
    for (const commit of commits) {
      if (!/^[0-9a-f]{40}$/u.test(commit)) reject();
      const bytes = git('show', commit + ':' + policyPath);
      if (sha256Hex(bytes) !== baselinePolicy.baseline.reviewed_policy_sha256) continue;
      baselinePolicy = jsonBytes(bytes);
      validatePolicy(baselinePolicy);
      history.push(baselinePolicy);
      if (b2Release(baselinePolicy)) break;
    }
  }
  const prior = baselinePolicy.baseline.prior_release;
  if (!b2Release(baselinePolicy) || baselinePolicy.baseline.state !== 'verified'
    || baselinePolicy.baseline.latest_migration !== policy.baseline.latest_migration
    || baselinePolicy.baseline.evidence_digests.migrations !== policy.baseline.evidence_digests.migrations
    || prior.kind !== 'post-release') reject();
  mark('HISTORICAL_MATERIAL');
  const approvedSha = baselinePolicy.baseline.sha;
  const approvedTreeSha = git('rev-parse', approvedSha + '^{tree}').toString('utf8').trim();
  const material = prepareB2ReleaseMaterialScope({ repositoryRoot: root, approvedSha, approvedTreeSha,
    integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA });
  const { schemaVersion, kind, owner, branch, operations, ...materialInput } = material.scope;
  if (material.releaseId !== prior.release_id || material.scope.manifestSha256 !== prior.manifest_sha256
    || material.scope.policySha256 !== baselinePolicy.baseline.reviewed_policy_sha256) reject();
  mark('JOURNAL_CONFIGURATION');
  const { r2Config, store } = createProtectedB2JournalRuntime({ environment, fetchImpl });
  const control = createB2ReleaseConsentControl(store);
  mark('JOURNAL_REFERENCE');
  const reference = await control.readObservationReference(materialInput);
  if (reference.environmentId !== environmentText(environment, 'NELYON_RELEASE_OWNER_CONSENT_ENVIRONMENT_ID', /^[1-9][0-9]*$/u)
    || typeof reference.evidence !== 'string') reject();
  mark('ARCHIVED_OWNER_DECISION');
  const { evidence, ...reviewReference } = reference;
  const approval = authenticateArchivedB2PersistentOwnerDecision({ materialInput, ...reviewReference,
    bytes: Buffer.from(evidence, 'base64'),
    dispatcherId: environmentText(environment, 'NELYON_RELEASE_DISPATCHER_ID', /^[1-9][0-9]*$/u),
    publicKeyDerBase64: environmentText(environment, 'NELYON_RELEASE_OWNER_EVIDENCE_PUBLIC_KEY', /^[A-Za-z0-9+/=]{1,256}$/u) });
  mark('JOURNAL_PROGRESS');
  const release = await control.readReleaseProgress(approval);
  if (release.status !== 'COMPLETED' || release.releaseId !== material.releaseId
    || release.materialSha256 !== material.sha256) reject();
  mark('CHECKPOINT_CHAIN');
  const checkpoint = stage => {
    const row = release.checkpoints.find(item => item.stage === stage);
    if (row?.status !== 'VERIFIED') reject();
    return row;
  };
  const authorityPoint = checkpoint('authority');
  const migrations = checkpoint('migrations');
  const postcheckPoint = checkpoint('postcheck');
  checkpoint('baseline');
  checkpoint('final-plan');
  const archive = createR2B2CheckpointArchive(r2Config);
  mark('AUTHORITY_ARCHIVE');
  const authority = await readB2ReadinessCheckpoint(archive, material, 'authority', authorityPoint.expectedPostStateSha256);
  const binding = { releaseId: material.releaseId, materialSha256: material.sha256,
    approvedSha, approvedTreeSha, manifestSha256: material.scope.manifestSha256,
    authoritySha256: authorityPoint.expectedPostStateSha256, migrationsSha256: migrations.expectedPostStateSha256,
    functionReceiptSha256s: material.manifest.functions.map(item => checkpoint('function:' + item.name).providerReceiptSha256),
    previous: {} };
  const expected = sha256Hex(b2ReadinessCheckpointBytes(material, 'postcheck', binding));
  mark('POSTCHECK_ARCHIVE');
  const proof = await readB2TerminalReceipt({ archive, material, checkpoint: postcheckPoint, expected, binding });
  mark('POSTCHECK_BINDING');
  const postcheck = Object.freeze({ result: B2_TERMINAL_RESULTS.postcheck, ...proof });
  if (sha256Hex(canonicalJson(postcheck)) !== prior.postcheck_evidence_sha256
    || postcheck.authoritySha256 !== authorityPoint.expectedPostStateSha256
    || authority.approvedSha !== approvedSha || authority.publicContractSha256 !== material.scope.publicContractSha256
    || postcheck.approvedSha !== approvedSha || postcheck.approvedTreeSha !== approvedTreeSha
    || postcheck.materialSha256 !== material.sha256 || postcheck.manifestSha256 !== material.scope.manifestSha256) reject();
  return Object.freeze({ postcheck, authority, baselinePolicy: history.length ? Object.freeze(history) : baselinePolicy });
}
/** Same production gate, exact artifact, backup and provider readback for an ordinary
 * function-only release. Never mint a B2 migration authority for installed B2. */
export function executeProtectedGenericEdgeStage(options) {
  return genericEdgeDiagnosticScope('INVOCATION_IDENTITY', mark => executeProtectedGenericEdgeStageInternal(options, mark));
}

async function executeProtectedGenericEdgeStageInternal({ stage, environment = process.env, repositoryRoot, fetchImpl = fetch }, mark) {
  const reject = () => { throw new Error('blocked'); };
  const root = realpathSync(repositoryRoot);
  if (root !== realpathSync(process.cwd()) || process.platform !== 'linux' || process.versions.node !== '24.21.0'
    || !['pre', 'functions', 'post'].includes(stage)
    || environmentText(environment, 'GITHUB_ACTIONS', /^true$/u) !== 'true'
    || environmentText(environment, 'GITHUB_EVENT_NAME', /^workflow_dispatch$/u) !== 'workflow_dispatch'
    || environmentText(environment, 'GITHUB_REF', /^refs\/heads\/main$/u) !== 'refs/heads/main') reject();
  const env = (name, pattern) => environmentText(environment, name, pattern);
  const policyPath = path.join(root, '.github/nelyon-production-release-policy.json');
  const requestPath = path.join(root, 'release-artifact/request.json');
  const bundle = path.join(root, 'release-artifact/bundle');
  const manifestPath = path.join(bundle, 'manifest.json');
  const evidence = path.join(root, 'gate-evidence');
  const inputs = loadProductionPublicInputs({ policy: policyPath, request: requestPath, bundle }, root);
  assertProductionInvocationIdentity(inputs, environment);
  const policy = jsonBytes(inputs.policyBytes);
  const request = jsonBytes(inputs.requestBytes);
  const manifest = jsonBytes(inputs.manifestBytes);
  validateRequest(request, policy);
  if (env('GITHUB_SHA', /^[0-9a-f]{40}$/u) !== request.approvedSha
    || env('GITHUB_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== request.actor
    || env('GITHUB_TRIGGERING_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== request.triggeringActor
    || execFileSync('git', ['--no-replace-objects', '-C', root, 'rev-parse', 'HEAD'],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== request.approvedSha) reject();
  mark('MANIFEST_RUNTIME');
  const admin = jsonBytes(boundedRead(path.join(root, 'admin-release-artifact/admin-web-manifest.json'), 2 * 1024 * 1024));
  if (!isGenericHighEdgeRelease(manifest, admin.enabled) || request.mode !== 'release'
    || request.approvedSha !== manifest.identity.approved_sha
    || policy.supabase.project_ref !== 'aewwdlvbwpczqyvkwvvj'
    || manifest.resources.functions.some(name => !policy.supabase.managed_functions.includes(name))
    || buildPrivateRuntimeClosure({ repositoryRoot: root, readFile: readFileSync }).closure_sha256
      !== env('NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256', /^[0-9a-f]{64}$/u)) reject();
  const policySha256 = env('NELYON_RELEASE_POLICY_SHA256', /^[0-9a-f]{64}$/u);
  const manifestDigest = inputs.manifestDigestBytes.toString('utf8').trim();
  if (sha256Hex(inputs.policyBytes) !== policySha256 || sha256Hex(inputs.manifestBytes) !== manifestDigest) reject();
  mark('GATE_BINDING');
  const gate = jsonBytes(boundedRead(path.join(evidence, 'gate-proof.json'), 2 * 1024 * 1024));
  if (gate.result !== 'GATE_VERIFIED' || gate.approved_sha !== request.approvedSha
    || gate.manifest_sha256 !== manifestDigest || gate.policy_sha256 !== policySha256
    || String(gate.run_id) !== String(request.runId) || gate.run_attempt !== request.runAttempt
    || gate.release_id !== request.releaseId || gate.environment?.name !== policy.environment.name
    || String(gate.environment?.id) !== String(policy.environment.id)) reject();
  const installedB2Baseline = await loadInstalledB2Baseline({ policy, repositoryRoot: root, environment, fetchImpl });
  mark('SNAPSHOT_CONFIGURATION');
  const token = env('SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u);
  const adapterSourceSha256 = sha256Hex(boundedRead(path.join(root, 'scripts/nelyon-production-snapshot-adapter.mjs'), 2 * 1024 * 1024));
  if (adapterSourceSha256 !== manifest.compiler.snapshot_adapter_sha256) reject();
  const common = { policy, request, manifest, token, fetchImpl, adapterSourceSha256, installedB2Baseline };
  const prePath = path.join(evidence, 'production-pre.json');
  const postPath = path.join(evidence, 'production-post.json');
  const write = (name, value) => writeFileSync(path.join(evidence, name), canonicalJson(value),
    { encoding: 'utf8', flag: 'wx' });
  const revalidate = async output => {
    const code = await runReleaseCli(['revalidate', '--policy', policyPath, '--request', requestPath, '--bundle', bundle,
      '--compiler-sha256', manifest.compiler.sha256, '--remote-evidence', path.join(root, 'release-artifact/remote-evidence.json'),
      '--output', path.join(evidence, output)]);
    if (code !== 0) reject();
  };
  const verifyPre = pre => verifyProductionPreSnapshot({ ...common, pre, requestedAt: new Date().toISOString() });
  const verifyBackup = async () => {
    const response = await fetchImpl('https://api.supabase.com/v1/projects/' + policy.supabase.project_ref + '/database/backups', {
      method: 'GET', redirect: 'error', headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response?.ok) reject();
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 2 || bytes.length > 2 * 1024 * 1024) reject();
    const at = new Date().toISOString();
    const backup = selectRecentCompletedBackup(jsonBytes(bytes), at, policy.supabase.backup);
    if (Date.parse(backup.inserted_at) + policy.supabase.backup.max_age_seconds * 1000 - Date.parse(at) < 180_000) reject();
  };
  const readOnlyPlan = async () => {
    const ledger = await captureB2ReleaseMigrationLedger({ token, fetchImpl, baseline: policy.baseline });
    const localFiles = readApprovedMigrationFiles({ repositoryRoot: root, approvedSha: request.approvedSha })
      .filter(file => file.path.startsWith('supabase/migrations/')).map(({ path, bytes }) => ({ path, content: bytes }));
    const plan = planReadOnlyMigrations({ projectRef: policy.supabase.project_ref, sourceSha: request.approvedSha,
      migrationsEnabled: true, localFiles, remoteRows: ledger.items.map(({ version }) => ({ version })), manifest });
    if (plan.pending_versions.length !== 0 || plan.pending_files.length !== 0) reject();
    return plan;
  };
  if (stage === 'pre') {
    mark('SNAPSHOT_CAPTURE');
    const pre = await captureProductionSnapshot({ ...common, phase: 'pre' });
    mark('BASELINE_VERIFICATION');
    const verified = verifyPre(pre);
    write('production-pre.json', pre);
    write('pre-snapshot-verification.json', { schema_version: 1, ...verified });
    mark('MIGRATION_PLAN');
    write('migration-dry-run.json', { schema_version: 1, result: 'MIGRATION_DRY_RUN_VERIFIED', ...await readOnlyPlan() });
    return;
  }
  const pre = jsonBytes(boundedRead(prePath, 16 * 1024 * 1024));
  mark('FUNCTION_STAGE');
  if (stage === 'functions') {
    verifyPre(pre);
    await readOnlyPlan(); // No SQL mutation is authorized for this manifest.
    await revalidate('pre-function-revalidation.json');
    const projectRef = policy.supabase.project_ref;
    const home = realpathSync(env('RUNNER_TEMP', /^.{1,4096}$/u));
    const binary = resolveInstalledLinuxCliBinary({ shimPath: env('NELYON_SUPABASE_CLI_SHIM', /^\/.{1,4095}$/u),
      binarySha256: env('NELYON_SUPABASE_CLI_SHA256', /^[0-9a-f]{64}$/u) });
    const execute = createProtectedB2FunctionExecutor({ binary, repositoryRoot: root, projectRef, token, home, execute: execFile });
    const identity = ({ slug, status, version, verify_jwt, ezbr_sha256 }) => ({ slug, status, version, verify_jwt, ezbr_sha256 });
    const inventory = rows => [...rows.map(identity)].sort((a, b) => a.slug.localeCompare(b.slug));
    let expected = inventory(pre.functions.items);
    const readRows = () => deployedFunctionRows(environment, fetchImpl);
    const proofs = [];
    for (const name of manifest.resources.functions) {
      const contract = manifest.resources.function_contracts.find(row => row.name === name);
      verifyFunctionContractAtRepository({ manifest, functionName: name, repositoryRoot: root });
      verifyPre(pre);
      await verifyBackup();
      const beforeRows = await readRows();
      if (canonicalJson(inventory(beforeRows)) !== canonicalJson(expected)) reject();
      const before = expected.find(row => row.slug === name);
      if (!before || before.status !== 'ACTIVE' || before.verify_jwt !== contract.verify_jwt
        || !Number.isSafeInteger(before.version) || before.version >= Number.MAX_SAFE_INTEGER) reject();
      try {
        await execute({ executable: binary, cwd: root, args: ['functions', 'deploy', name, '--project-ref', projectRef, '--use-api'],
          env: { SUPABASE_ACCESS_TOKEN: token }, shell: false, timeoutMs: 120_000, maxBuffer: 1_048_576 });
      } catch { /* An ambiguous provider result must be reconciled, never retried blindly. */ }
      const rows = await readRows();
      const after = inventory(rows).find(row => row.slug === name);
      if (!after || after.status !== 'ACTIVE' || after.version !== before.version + 1 || after.verify_jwt !== contract.verify_jwt
        || after.ezbr_sha256 === before.ezbr_sha256) reject();
      const successor = expected.map(row => row.slug === name ? after : row);
      if (canonicalJson(inventory(rows)) !== canonicalJson(successor)) reject();
      const inventoryRow = rows.find(row => row.slug === name);
      const readback = await captureReviewedB2FunctionReadback({ token, fetchImpl, contract,
        inventoryRow, projectRef, expectedVersion: after.version,
        readArchive: readB2EdgeArchive, providerNativeArchiveProof: true });
      verifyB2FunctionArchiveReadback(readback.archiveReadback, { providerPackageSha256: after.ezbr_sha256,
        version: after.version, functionId: inventoryRow.id });
      const confirmed = await readRows();
      if (canonicalJson(inventory(confirmed)) !== canonicalJson(successor)
        || confirmed.find(row => row.slug === name)?.id !== inventoryRow.id) reject();
      const proof = { name, sourceSha256: contract.source_sha256, providerPackageSha256: after.ezbr_sha256,
        verifyJwt: after.verify_jwt, version: after.version, readback };
      write('generic-function-readback-' + name + '.json', { schemaVersion: 1, manifestSha256: manifestDigest, proof });
      proofs.push(proof);
      expected = successor;
    }
    write('generic-function-readback.json', { schemaVersion: 1, manifestSha256: manifestDigest, proofs });
    return;
  }
  mark('POST_SNAPSHOT_CAPTURE');
  const post = await captureProductionSnapshot({ ...common, phase: 'post' });
  write('production-post.json', post);
  write('generic-function-readback-observed.json', { schemaVersion: 1, manifestSha256: manifestDigest,
    inventory: post.functions.items.filter(row => manifest.resources.functions.includes(row.slug)) });
  mark('POSTCHECK_VERIFICATION');
  verifyProductionSnapshotPair({ ...common, pre, post, requestedAt: new Date().toISOString() });
  const proof = jsonBytes(boundedRead(path.join(evidence, 'generic-function-readback.json'), 2 * 1024 * 1024));
  if (proof.schemaVersion !== 1 || proof.manifestSha256 !== manifestDigest
    || canonicalJson(proof.proofs.map(item => item.name)) !== canonicalJson(manifest.resources.functions)
    || proof.proofs.some(item => {
      const observed = post.functions.items.find(row => row.slug === item.name);
      const contract = manifest.resources.function_contracts.find(row => row.name === item.name);
      verifyB2FunctionArchiveReadback(item.readback?.archiveReadback, { providerPackageSha256: item.providerPackageSha256,
        version: item.version });
      return !observed || observed.status !== 'ACTIVE' || observed.version !== item.version
        || observed.ezbr_sha256 !== item.providerPackageSha256 || observed.verify_jwt !== item.verifyJwt
        || contract.source_sha256 !== item.sourceSha256 || item.readback?.name !== item.name
        || item.readback.version !== item.version || item.readback.verifyJwt !== item.verifyJwt
        || item.readback.sourceSha256 !== item.sourceSha256 || item.readback.providerPackageSha256 !== item.providerPackageSha256;
    })) reject();
  const code = await runReleaseCli(['postcheck', '--policy', policyPath, '--request', requestPath, '--manifest', manifestPath,
    '--pre-snapshot', prePath, '--post-snapshot', postPath, '--output', path.join(evidence, 'postcheck-result.json')],
    undefined, undefined, undefined, undefined, installedB2Baseline);
  if (code !== 0) reject();
}

async function publishB2CheckpointBytes(archive, digest, bytes) {
  const publish = archive.publishBySha256;
  const receipt = await publish.call(archive, digest, bytes);
  if (hasVerifiedR2Publication(publish, receipt, digest, bytes.length)) return;
  const observed = await archive.getBySha256(digest);
  if (!Buffer.isBuffer(observed) || !observed.equals(bytes)) throw new Error('blocked');
}

/** Archive exact readiness evidence before recording a verified result.
 * A resumed run reads the admitted evidence even if a later stage changed production. */
async function executeB2PersistentCheckpoint({ stage, material, capture, store, archive, approval, execution, renewal }) {
  const { releaseId, sha256: materialSha256 } = material;
  const checkpointBytes = (kind, value) => b2ReadinessCheckpointBytes(material, kind, value);
  const readEvidence = (kind, sha256) => readB2ReadinessCheckpoint(archive, material, kind, sha256);
  const control = createB2ReleaseConsentControl(store, { verifyEffect: async intent => {
    if (intent.stage !== stage || intent.releaseId !== releaseId) return null;
    return sha256Hex(checkpointBytes(stage, await readEvidence(stage, intent.expectedPostStateSha256)));
  } });
  const active = await control.readActive(approval);
  if (active.releaseId !== releaseId || active.materialSha256 !== materialSha256) throw new Error('blocked');
  const previousStage = new Map([['gate', 'plan'], ['authority', 'gate']]).get(stage);
  let input;
  if (previousStage) {
    const proof = active.checkpoints.find(item => item.stage === previousStage && item.status === 'VERIFIED');
    if (!proof) throw new Error('blocked');
    input = Object.freeze({ [previousStage]: await readEvidence(previousStage, proof.expectedPostStateSha256),
      [`${previousStage}Sha256`]: proof.expectedPostStateSha256 });
  }
  const prior = active.checkpoints.find(item => item.stage === stage);
  let archived = null;
  if (prior) {
    try {
      archived = await readEvidence(stage, prior.expectedPostStateSha256);
    } catch (error) {
      const diagnostic = readR2PrivateAuthorityReadDiagnostic(error);
      if (prior.status !== 'PENDING' || prior.dispatchedAt !== null
        || prior.runId === execution.runId
        || error?.code !== 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE'
        || diagnostic?.phase !== 'READBACK_HEAD' || diagnostic.httpStatus !== 404) throw error;
      // The immutable archive is definitively absent and the prior readiness
      // reservation never dispatched. Retire its fence before recapturing
      // renewable evidence, whose digest may legitimately change.
      if (!await control.releaseReservation(approval, prior)) throw new Error('blocked');
    }
  }
  const value = archived ?? await capture(input);
  const bytes = checkpointBytes(stage, value);
  const expectedPostStateSha256 = sha256Hex(bytes);
  const receipt = await control.executeStage(approval, { stage, runId: execution.runId,
    runAttempt: execution.runAttempt, minimumValidityMs: 30_000, expectedPostStateSha256 }, renewal, () => {}, async permit => {
    if (!checkpointBytes(stage, await capture(input, value)).equals(bytes)) throw new Error('blocked');
    const reservation = (await control.readActive(approval)).checkpoints.at(-1);
    if (!reservation || reservation.intentId !== permit.intentId || reservation.fence !== permit.fence
      || reservation.dispatchedAt !== null) throw new Error('blocked');
    if (archived === null) {
      try {
        await archive.publishBySha256(expectedPostStateSha256, bytes);
      } catch (error) {
        const diagnostic = readR2PrivateAuthorityPublisherDiagnostic(error);
        if (!diagnostic) throw error;
        const details = ['stage=' + stage, 'bytes=' + bytes.length, 'phase=' + diagnostic.phase];
        if (Number.isInteger(diagnostic.httpStatus)) details.push('httpStatus=' + diagnostic.httpStatus);
        throw new Error('B2 checkpoint archive rejected (' + details.join(', ') + ')');
      }
    }
  });
  if (receipt.stage !== stage || receipt.status !== 'VERIFIED'
    || receipt.expectedPostStateSha256 !== expectedPostStateSha256) throw new Error('blocked');
  return Object.freeze({ releaseId, [stage]: value, checkpoint: receipt });
}

export function executeB2PersistentPlanCheckpoint({ capturePlan, ...options }) {
  return executeB2PersistentCheckpoint({ ...options, stage: 'plan', capture: capturePlan });
}

export function executeB2PersistentGateCheckpoint({ inspectGate, ...options }) {
  return executeB2PersistentCheckpoint({ ...options, stage: 'gate', capture: async input =>
    ({ ...await inspectGate(input), planSha256: input.planSha256 }) });
}

export function executeB2PersistentAuthorityCheckpoint({ prepareAuthority, ...options }) {
  return executeB2PersistentCheckpoint({ ...options, stage: 'authority', capture: async (input, precedingCapture) =>
    ({ ...await prepareAuthority(input, precedingCapture), gateSha256: input.gateSha256 }) });
}

// The Creator profile records one immutable provider receipt per SQL. A
// version in the ledger alone cannot authenticate the resulting catalog.
async function readCreatorSqlChain({ material, release, archive }) {
  const { scope, manifest } = material;
  if (scope.profile !== CREATOR_STUDIO_PROFILE || manifest.profile !== scope.profile
    || release.profile !== scope.profile || sha256Hex(canonicalJson(manifest)) !== scope.manifestSha256
    || manifest.schemaVersion !== 2 || manifest.web?.worker !== 'nelyon-web' || manifest.web.route !== '/creators/studio'
    || !/^[0-9a-f]{64}$/u.test(manifest.web.artifactSha256)
    || canonicalJson(manifest.migrations.map(item => item.version)) !== canonicalJson(CREATOR_STUDIO_MIGRATION_VERSIONS)
    || canonicalJson(manifest.functions.map(item => [item.name, item.verify_jwt]))
      !== canonicalJson(CREATOR_STUDIO_FUNCTION_SCOPE.map(item => [item.name, item.verifyJwt]))) throw new Error('blocked');
  const readStage = async stage => {
    const entry = release.checkpoints.find(item => item.stage === stage && item.status === 'VERIFIED');
    if (!entry) throw new Error('blocked');
    const sha256 = entry.expectedPostStateSha256;
    return { sha256, value: await readB2ReadinessCheckpoint(archive, material, stage, sha256) };
  };
  const [plan, gate, authority] = await Promise.all(['plan', 'gate', 'authority'].map(readStage));
  const { migrationPrestate: predecessor, successorCatalog: catalog, webPrestate } = authority.value;
  const validDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
  if (plan.value.source_sha !== scope.reviewedSourceSha || plan.value.project_ref !== scope.projectRef
    || canonicalJson(plan.value.pending_versions) !== canonicalJson(manifest.migrations.map(item => item.version))
    || canonicalJson(plan.value.pending_files) !== canonicalJson(manifest.migrations.map(item => item.path))
    || !validDigest(predecessor?.ledgerSha256) || !validDigest(predecessor.cronSha256)
    || predecessor.ledgerSha256 !== plan.value.remote_migration_inventory_sha256
    || gate.value.planSha256 !== plan.sha256 || gate.value.manifestSha256 !== scope.manifestSha256
    || gate.value.policySha256 !== scope.policySha256 || gate.value.baselineSha !== scope.baselineSha
    || authority.value.gateSha256 !== gate.sha256 || authority.value.approvedSha !== scope.reviewedSourceSha
    || authority.value.publicContractSha256 !== scope.publicContractSha256
    || !Array.isArray(catalog) || catalog.length !== manifest.migrations.length + 1 || !catalog.every(validDigest)
    || webPrestate?.worker !== manifest.web.worker) {
    throw new Error('blocked');
  }
  verifyCreatorWebPrestate(webPrestate);
  const verified = [];
  let previous = { ledgerSha256: predecessor.ledgerSha256, cronSha256: predecessor.cronSha256, catalogSha256: catalog[0] };
  for (const [index, migration] of manifest.migrations.entries()) {
    const stage = 'migration:' + migration.version;
    const checkpoint = release.checkpoints.find(item => item.stage === stage);
    const expected = sha256Hex(b2ReadinessCheckpointBytes(material, stage, {
      authoritySha256: authority.sha256, migration, index, previous,
      previousReceipt: verified.at(-1)?.providerReceiptSha256 ?? null, catalogSha256: catalog[index + 1],
    }));
    if (checkpoint && checkpoint.expectedPostStateSha256 !== expected) throw new Error('blocked');
    if (checkpoint?.status !== 'VERIFIED') {
      return { verified, next: { stage, migration, index, expected, checkpoint }, predecessor, catalog, previous, webPrestate };
    }
    const archived = await readB2ReadinessCheckpoint(archive, material, stage + ':provider-receipt', checkpoint.providerReceiptSha256);
    const { receipt } = archived;
    if (!validDigest(receipt?.ledgerSha256) || receipt.ledgerSha256 === previous.ledgerSha256
      || canonicalJson(archived) !== canonicalJson({ intentId: checkpoint.intentId, fence: checkpoint.fence,
        expectedPostStateSha256: expected, receipt: { index: index + 1, ledgerSha256: receipt.ledgerSha256,
          cronSha256: predecessor.cronSha256, catalogSha256: catalog[index + 1] } })) throw new Error('blocked');
    verified.push(checkpoint);
    previous = { ledgerSha256: receipt.ledgerSha256, cronSha256: receipt.cronSha256, catalogSha256: receipt.catalogSha256 };
  }
  return { verified, next: null, predecessor, catalog, previous };
}

async function observeCreatorSqlState({ material, captureProgress, verifyCatalog }, chain) {
  const { predecessor, catalog, verified, previous } = chain;
  const { migrations } = material.manifest;
  if ([captureProgress, verifyCatalog].some(callback => typeof callback !== 'function' || types.isProxy(callback))) {
    throw new Error('blocked');
  }
  const observed = await captureProgress({ predecessor, migrations });
  const { index, ledgerSha256, cronSha256 } = observed;
  if (!Number.isSafeInteger(index) || index < verified.length || index > verified.length + 1 || index > migrations.length
    || cronSha256 !== predecessor.cronSha256 || !/^[0-9a-f]{64}$/u.test(ledgerSha256)
    || (index === verified.length) !== (previous.ledgerSha256 === ledgerSha256)) throw new Error('blocked');
  const catalogSha256 = await verifyCatalog({ index, migrations });
  if (catalogSha256 !== catalog[index] || canonicalJson(await captureProgress({ predecessor, migrations }))
    !== canonicalJson(observed)) throw new Error('blocked');
  return { index, ledgerSha256, cronSha256, catalogSha256 };
}

async function verifyCreatorRollbackBeforeMutation(webPrestate, captureWebPrestate) {
  if (!webPrestate.rollback) return;
  if (typeof captureWebPrestate !== 'function' || types.isProxy(captureWebPrestate)) throw new Error('blocked');
  const current = await captureWebPrestate();
  if (canonicalJson(current) !== canonicalJson(webPrestate)) throw new Error('creator_web_rollback_drift');
}

async function executeCreatorSqlCheckpoint(options, release) {
  const { material, approval, execution, store, archive, renewal, verifyExecution, applyMigration } = options;
  const { releaseId, manifest } = material;
  const chain = await readCreatorSqlChain({ material, release, archive });
  const { next } = chain;
  if (!next) throw new Error('blocked');
  const { stage, expected, index, migration, checkpoint } = next;
  const activating = index === manifest.migrations.length - 1;
  const verifyEdge = async () => {
    if (activating) {
      const edge = await readB2PersistentFunctionChain({ ...options, release, reconcilingActivation: true });
      if (edge.selected) throw new Error('blocked');
    }
  };
  const verifyBefore = async () => {
    await verifyB2PersistentRun(material, execution, verifyExecution);
    await verifyEdge();
    if ((await observeCreatorSqlState(options, chain)).index !== index) throw new Error('blocked');
    await verifyCreatorRollbackBeforeMutation(chain.webPrestate, options.captureWebPrestate);
  };
  const control = createB2ReleaseConsentControl(store, { verifyEffect: async intent => {
    if (intent.releaseId !== releaseId || intent.stage !== stage || intent.expectedPostStateSha256 !== expected) {
      throw new Error('blocked');
    }
    await verifyEdge();
    const receipt = await observeCreatorSqlState(options, chain);
    if (receipt.index === index) return null;
    const bytes = b2ReadinessCheckpointBytes(material, stage + ':provider-receipt', {
      intentId: intent.intentId, fence: intent.fence, expectedPostStateSha256: expected, receipt,
    });
    const providerReceiptSha256 = sha256Hex(bytes);
    await publishB2CheckpointBytes(archive, providerReceiptSha256, bytes);
    return { postStateSha256: expected, providerReceiptSha256 };
  } });
  if (checkpoint?.dispatchedAt == null) await verifyBefore();
  const minimumValidityMs = 125_000;
  const result = await control.executeMigrationStage(approval, {
    stage, runId: execution.runId, runAttempt: execution.runAttempt, minimumValidityMs, expectedPostStateSha256: expected,
  }, renewal, async (permit, dispatch) => {
    const verifyMutation = async ({ minimumValidityMs: required }) => {
      await verifyBefore();
      await control.verifyActiveReservation(permit, renewal, Math.max(minimumValidityMs, required));
    };
    const dispatchApply = (prepareLaunch, window) => dispatch(async () => {
      await verifyMutation(window);
      return prepareLaunch();
    });
    await applyMigration({ verifyMutation, dispatchApply,
      projection: Object.freeze({ migrations: manifest.migrations, targetVersion: migration.version }) });
  });
  return Object.freeze({ releaseId, checkpoint: result });
}

/** Consume the verified readiness chain at the existing migration boundary.
 * A lost acknowledgment can be resolved only by observing the exact SQL effect. */
export async function executeB2PersistentMigrationsCheckpoint({ material, store, archive, approval, execution,
  renewal, captureProgress, applyMigration, verifyExecution, verifyCatalog, readRows, readback, verifyPrerequisites,
  captureWebPrestate, providerNativeArchiveProof }) {
  if ([captureProgress, applyMigration, verifyExecution].some(callback => typeof callback !== 'function')) throw new Error('blocked');
  const { releaseId } = material;
  async function verifyRun() {
    const current = await verifyExecution();
    if (current?.runId !== execution.runId || current.runAttempt !== execution.runAttempt
      || current.releaseId !== releaseId) throw new Error('blocked');
  }
  await verifyRun();
  const stage = 'migrations';
  const minimumValidityMs = 125_000;
  const readControl = createB2ReleaseConsentControl(store);
  const release = await readControl.readReleaseProgress(approval);
  if (release.releaseId !== releaseId || release.materialSha256 !== material.sha256) throw new Error('blocked');
  if (release.profile === CREATOR_STUDIO_PROFILE) {
    return executeCreatorSqlCheckpoint({ material, store, archive, approval, execution, renewal, captureProgress,
      applyMigration, verifyExecution, verifyCatalog, readRows, readback, verifyPrerequisites,
      captureWebPrestate, providerNativeArchiveProof }, release);
  }
  async function readStage(kind) {
    const checkpoint = release.checkpoints.find(item => item.stage === kind && item.status === 'VERIFIED');
    if (!checkpoint) throw new Error('blocked');
    return { sha256: checkpoint.expectedPostStateSha256,
      value: await readB2ReadinessCheckpoint(archive, material, kind, checkpoint.expectedPostStateSha256) };
  }
  const [plan, gate, authority] = await Promise.all(['plan', 'gate', 'authority'].map(readStage));
  const { migrationPrestate: predecessor, successorCatalog } = authority.value;
  const records = successorCatalog?.records;
  if (authority.value.gateSha256 !== gate.sha256 || gate.value.planSha256 !== plan.sha256
    || authority.value.approvedSha !== material.scope.reviewedSourceSha
    || authority.value.publicContractSha256 !== material.scope.publicContractSha256
    || !/^[0-9a-f]{64}$/u.test(plan.value.remote_migration_inventory_sha256 ?? '')
    || predecessor?.ledgerSha256 !== plan.value.remote_migration_inventory_sha256
    || successorCatalog?.schemaVersion !== 2 || !Array.isArray(records)
    || records.length !== B2_AUTHORITY_CATALOG_RECORD_COUNT_V2) throw new Error('blocked');
  const database = records.filter(record => record.kind !== 'function_inventory');
  if (database.length !== B2_AUTHORITY_DATABASE_RECORD_COUNT_V2) throw new Error('blocked');
  const catalogSha256 = sha256Hex(canonicalJson(database));
  const expectedPostStateSha256 = sha256Hex(b2ReadinessCheckpointBytes(material, stage, {
    authoritySha256: authority.sha256, catalogSha256,
  }));
  const capture = () => captureProgress({ predecessor, successorCatalog });
  const control = createB2ReleaseConsentControl(store, { verifyEffect: async intent => {
    if (intent.stage !== stage || intent.releaseId !== releaseId
      || intent.expectedPostStateSha256 !== expectedPostStateSha256) return null;
    const observed = await capture();
    if (observed.state === 'UNCHANGED' && observed.ledgerSha256 === predecessor.ledgerSha256) return null;
    if (observed.state !== 'VERIFIED' || observed.catalog?.count !== database.length
      || observed.catalog?.sha256 !== catalogSha256) throw new Error('blocked');
    return expectedPostStateSha256;
  } });
  if (!release.checkpoints.some(item => item.stage === stage)) {
    const observed = await capture();
    if (observed.state !== 'UNCHANGED' || observed.ledgerSha256 !== predecessor.ledgerSha256) throw new Error('blocked');
  }
  const checkpoint = await control.executeMigrationStage(approval, { stage, runId: execution.runId,
    runAttempt: execution.runAttempt, minimumValidityMs, expectedPostStateSha256 }, renewal, async (permit, dispatch) => {
    const verifyMutation = async ({ minimumValidityMs: required }) => {
      await verifyRun();
      const observed = await capture();
      if (observed.state !== 'UNCHANGED' || observed.ledgerSha256 !== predecessor.ledgerSha256) throw new Error('blocked');
      await control.verifyActiveReservation(permit, renewal, Math.max(minimumValidityMs, required));
    };
    const dispatchApply = (prepareLaunch, { minimumValidityMs: required }) => dispatch(async () => {
      await control.verifyActiveReservation(permit, renewal, Math.max(minimumValidityMs, required));
      return prepareLaunch();
    });
    await verifyMutation({ minimumValidityMs });
    await applyMigration({ verifyMutation, dispatchApply });
  });
  return Object.freeze({ releaseId, checkpoint });
}

async function readB2PersistentFunctionChain({ material, release, archive, verifyPrerequisites, readRows, readback, adoption,
  providerNativeArchiveProof = false, captureProgress, verifyCatalog, reconcilingActivation = false }) {
  if (typeof providerNativeArchiveProof !== 'boolean'
    || (release.profile === CREATOR_STUDIO_PROFILE || Boolean(release.runtimeProviderArchiveProof)) !== providerNativeArchiveProof
    || release.runtimeReadbackSuccessor?.functionAdoptionSha256 !== (adoption ? B2_AI_HANDOFF_V42_ADOPTION_SHA256 : undefined)) throw new Error('blocked');
  if (adoption) verifyB2AiHandoffV42Adoption(adoption);
  const authority = release.checkpoints.find(item => item.stage === 'authority' && item.status === 'VERIFIED');
  const creator = release.profile === CREATOR_STUDIO_PROFILE;
  let migrations = release.checkpoints.find(item => item.stage === 'migrations' && item.status === 'VERIFIED');
  if (creator) {
    const chain = await readCreatorSqlChain({ material, release, archive });
    if (chain.verified.length < material.manifest.migrations.length - 1) throw new Error('blocked');
    migrations = chain.verified[material.manifest.migrations.length - 2];
    const observed = await observeCreatorSqlState({ material, captureProgress, verifyCatalog }, chain);
    const activationDispatched = reconcilingActivation && chain.next?.index === material.manifest.migrations.length - 1
      && chain.next.checkpoint?.dispatchedAt != null;
    if (observed.index !== chain.verified.length && !activationDispatched) throw new Error('blocked');
  }
  if (!authority || !migrations) throw new Error('blocked');
  const approved = await readB2ReadinessCheckpoint(archive, material, 'authority', authority.expectedPostStateSha256);
  const prestate = approved.functionPrestate;
  if (approved.approvedSha !== material.scope.reviewedSourceSha
    || approved.publicContractSha256 !== material.scope.publicContractSha256
    || prestate?.complete !== true || !Array.isArray(prestate.items) || prestate.count !== prestate.items.length
    || sha256Hex(canonicalJson(prestate.items)) !== prestate.sha256) throw new Error('blocked');

  const same = (left, right) => canonicalJson(left) === canonicalJson(right);
  const receiptKind = stage => `${stage}:provider-receipt`;
  const prior = [];
  let inventory = prestate.items;
  let previousReceipt = null;
  let selected;
  for (const contract of material.manifest.functions) {
    const stage = `function:${contract.name}`;
    const plan = planB2FunctionStage({ beforeRows: inventory, contract, profile: release.profile });
    const expected = sha256Hex(b2ReadinessCheckpointBytes(material, stage, {
      authoritySha256: authority.expectedPostStateSha256, migrationSha256: migrations.expectedPostStateSha256,
      previousReceipt, plan,
    }));
    const checkpoint = release.checkpoints.find(item => item.stage === stage);
    if (checkpoint && checkpoint.expectedPostStateSha256 !== expected) throw new Error('blocked');
    const stageAdoption = adoption?.name === plan.name ? adoption : undefined;
    if (stageAdoption && (plan.expectedVersion !== stageAdoption.plannedVersion
      || !checkpoint?.dispatchedAt)) throw new Error('blocked');
    const adoptionReceipt = stageAdoption ? { plannedVersion: stageAdoption.plannedVersion,
      observedVersion: stageAdoption.observedVersion, adoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256,
      evidenceSha256: stageAdoption.evidenceSha256 } : {};
    if (checkpoint?.status !== 'VERIFIED') {
      selected = { stage, plan, expected, checkpoint, contract, adoption: stageAdoption };
      break;
    }
    const archived = await readB2ReadinessCheckpoint(archive, material, receiptKind(stage), checkpoint.providerReceiptSha256);
    const { after } = archived.receipt ?? {};
    const archiveReadback = providerNativeArchiveProof ? verifyB2FunctionArchiveReadback(archived.receipt?.archiveReadback, {
      providerPackageSha256: after?.ezbr_sha256, version: after?.version, adoption: stageAdoption,
    }) : undefined;
    if (!after || !same(archived, { intentId: checkpoint.intentId, fence: checkpoint.fence,
      expectedPostStateSha256: expected, receipt: { name: plan.name, before: plan.before, after,
        sourceSha256: plan.sourceSha256, configSha256: plan.configSha256, ...adoptionReceipt,
        ...(archiveReadback ? { archiveReadback } : {}) } })
      || !same(after, { slug: plan.name, status: 'ACTIVE', version: stageAdoption?.observedVersion ?? plan.expectedVersion, verify_jwt: plan.verifyJwt,
        ezbr_sha256: after.ezbr_sha256 })
      || (stageAdoption && after.ezbr_sha256 !== stageAdoption.providerPackageSha256)
      || !/^[0-9a-f]{64}$/u.test(after.ezbr_sha256 ?? '') || after.ezbr_sha256 === plan.before?.ezbr_sha256) throw new Error('blocked');
    prior.push({ contract, after, adoption: stageAdoption, archiveReadback });
    inventory = [...inventory.filter(row => row.slug !== plan.name), after];
    previousReceipt = checkpoint.providerReceiptSha256;
  }
  async function verifyPriorFunctions() {
    const live = await readRows();
    if (!Array.isArray(live)) throw new Error('blocked');
    for (const { contract, after, adoption: priorAdoption, archiveReadback } of prior) {
      const matching = live.filter(row => row?.slug === after.slug);
      if (matching.length !== 1 || (providerNativeArchiveProof && typeof matching[0].id !== 'string')) throw new Error('blocked');
      const observed = await readback({ contract, inventoryRow: matching[0], expectedVersion: after.version,
        ...(priorAdoption ? { adoption: priorAdoption } : {}) });
      const observedArchiveReadback = providerNativeArchiveProof ? verifyB2FunctionArchiveReadback(observed?.archiveReadback, {
        providerPackageSha256: after.ezbr_sha256, version: after.version, functionId: matching[0].id, adoption: priorAdoption,
      }) : undefined;
      if (archiveReadback) verifyB2FunctionArchiveReadbackMatch(archiveReadback, observedArchiveReadback);
      if (!same(observed, { name: after.slug, version: after.version, verifyJwt: after.verify_jwt,
        sourceSha256: contract.source_sha256, providerPackageSha256: after.ezbr_sha256,
        ...(priorAdoption ? { adoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256, evidenceSha256: priorAdoption.evidenceSha256 } : {}),
        ...(observedArchiveReadback ? { archiveReadback: observedArchiveReadback } : {}) })) throw new Error('blocked');
    }
  }
  const prerequisites = { authority: approved, authoritySha256: authority.expectedPostStateSha256, migrations };
  const database = await verifyPrerequisites(prerequisites);
  await verifyPriorFunctions();
  if (!selected) {
    const live = await readRows();
    const normalize = rows => rows.map(({ slug, status, version, verify_jwt, ezbr_sha256 }) =>
      ({ slug, status, version, verify_jwt, ezbr_sha256 })).sort((a, b) => a.slug.localeCompare(b.slug));
    if (!same(normalize(live), normalize(inventory))) throw new Error('blocked');
  }
  return { ...prerequisites, selected, inventory, database };
}

async function verifyB2PersistentRun(material, execution, verifyExecution) {
  const run = await verifyExecution();
  if (run?.runId !== execution.runId || run.runAttempt !== execution.runAttempt
    || run.releaseId !== material.releaseId || run.runAttempt !== 1) throw new Error('blocked');
}

/** Deploy or reconcile exactly the next approved Edge function. Each verified
 * checkpoint pins the actual provider receipt independently of its expected plan. */
export async function executeB2PersistentFunctionCheckpoint({ material, store, archive, approval, execution,
  renewal, verifyExecution, verifyPrerequisites, verifyFunction, readRows, readback, prepareLaunch, adoption,
  providerNativeArchiveProof = false, captureProgress, verifyCatalog, captureWebPrestate }) {
  if ([verifyExecution, verifyPrerequisites, verifyFunction, readRows, readback, prepareLaunch]
    .some(callback => typeof callback !== 'function' || types.isProxy(callback))) throw new Error('blocked');
  const { releaseId } = material;
  await verifyB2PersistentRun(material, execution, verifyExecution);
  const readControl = createB2ReleaseConsentControl(store);
  const release = await readControl.readReleaseProgress(approval);
  if (release.releaseId !== releaseId || release.materialSha256 !== material.sha256) throw new Error('blocked');
  const readChain = () => readB2PersistentFunctionChain({
    material, release, archive, verifyPrerequisites, readRows, readback, adoption, providerNativeArchiveProof,
    captureProgress, verifyCatalog,
  });
  const { selected, authority, authoritySha256, migrations } = await readChain();
  if (!selected) return Object.freeze({ releaseId, complete: true, checkpoint: null });
  const prerequisites = { authority, authoritySha256, migrations };
  const receiptKind = stage => `${stage}:provider-receipt`;
  const { stage, plan, expected, checkpoint, contract, adoption: stageAdoption } = selected;
  const inspect = () => reconcileB2FunctionStage({ plan, readRows, readback: target => readback({ contract, ...target }),
    ...(stageAdoption ? { adoption: stageAdoption } : {}), providerNativeArchiveProof });
  const control = createB2ReleaseConsentControl(store, { verifyEffect: async intent => {
    if (intent.stage !== stage || intent.releaseId !== releaseId || intent.expectedPostStateSha256 !== expected) throw new Error('blocked');
    const observed = await inspect();
    if (observed.state === 'UNCHANGED') return null;
    if (observed.state !== 'VERIFIED') throw new Error('blocked');
    let receipt = observed.receipt;
    if (intent.status === 'VERIFIED' && providerNativeArchiveProof) {
      const archived = await readB2ReadinessCheckpoint(archive, material, receiptKind(stage), intent.providerReceiptSha256);
      const priorArchiveReadback = verifyB2FunctionArchiveReadback(archived.receipt?.archiveReadback, {
        providerPackageSha256: receipt.after.ezbr_sha256, version: receipt.after.version, adoption: stageAdoption,
      });
      receipt = { ...receipt, archiveReadback: verifyB2FunctionArchiveReadbackMatch(priorArchiveReadback, receipt.archiveReadback) };
    }
    const bytes = b2ReadinessCheckpointBytes(material, receiptKind(stage), { intentId: intent.intentId,
      fence: intent.fence, expectedPostStateSha256: expected, receipt });
    const providerReceiptSha256 = sha256Hex(bytes);
    if (intent.status === 'VERIFIED') {
      if (intent.providerReceiptSha256 !== providerReceiptSha256
        || sha256Hex(await archive.getBySha256(providerReceiptSha256)) !== providerReceiptSha256) throw new Error('blocked');
    } else {
      await publishB2CheckpointBytes(archive, providerReceiptSha256, bytes);
    }
    return { postStateSha256: expected, providerReceiptSha256 };
  } });
  const requireBefore = async () => {
    if ((await inspect()).state !== 'UNCHANGED') throw new Error('blocked');
  };
  if (checkpoint?.dispatchedAt == null) await requireBefore();
  const minimumValidityMs = 125_000;
  const result = await control.executeFunctionStage(approval, { stage, expectedPostStateSha256: expected,
    runId: execution.runId, runAttempt: execution.runAttempt, minimumValidityMs }, renewal, (permit, dispatch) => dispatch(async () => {
    await verifyB2PersistentRun(material, execution, verifyExecution);
    if (release.profile === CREATOR_STUDIO_PROFILE) {
      await readChain();
      await verifyCreatorRollbackBeforeMutation(authority.webPrestate, captureWebPrestate);
    } else await verifyPrerequisites(prerequisites);
    await requireBefore();
    await verifyFunction(contract);
    const launch = await prepareLaunch(contract);
    if (typeof launch !== 'function' || types.isProxy(launch)) throw new Error('blocked');
    await control.verifyActiveReservation(permit, renewal, minimumValidityMs);
    return async () => {
      const deployed = await launch();
      if (deployed?.exitCode !== 0) throw new Error('blocked');
    };
  }));
  return Object.freeze({ releaseId, complete: false, checkpoint: result });
}

function verifyCreatorStudioGitSource(material, repositoryRoot) {
  const { scope } = material;
  readReviewedB2FunctionManifest(material);
  const root = realpathSync(repositoryRoot);
  if (root !== realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))) throw new Error('blocked');
  const verifySource = () => {
    const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
      cwd: root, encoding: 'utf8', stdio: 'pipe', timeout: 30_000,
    }).trim();
    const head = git('rev-parse', 'HEAD');
    const policyOnly = head !== scope.reviewedSourceSha && git('show', '-s', '--format=%P', head) === scope.reviewedSourceSha
      && git('diff', '--name-only', scope.reviewedSourceSha, head) === '.github/nelyon-production-release-policy.json';
    if ((head !== scope.reviewedSourceSha && !policyOnly)
      || git('rev-parse', scope.reviewedSourceSha + '^{tree}') !== scope.reviewedSourceTreeSha
      || git('status', '--porcelain', '--untracked-files=normal') !== ''
      || git('ls-files', '-v').split('\n').some(line => !line.startsWith('H '))
      || buildPrivateRuntimeClosure({ repositoryRoot: root, readFile: readFileSync }).closure_sha256 !== scope.runtimeClosureSha256) {
      throw new Error('blocked');
    }
  };
  verifySource();
  return root;
}

// The protected job reads the package built in the preceding public-only step.
// It never executes package scripts with provider credentials in scope.
async function readProtectedCreatorBuild(material, repositoryRoot, runtimeMaterial = material) {
  if (canonicalJson(runtimeMaterial.manifest) !== canonicalJson(material.manifest)) throw new Error('blocked');
  verifyCreatorStudioGitSource(runtimeMaterial, repositoryRoot);
  const { verifyCreatorWebArtifact } = await import('../apps/web-frontdoor/scripts/assemble.mjs');
  const verified = await verifyCreatorWebArtifact({ expectedSha256: material.manifest.web.artifactSha256,
    includeInventory: true });
  return { ...verified, approvedSha: material.scope.reviewedSourceSha, sourceSha256: material.manifest.web.sourceSha256 };
}

export function verifyCreatorStudioNpmBytes(platform, bytes) {
  // The official Node 24.21.0 bundles use CRLF on Windows and LF on Linux.
  const digest = sha256Hex(bytes);
  if ((platform === 'win32' && digest === '3ce7cba6f5128dd5f54c98b6a5036b0f850496878cc2e21044b675fe3c594e3e')
    || (platform === 'linux' && digest === '8e5f6f3429f8cdbe693cdc29904e9d5a7b127a494bd15c804bd54c7403bfcbe7')) return;
  throw new Error('blocked');
}

/** Rebuild the two SPAs from the clean, reviewed checkout. Only the public
 * Supabase configuration enters the build; deployment credentials stay out. */
export async function verifyCreatorStudioWebBuild({ material, repositoryRoot, npmEntrypoint, environment }) {
  const { scope, manifest } = material;
  const nodeRoot = path.dirname(realpathSync(process.execPath));
  const npmRoot = process.platform === 'win32' ? nodeRoot : path.resolve(nodeRoot, '..', 'lib');
  const bundledNpm = path.join(npmRoot, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (scope.profile !== CREATOR_STUDIO_PROFILE || process.versions.node !== '24.21.0'
    || (npmEntrypoint !== undefined && (!path.isAbsolute(npmEntrypoint) || path.normalize(npmEntrypoint) !== bundledNpm))
    || realpathSync(bundledNpm) !== bundledNpm) {
    throw new Error('blocked');
  }
  verifyCreatorStudioNpmBytes(process.platform, readFileSync(bundledNpm));
  const root = verifyCreatorStudioGitSource(material, repositoryRoot);
  const { resolvePublicSupabaseBuildEnv } = await import('../shared/web-deployment/publicSupabaseBuildEnv.mjs');
  const config = await resolvePublicSupabaseBuildEnv({ environment, loadFallbackFile: false });
  if (config.projectRef !== scope.projectRef) throw new Error('blocked');
  const buildEnvironment = { ...config.buildEnvironment, CI: 'true', NO_COLOR: '1', npm_config_offline: 'true' };
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TMPDIR', 'TMP', 'TEMP']) {
    if (typeof environment[key] === 'string') buildEnvironment[key] = environment[key];
  }
  for (const app of ['public-web', 'business-web']) {
    execFileSync(process.execPath, [bundledNpm, 'run', 'build'], { cwd: path.join(root, 'apps', app),
      env: buildEnvironment, stdio: 'pipe', timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  }
  const { prepareBusinessDeployment } = await import('../apps/business-web/deployment/prepare.mjs');
  await prepareBusinessDeployment();
  const { assemble, verifyCreatorWebArtifact } = await import('../apps/web-frontdoor/scripts/assemble.mjs');
  const { output } = await assemble();
  const verified = await verifyCreatorWebArtifact({ output, expectedSha256: manifest.web.artifactSha256,
    includeInventory: true });
  verifyCreatorStudioGitSource(material, root);
  return Object.freeze({ ...verified, approvedSha: scope.reviewedSourceSha, sourceSha256: manifest.web.sourceSha256 });
}

async function readCreatorWebChain(options, release) {
  const { material, archive, readWeb } = options;
  const { manifest: { web } } = material;
  const sql = await readCreatorSqlChain({ material, release, archive });
  if (sql.next) throw new Error('blocked');
  const verifyDependencies = async () => {
    const edge = await readB2PersistentFunctionChain({ ...options, release });
    if (edge.selected) throw new Error('blocked');
    return edge;
  };
  const edge = await verifyDependencies();
  const { authority } = edge;
  const { webPrestate: before } = authority;
  const versionTag = 'creator-' + material.sha256;
  const upload = release.checkpoints.find(entry => entry.stage === 'web:upload');
  const stage = upload?.status === 'VERIFIED' ? 'web:promote' : 'web:upload';
  const activationReceipt = sql.verified.at(-1).providerReceiptSha256;
  const expectedState = previousReceipt => sha256Hex(b2ReadinessCheckpointBytes(material,
    previousReceipt ? 'web:promote' : 'web:upload', { activationReceipt, web, before, versionTag, previousReceipt }));
  const expected = expectedState(upload?.providerReceiptSha256 ?? null);
  const prior = release.checkpoints.find(entry => entry.stage === stage);
  if ((upload && upload.expectedPostStateSha256 !== expectedState(null))
    || (prior && prior.expectedPostStateSha256 !== expected)) throw new Error('blocked');
  const request = Object.freeze({ worker: web.worker, route: web.route, versionTag,
    artifactSha256: web.artifactSha256, previousVersion: before.activeVersion });
  const archived = stage === 'web:promote'
    ? await readB2ReadinessCheckpoint(archive, material, 'web:upload:provider-receipt', upload.providerReceiptSha256)
    : null;
  const inspect = async (confirmation = archived?.receipt?.confirmation) => {
    const observed = await readWeb(request, confirmation);
    const { versions, versionView, deployment, activeArtifactSha256 } = observed;
    const activeVersion = parseActiveDeployment(deployment);
    if (observed.worker !== web.worker || !Array.isArray(versions)) throw new Error('blocked');
    const versionIds = versions.map(row => row.id ?? row.version_id);
    if (new Set(versionIds).size !== versionIds.length || before.versionIds.some(id => !versionIds.includes(id))) {
      throw new Error('blocked');
    }
    const additional = versionIds.filter(id => !before.versionIds.includes(id));
    if (additional.length > 1 || (stage === 'web:promote' && additional.length !== 1)) throw new Error('blocked');
    verifyCreatorWebPrestate(before, observed);
    if (additional.length === 0) {
      if (activeVersion !== before.activeVersion) throw new Error('blocked');
      return null;
    }
    const versionId = additional[0];
    const match = identifyUploadedVersion({ before: before.versionIds.map(id => ({ id })), after: versions,
      expectedTag: versionTag });
    if ((match.id ?? match.version_id) !== versionId) throw new Error('blocked');
    verifyUploadedVersionIdentity({ versionView, versionId, versionTag, buildSha256: request.artifactSha256 });
    // A version tag or even an active deployment cannot replace the upload receipt.
    if (!confirmation || confirmation.versionId !== versionId
      || (upload && confirmation.intentId !== upload.intentId)
      || observed.uploadedArtifactSha256 !== request.artifactSha256) throw new Error('blocked');
    const receipt = { ...request, versionId, confirmation };
    if (stage === 'web:upload') {
      if (activeVersion !== before.activeVersion) throw new Error('blocked');
      return receipt;
    }
    if (canonicalJson(archived) !== canonicalJson({ intentId: upload.intentId, fence: upload.fence,
      expectedPostStateSha256: upload.expectedPostStateSha256, receipt })) throw new Error('blocked');
    if (activeVersion === before.activeVersion) return { versionId, confirmation };
    if (activeVersion !== versionId || activeArtifactSha256 !== request.artifactSha256) throw new Error('blocked');
    return { ...receipt, activeVersion };
  };
  return { sql, edge, stage, prior, expected, inspect, upload, request, verifyDependencies };
}

// Use the reviewed git scope and the live read-only APIs to prepare the
// inputs to the existing postcheck. This does not grant a mutation permit.
export function createCreatorStudioReadbacks({ material, repositoryRoot, policy, environment, fetchImpl = fetch,
  previousArtifact, candidateArtifact, runtimeMaterial = material }) {
  const { scope, manifest } = material;
  if (scope.profile !== CREATOR_STUDIO_PROFILE || scope.baselineSha !== policy?.baseline?.sha
    || scope.projectRef !== policy?.supabase?.project_ref || candidateArtifact?.sha256 !== manifest.web.artifactSha256
    || sha256Hex(canonicalJson(manifest)) !== scope.manifestSha256) throw new Error('blocked');
  const functionManifest = readReviewedB2FunctionManifest(material);
  const root = realpathSync(repositoryRoot);
  // Use the policy committed with the approved release as the predecessor.
  // The separate successor verification must still authenticate current main.
  const policyBytes = execFileSync('git', ['--no-replace-objects', 'show',
    scope.reviewedSourceSha + ':.github/nelyon-production-release-policy.json'], {
    cwd: root, maxBuffer: 2 * 1024 * 1024, stdio: 'pipe', timeout: 15_000,
  });
  if (sha256Hex(policyBytes) !== scope.policySha256 || canonicalJson(jsonBytes(policyBytes)) !== canonicalJson(policy)) {
    throw new Error('blocked');
  }
  const token = environmentText(environment, 'SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u);
  // Only a complete, reviewed build can be submitted through the journal.
  // Resolve the Worker and its two imports from the approved Git tree.
  let direct;
  if (candidateArtifact.approvedSha !== undefined) {
    if (candidateArtifact.approvedSha !== scope.reviewedSourceSha
      || candidateArtifact.sourceSha256 !== manifest.web.sourceSha256
      || !Array.isArray(candidateArtifact.files) || candidateArtifact.fileCount !== candidateArtifact.files.length) {
      throw new Error('blocked');
    }
    const readSource = name => execFileSync('git', ['--no-replace-objects', 'show', scope.reviewedSourceSha + ':' + name],
      { cwd: root, maxBuffer: 2 * 1024 * 1024, stdio: 'pipe', timeout: 15_000 });
    const config = jsonBytes(readSource('apps/web-frontdoor/wrangler.jsonc'));
    if (config.name !== manifest.web.worker || config.main !== 'src/worker.mjs'
      || config.compatibility_date !== '2026-09-21' || config.workers_dev !== false || config.preview_urls !== false
      || canonicalJson(config.assets) !== canonicalJson({ directory: './dist', binding: 'ASSETS',
        html_handling: 'drop-trailing-slash', not_found_handling: '404-page', run_worker_first: true })) throw new Error('blocked');
    const names = ['apps/web-frontdoor/src/worker.mjs', 'apps/public-web/src/lib/routeContract.mjs',
      'shared/web-routing/paths.json'];
    const modules = names.map(name => ({ name, content_type: name.endsWith('.json') ? 'application/json'
      : 'application/javascript+module', content_base64: readSource(name).toString('base64') }));
    const reviewedInventory = canonicalJson(candidateArtifact.files);
    direct = { modules, readFiles: artifact => {
      if (canonicalJson(artifact.files) !== reviewedInventory) throw new Error('blocked');
      return artifact.readFiles();
    } };
  }
  const web = createCreatorStudioWebReadAdapter({ fetchImpl, previousArtifact, candidateArtifact, direct,
    token: environmentText(environment, 'CLOUDFLARE_API_TOKEN', /^[\x21-\x7e]{20,512}$/u) });
  const catalog = prepareCreatorStudioCatalog({ repositoryRoot: root, approvedSha: scope.reviewedSourceSha,
    migrations: manifest.migrations });
  const captureProgress = ({ predecessor, migrations, includeInventory = false }) => captureCreatorStudioMigrationProgress({
    token, fetchImpl, baseline: policy.baseline, migrations, predecessorSha256: predecessor.ledgerSha256, includeInventory,
  });
  const verifyCatalog = async ({ index, migrations }) => {
    if (canonicalJson(migrations) !== canonicalJson(catalog.migrations)) throw new Error('blocked');
    return (await captureCreatorStudioCatalog({ token, fetchImpl, catalog, index })).catalogSha256;
  };
  const verifyPrerequisites = async ({ authority }) => {
    const { functionPrestate, migrationPrestate, successorCatalog, webPrestate } = authority;
    verifyB2FunctionBaselinePrestate(functionPrestate.items, policy);
    verifyCreatorWebPrestate(webPrestate);
    if (webPrestate.artifactSha256 !== previousArtifact?.sha256
      || migrationPrestate.ledgerSha256 !== authority.financePrestate?.ledgerSha256) throw new Error('blocked');
    const progress = await captureProgress({ predecessor: migrationPrestate, migrations: catalog.migrations,
      includeInventory: true });
    const observed = await captureCreatorStudioCatalog({ token, fetchImpl, catalog, index: progress.index,
      expectedSha256: successorCatalog[progress.index] });
    if (!observed.matches || progress.cronSha256 !== migrationPrestate.cronSha256) throw new Error('blocked');
    return Object.freeze({ ...progress, catalog: creatorStudioCatalogReceipt(observed) });
  };
  const readRows = () => deployedFunctionRows(environment, fetchImpl);
  const readback = ({ contract, ...target }) => {
    const source = functionManifest.resources.function_contracts.find(row => row.name === contract.name);
    if (source?.source_sha256 !== contract.source_sha256 || source.verify_jwt !== contract.verify_jwt) throw new Error('blocked');
    return captureReviewedB2FunctionReadback({ ...target, projectRef: scope.projectRef,
      contract: source, profile: scope.profile, token, fetchImpl, readArchive: readB2EdgeArchive, providerNativeArchiveProof: true });
  };
  async function observePostcheck(options) {
    const { approval, execution, store } = options;
    const provider = { token, fetchImpl };
    const inputs = { ...options, material, captureProgress, verifyCatalog, verifyPrerequisites, readRows, readback,
      readWeb: web.readWeb, providerNativeArchiveProof: true };
    const proof = await readCreatorStudioPostcheckInputs(inputs);
    const { authority, database, lastMutationAt, binding } = proof;
    const { cron, ledger, catalog: expectedCreatorCatalog } = database;
    if (ledger?.sha256 !== proof.ledgerSha256 || sha256Hex(canonicalJson(cron)) !== proof.cronSha256) throw new Error('blocked');
    const observed = await captureB2ReleaseCronOperation({ ...provider, cron, after: lastMutationAt });
    if (observed === null) return null;
    const tick = verifyV2CronOperation(observed, { cron, after: lastMutationAt });
    const release = await createB2ReleaseConsentControl(store).readReleaseProgress(approval);
    const runIds = [...new Set([authority.financePrestate.runId, ...proof.mutationRunIds,
      ...release.checkpoints.map(entry => entry.runId), execution.runId])]
      .sort((left, right) => left.length - right.length || left.localeCompare(right));
    const finance = await captureB2ReleaseFinancePostcheck({ ...provider, policy, releaseId: material.releaseId,
      runIds, ledgerSha256: proof.ledgerSha256, predecessor: authority.financePrestate });
    const confirmed = await readCreatorStudioPostcheckInputs(inputs);
    if (canonicalJson(confirmed.binding) !== canonicalJson(binding)
      || canonicalJson(confirmed.database) !== canonicalJson(database)
      || canonicalJson(confirmed.web) !== canonicalJson(proof.web)) throw new Error('blocked');
    const baselineFinance = projectB2ReleaseFinancePoststate(finance, CREATOR_STUDIO_MIGRATION_NAMES.at(-1));
    return { binding, expectedCreatorCatalog, ledger, cron, tick, web: proof.web,
      finance: finance.verification, baselineFinance, inventory: proof.inventory, lastMutationAt, runIds };
  }
  const readers = { captureProgress, verifyCatalog, verifyPrerequisites, readRows, readback, observePostcheck,
    readWeb: web.readWeb, captureWebPrestate: web.captureWebPrestate, providerNativeArchiveProof: true,
    ...(web.verifyRestoration ? { verifyRestoration: web.verifyRestoration } : {}) };
  if (!direct) return Object.freeze({ ...readers, preflight: web.preflight });
  const executeWeb = options => executeB2PersistentWebCheckpoint({ ...options, ...readers, material,
    verifyArtifact: () => readProtectedCreatorBuild(material, root, runtimeMaterial),
    prepareUpload: web.prepareUpload, preparePromotion: web.preparePromotion });
  return Object.freeze({ ...readers, executeWeb });
}

// Bind the two separate web effects and all prior SQL/Edge receipts to one
// live readback. This operation makes no reservation and cannot dispatch.
export async function readCreatorStudioPostcheckInputs(options) {
  const { material, store, approval, archive, execution, verifyExecution, readWeb } = options;
  if (typeof readWeb !== 'function' || types.isProxy(readWeb)) throw new Error('blocked');
  await verifyB2PersistentRun(material, execution, verifyExecution);
  const release = await createB2ReleaseConsentControl(store).readReleaseProgress(approval);
  if (release.releaseId !== material.releaseId || release.materialSha256 !== material.sha256
    || release.profile !== CREATOR_STUDIO_PROFILE) throw new Error('blocked');
  const { sql, edge, stage, prior, expected, inspect, upload } = await readCreatorWebChain(options, release);
  if (stage !== 'web:promote' || prior?.status !== 'VERIFIED' || prior.expectedPostStateSha256 !== expected) {
    throw new Error('blocked');
  }
  const receipt = await inspect();
  if (!receipt?.activeVersion) throw new Error('blocked');
  const saved = await readB2ReadinessCheckpoint(archive, material, stage + ':provider-receipt', prior.providerReceiptSha256);
  if (canonicalJson(saved) !== canonicalJson({ intentId: prior.intentId, fence: prior.fence,
    expectedPostStateSha256: expected, receipt })) throw new Error('blocked');
  const functions = material.manifest.functions.map(row =>
    release.checkpoints.find(item => item.stage === 'function:' + row.name && item.status === 'VERIFIED'));
  if (functions.some(item => !item)) throw new Error('blocked');
  const mutations = [...sql.verified, ...functions, upload, prior];
  const receipts = mutations.map(item => item.providerReceiptSha256);
  if (new Set(receipts).size !== receipts.length) throw new Error('blocked');
  const binding = {
    releaseId: material.releaseId, materialSha256: material.sha256,
    approvedSha: material.scope.reviewedSourceSha, approvedTreeSha: material.scope.reviewedSourceTreeSha,
    manifestSha256: material.scope.manifestSha256, authoritySha256: edge.authoritySha256,
    migrationsSha256: sql.verified.at(-1).expectedPostStateSha256,
    migrationReceiptSha256s: sql.verified.map(item => item.providerReceiptSha256),
    functionReceiptSha256s: functions.map(item => item.providerReceiptSha256),
    webReceiptSha256s: [upload.providerReceiptSha256, prior.providerReceiptSha256],
  };
  const web = { worker: receipt.worker, route: receipt.route, versionId: receipt.versionId,
    artifactSha256: receipt.artifactSha256 };
  const lastMutationAt = prior.verifiedAt;
  const mutationRunIds = [...new Set(mutations.flatMap(entry =>
    entry.webRecovery ? [entry.runId, entry.webRecovery.runId] : [entry.runId]))];
  if (!edge.database || edge.database.index !== sql.verified.length
    || edge.database.ledgerSha256 !== sql.previous.ledgerSha256
    || edge.database.cronSha256 !== sql.previous.cronSha256
    || edge.database.catalog?.sha256 !== sql.previous.catalogSha256
    || !Number.isSafeInteger(edge.database.catalog.count) || edge.database.catalog.count < 1) {
    throw new Error('blocked');
  }
  return { binding, web, lastMutationAt, mutationRunIds, database: edge.database,
    ledgerSha256: sql.previous.ledgerSha256, catalogSha256: sql.previous.catalogSha256,
    cronSha256: sql.previous.cronSha256, inventory: edge.inventory, authority: edge.authority,
    authoritySha256: edge.authoritySha256 };
}

/** The two Cloudflare effects use the same consent and journal as SQL/Edge.
 * Upload is never evidence of promotion. The active version and its served
 * bytes must be verified independently, including on reconciliation. */
export async function executeB2PersistentWebCheckpoint(options) {
  const { material, store, archive, approval, execution, renewal, verifyExecution,
    verifyArtifact, readWeb, prepareUpload, preparePromotion } = options;
  if ([verifyArtifact, readWeb, prepareUpload, preparePromotion].some(value =>
    typeof value !== 'function' || types.isProxy(value))) throw new Error('blocked');
  const { releaseId, manifest: { web } } = material;
  await verifyB2PersistentRun(material, execution, verifyExecution);
  const release = await createB2ReleaseConsentControl(store).readReleaseProgress(approval);
  if (release.releaseId !== releaseId || release.materialSha256 !== material.sha256
    || release.profile !== CREATOR_STUDIO_PROFILE) throw new Error('blocked');
  const { stage, expected, inspect, request, verifyDependencies } = await readCreatorWebChain(options, release);
  let confirmation;
  const control = createB2ReleaseConsentControl(store, { verifyEffect: async intent => {
    if (intent.releaseId !== releaseId || intent.stage !== stage || intent.expectedPostStateSha256 !== expected) {
      throw new Error('blocked');
    }
    await verifyDependencies();
    const receipt = await inspect(confirmation);
    if (!receipt || (stage === 'web:promote' && !receipt.activeVersion)) return null;
    const bytes = b2ReadinessCheckpointBytes(material, stage + ':provider-receipt', {
      intentId: intent.intentId, fence: intent.fence, expectedPostStateSha256: expected, receipt,
    });
    const providerReceiptSha256 = sha256Hex(bytes);
    if (intent.status === 'VERIFIED') {
      if (intent.providerReceiptSha256 !== providerReceiptSha256
        || !(await archive.getBySha256(providerReceiptSha256)).equals(bytes)) throw new Error('blocked');
    } else await publishB2CheckpointBytes(archive, providerReceiptSha256, bytes);
    return { postStateSha256: expected, providerReceiptSha256 };
  } });
  const minimumValidityMs = 125_000;
  const checkpoint = await control.executeWebStage(approval, { stage, runId: execution.runId,
    runAttempt: execution.runAttempt, minimumValidityMs, expectedPostStateSha256: expected }, renewal,
  (permit, dispatch) => dispatch(async () => {
    const artifact = await verifyArtifact({ expectedSha256: web.artifactSha256 });
    if (artifact?.sha256 !== web.artifactSha256 || artifact.approvedSha !== material.scope.reviewedSourceSha
      || artifact.sourceSha256 !== web.sourceSha256 || !Number.isSafeInteger(artifact.fileCount) || artifact.fileCount < 1) {
      throw new Error('blocked');
    }
    const observed = await inspect();
    if (stage === 'web:upload' ? observed !== null : !observed || observed.activeVersion) throw new Error('blocked');
    const context = Object.freeze({ intentId: permit.intentId, artifact, confirmation: observed?.confirmation,
      verifyBeforeAttachment: async () => {
        if (stage !== 'web:upload' || await inspect() !== null) throw new Error('creator_web_version_inventory_changed');
      },
      verifyMutation: async () => {
        await verifyB2PersistentRun(material, execution, verifyExecution);
        await control.verifyActiveDispatch(permit, renewal, minimumValidityMs);
      } });
    const launch = stage === 'web:upload' ? await prepareUpload(request, context)
      : await preparePromotion(Object.freeze({ ...request, versionId: observed.versionId }), context);
    if (typeof launch !== 'function' || types.isProxy(launch)) throw new Error('blocked');
    await verifyB2PersistentRun(material, execution, verifyExecution);
    await verifyDependencies();
    if (canonicalJson(await inspect()) !== canonicalJson(observed)) throw new Error('blocked');
    await control.verifyActiveReservation(permit, renewal, minimumValidityMs);
    return async () => {
      const acknowledgement = await launch();
      if (stage === 'web:upload') {
        if (acknowledgement?.intentId !== permit.intentId) throw new Error('blocked');
        confirmation = acknowledgement;
      }
    };
  }));
  return Object.freeze({ releaseId, checkpoint });
}

const B2_TERMINAL_RESULTS = Object.freeze({
  postcheck: 'POSTCHECK_VERIFIED',
  baseline: 'BASELINE_VERIFIED',
  'final-plan': 'NO_PRODUCTIVE_CHANGES',
});

function b2TerminalReceiptKind(stage) { return `${stage}:provider-receipt`; }

function bindB2BaselineDispatch(binding, pullRequest, runtimeAnchorSha = binding.approvedSha) {
  if (!pullRequest || typeof pullRequest !== 'object' || Array.isArray(pullRequest) || types.isProxy(pullRequest)
    || Object.keys(pullRequest).sort().join(',') !==
      'approvedSha,authorId,checkRunId,checkWorkflowRunId,expectedHeadSha,ownerId,policySha256,pullRequestNumber'
    || pullRequest.approvedSha !== runtimeAnchorSha || pullRequest.ownerId === pullRequest.authorId
    || !/^[0-9a-f]{40}$/u.test(pullRequest.expectedHeadSha ?? '')
    || [binding.approvedSha, runtimeAnchorSha].includes(pullRequest.expectedHeadSha)
    || !/^[0-9a-f]{64}$/u.test(pullRequest.policySha256 ?? '')
    || [pullRequest.authorId, pullRequest.ownerId, pullRequest.checkRunId, pullRequest.checkWorkflowRunId, pullRequest.pullRequestNumber]
      .some(value => typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value))) throw new Error('blocked');
  return Object.freeze({ binding, pullRequest: Object.freeze({ ...pullRequest }) });
}

async function readB2TerminalReceipt({ archive, material, checkpoint, expected, binding }) {
  if (checkpoint?.status !== 'VERIFIED' || checkpoint.expectedPostStateSha256 !== expected) throw new Error('blocked');
  const kind = b2TerminalReceiptKind(checkpoint.stage);
  const value = await readB2ReadinessCheckpoint(archive, material, kind, checkpoint.providerReceiptSha256);
  if (canonicalJson(value) !== canonicalJson({
    intentId: checkpoint.intentId, fence: checkpoint.fence, binding,
    result: B2_TERMINAL_RESULTS[checkpoint.stage], proof: value.proof,
    evidenceSha256: value.evidenceSha256,
  }) || !/^[0-9a-f]{64}$/u.test(value.evidenceSha256 ?? '')
    || !value.proof || typeof value.proof !== 'object' || Array.isArray(value.proof)) throw new Error('blocked');
  return value.proof;
}

/** Close one stage with a receipt from the same chain as the provider mutations.
 * Observations may be repeated. A pending read never authorizes another effect. */
export async function executeB2PersistentTerminalCheckpoint({ stage, material, store, archive, approval, execution,
  renewal, verifyExecution, verifyPrerequisites, readRows, readback, observe,
  preview = false, requireDispatched = false, readOnlyBaseline = false, prepareBaselineMerge, runtimeAnchorSha, adoption,
  providerNativeArchiveProof = false, captureProgress, verifyCatalog, readWeb }) {
  const creator = material.scope.profile === CREATOR_STUDIO_PROFILE;
  if ((material.scope.profile !== undefined && !creator)
    || (creator && (adoption || !providerNativeArchiveProof
      || [captureProgress, verifyCatalog, readWeb].some(fn => typeof fn !== 'function' || types.isProxy(fn))))
    || !Object.hasOwn(B2_TERMINAL_RESULTS, stage)
    || ((preview || readOnlyBaseline || prepareBaselineMerge !== undefined) && stage !== 'baseline')
    || (readOnlyBaseline && !requireDispatched)
    || (prepareBaselineMerge !== undefined && (preview || requireDispatched
      || typeof prepareBaselineMerge !== 'function' || types.isProxy(prepareBaselineMerge)))
    || (preview && requireDispatched)
    || (requireDispatched && !['baseline', 'final-plan'].includes(stage))
    || [verifyExecution, verifyPrerequisites, readRows, readback, observe]
      .some(callback => typeof callback !== 'function' || types.isProxy(callback))) throw new Error('blocked');
  const { releaseId, scope } = material;
  if (runtimeAnchorSha !== undefined && (!/^[0-9a-f]{40}$/u.test(runtimeAnchorSha)
    || runtimeAnchorSha === scope.reviewedSourceSha)) throw new Error('blocked');
  await verifyB2PersistentRun(material, execution, verifyExecution);
  const readControl = createB2ReleaseConsentControl(store);
  const release = await readControl.readReleaseProgress(approval);
  if (release.releaseId !== releaseId || release.materialSha256 !== material.sha256
    || sha256Hex(canonicalJson(material.manifest)) !== scope.manifestSha256) throw new Error('blocked');
  if (release.profile !== scope.profile
    || (creator && (release.runtimeSuccessor ?? release.runtimeCorrection)?.reviewedSourceSha !== runtimeAnchorSha)) {
    throw new Error('blocked');
  }
  const chain = creator
    ? await readCreatorStudioPostcheckInputs({ material, store, archive, approval, execution,
      verifyExecution, verifyPrerequisites, readRows, readback, captureProgress, verifyCatalog, readWeb, providerNativeArchiveProof })
    : await readB2PersistentFunctionChain({ material, release, archive, verifyPrerequisites, readRows, readback,
      adoption, providerNativeArchiveProof });
  if (chain.selected) throw new Error('blocked');
  const checkpoints = material.manifest.functions.map(item =>
    release.checkpoints.find(checkpoint => checkpoint.stage === `function:${item.name}`));
  const mutationRunIds = creator ? chain.mutationRunIds : [chain.migrations, ...checkpoints].map(item => item.runId);
  const originalFinanceRun = chain.authority.financePrestate?.runId;
  const runIds = [...new Set([...mutationRunIds, ...release.checkpoints.map(item => item.runId), execution.runId,
    ...(originalFinanceRun ? [originalFinanceRun] : [])])]
    .sort((left, right) => left.length - right.length || left.localeCompare(right));
  const binding = creator ? { ...chain.binding } : {
    releaseId, materialSha256: material.sha256, approvedSha: scope.reviewedSourceSha,
    approvedTreeSha: scope.reviewedSourceTreeSha, manifestSha256: scope.manifestSha256,
    authoritySha256: chain.authoritySha256, migrationsSha256: chain.migrations.expectedPostStateSha256,
    functionReceiptSha256s: checkpoints.map(item => item.providerReceiptSha256),
  };
  const terminal = {};
  const previous = {};
  let expected;
  let baselineDispatch;
  for (const kind of Object.keys(B2_TERMINAL_RESULTS)) {
    const bound = { ...binding, previous: { ...previous } };
    const checkpoint = release.checkpoints.find(item => item.stage === kind);
    expected = sha256Hex(b2ReadinessCheckpointBytes(material, kind, bound));
    if (kind === 'baseline' && (requireDispatched || (prepareBaselineMerge && checkpoint))) {
      if (!checkpoint || (requireDispatched && checkpoint.dispatchedAt == null)) throw new Error('blocked');
      const saved = await readB2ReadinessCheckpoint(archive, material, 'baseline-dispatch', checkpoint.expectedPostStateSha256);
      baselineDispatch = bindB2BaselineDispatch(bound, saved.pullRequest, runtimeAnchorSha);
      if (canonicalJson(saved) !== canonicalJson(baselineDispatch)) throw new Error('blocked');
      expected = checkpoint.expectedPostStateSha256;
    }
    if (kind === stage) {
      binding.previous = bound.previous;
      break;
    }
    const proof = await readB2TerminalReceipt({ archive, material, checkpoint, expected, binding: bound });
    previous[kind] = checkpoint.providerReceiptSha256;
    terminal[kind] = { proof, receiptSha256: checkpoint.providerReceiptSha256 };
  }
  const prior = release.checkpoints.find(item => item.stage === stage);
  const minimumValidityMs = 30_000;
  const verifyCurrentEvidence = evidence => verifyFreshB2ReleaseEvidence(evidence, {
    releaseId, approvedSha: scope.reviewedSourceSha, approvedTreeSha: scope.reviewedSourceTreeSha,
    minimumValidityMs, requestedAt: new Date().toISOString(),
  });
  async function capture() {
    await verifyB2PersistentRun(material, execution, verifyExecution);
    const evidence = await renewal.current(minimumValidityMs);
    verifyCurrentEvidence(evidence);
    const observation = await observe({ ...chain, binding, terminal, runIds,
      lastMutationAt: creator ? chain.lastMutationAt : checkpoints.at(-1).verifiedAt,
      baselineDispatchedAt: stage === 'baseline' ? prior?.dispatchedAt : undefined,
      baselineDispatch: baselineDispatch?.pullRequest });
    verifyCurrentEvidence(evidence);
    if (observation === null) return null;
    if (observation?.result !== B2_TERMINAL_RESULTS[stage]) throw new Error('blocked');
    if (creator && stage === 'postcheck') {
      const recorded = Object.fromEntries(Object.keys(chain.binding).map(key => [key, observation[key]]));
      if (canonicalJson(recorded) !== canonicalJson(chain.binding)
        || canonicalJson(observation.operation?.web) !== canonicalJson(chain.web)) throw new Error('blocked');
    }
    const { result, ...proof } = observation;
    return { result, proof, evidence };
  }
  if (preview) {
    await readControl.readActive(approval);
    if (prior || await capture() !== null) throw new Error('blocked');
    await readControl.readActive(approval);
    return Object.freeze({ releaseId, result: 'PENDING_EVIDENCE' });
  }
  if (readOnlyBaseline) {
    const observed = await capture();
    if (!observed) throw new Error('blocked');
    const { status: consentStatus } = await readControl.readReleaseProgress(approval);
    return Object.freeze({ releaseId, consentStatus, result: observed.result, proof: observed.proof });
  }
  if (release.status === 'REVOKED') {
    if (stage !== 'postcheck') throw new Error('blocked');
    return Object.freeze({ releaseId, result: 'REVOKED', observation: (await capture())?.result ?? 'PENDING_EVIDENCE' });
  }
  const control = createB2ReleaseConsentControl(store, { verifyEffect: async intent => {
    if (intent.stage !== stage || intent.releaseId !== releaseId || intent.expectedPostStateSha256 !== expected) throw new Error('blocked');
    if (intent.status === 'VERIFIED') {
      await readB2TerminalReceipt({ archive, material, checkpoint: intent, expected, binding });
      return { postStateSha256: expected, providerReceiptSha256: intent.providerReceiptSha256 };
    }
    const observed = await capture();
    if (observed === null) return null;
    const { evidence, ...payload } = observed;
    const bytes = b2ReadinessCheckpointBytes(material, b2TerminalReceiptKind(stage), {
      intentId: intent.intentId, fence: intent.fence, binding, ...payload, evidenceSha256: evidence.evidenceSha256,
    });
    const providerReceiptSha256 = sha256Hex(bytes);
    await publishB2CheckpointBytes(archive, providerReceiptSha256, bytes);
    verifyCurrentEvidence(evidence);
    return { postStateSha256: expected, providerReceiptSha256 };
  } });
  if (prepareBaselineMerge) {
    await readControl.readActive(approval);
    if (prior?.dispatchedAt != null) return Object.freeze({ releaseId, result: 'BASELINE_RECONCILIATION_REQUIRED' });
    if (await capture() !== null) throw new Error('blocked');
    const { pullRequest, launch } = await prepareBaselineMerge();
    const descriptor = bindB2BaselineDispatch(binding, pullRequest, runtimeAnchorSha);
    if (typeof launch !== 'function' || types.isProxy(launch)) throw new Error('blocked');
    const bytes = b2ReadinessCheckpointBytes(material, 'baseline-dispatch', descriptor);
    expected = sha256Hex(bytes);
    await readControl.readActive(approval);
    await publishB2CheckpointBytes(archive, expected, bytes);
    if (prior && !await control.releaseReservation(approval, prior)) throw new Error('blocked');

    const evidence = await renewal.current(minimumValidityMs);
    const permit = await control.admit(approval, { stage, expectedPostStateSha256: expected,
      runId: execution.runId, runAttempt: execution.runAttempt, minimumValidityMs, evidence });
    await verifyB2PersistentRun(material, execution, verifyExecution);
    await control.verifyActiveReservation(permit, renewal, minimumValidityMs);
    const mergeSha = await control.dispatch(permit, async () => {
      // GitHub reports merged_at in whole seconds. Launch in a later second
      // than the durable stamp, then recheck the live permit before sending.
      await delay(1000);
      return launch(async checked => {
        const current = bindB2BaselineDispatch(binding, checked, runtimeAnchorSha).pullRequest;
        if (['approvedSha', 'ownerId', 'authorId', 'policySha256', 'pullRequestNumber', 'expectedHeadSha']
          .some(key => current[key] !== descriptor.pullRequest[key])) throw new Error('blocked');
        await verifyB2PersistentRun(material, execution, verifyExecution);
        await control.verifyActiveDispatch(permit, renewal, minimumValidityMs);
      });
    });
    return Object.freeze({ releaseId, result: 'BASELINE_RECONCILIATION_REQUIRED', mergeSha });
  }
  if (prior && prior.expectedPostStateSha256 !== expected) throw new Error('blocked');
  const checkpoint = await control.executeStage(approval, { stage, expectedPostStateSha256: expected,
    runId: execution.runId, runAttempt: execution.runAttempt, minimumValidityMs }, renewal, () => {});
  return Object.freeze({ releaseId, checkpoint, result: checkpoint.status === 'VERIFIED'
    ? B2_TERMINAL_RESULTS[stage] : 'PENDING_EVIDENCE' });
}

async function observeProtectedB2Closure({ stage, material, policy, policyBytes, runtimePolicy, runtimePolicyBytes,
  runtimeSha, runtimeTreeSha, fetchImpl, token, observer, localFiles, authority, database, inventory,
  binding, terminal, runIds, lastMutationAt, prepareBaseline, baselineDispatchedAt, baselineDispatch, runtimeAnchorSha,
  postcheckRuntimeAnchorSha, web, loadPredecessor }) {
  const { previous, ...identity } = binding;
  const creator = material.scope.profile === CREATOR_STUDIO_PROFILE;
  if (creator && !web) throw new Error('blocked');
  const { releaseId, approvedSha, manifestSha256 } = identity;
  const provider = { token, fetchImpl };
  let tick;
  if (stage === 'postcheck') {
    const observed = await captureB2ReleaseCronOperation({ ...provider, cron: database.cron, after: lastMutationAt });
    if (observed === null) return null;
    tick = verifyV2CronOperation(observed, { cron: database.cron, after: lastMutationAt });
  }
  const financeEvidence = await captureB2ReleaseFinancePostcheck({ ...provider, policy, releaseId, runIds,
    ledgerSha256: database.ledgerSha256, predecessor: authority.financePrestate });
  const infrastructure = await captureB2ReleaseClosureInfrastructure({ ...provider, database, authority, policy,
    profile: material.scope.profile });
  const names = [...policy.supabase.managed_functions, creator ? 'get-published-reel-playback' : 'process-scheduled-publications'];
  const functions = projectB2BaselineFunctions(inventory, names, policy.baseline.blocked_resources);
  const finance = projectB2ReleaseFinancePoststate(financeEvidence, infrastructure.migrations.latest);
  const poststate = { ...infrastructure, ...functions, finance };
  const planSha = stage === 'final-plan' ? runtimeSha : approvedSha;
  const migrationPlan = planReadOnlyMigrations({
    projectRef: material.scope.projectRef, sourceSha: planSha, migrationsEnabled: true, localFiles,
    remoteRows: database.ledger.items.map(({ version }) => ({ version })),
    manifest: { identity: { approved_sha: planSha }, resources: { migrations: [] } },
  });
  if (migrationPlan.pending_files.length !== 0 || migrationPlan.pending_versions.length !== 0) throw new Error('blocked');
  // All database and Edge resources have already been reconciled against the
  // installed provider catalog and the independently reviewed source bytes.
  const plan = { schema_version: 1, result: 'NO PRODUCTIVE CHANGES',
    identity: { release_id: releaseId, approved_sha: planSha },
    baseline: { sha: approvedSha, origin_main_sha: runtimeSha },
    delta: { files: [], productive_change_count: 0 },
    resources: { functions: [], function_contracts: [], migrations: [], config_changed: false }, blockers: [] };
  if (stage === 'postcheck') {
    return { schemaVersion: 1, result: 'POSTCHECK_VERIFIED', ...identity,
      database: { ledgerSha256: database.ledgerSha256, catalog: database.catalog,
        migrationNamesSha256: sha256Hex(canonicalJson(infrastructure.migrations.items)) },
      operation: { tick, ...(creator ? { web } : {}), functions: material.manifest.functions.map(contract => {
        const row = inventory.find(item => item.slug === contract.name);
        return { name: row.slug, sourceSha256: contract.source_sha256, providerPackageSha256: row.ezbr_sha256,
          verifyJwt: row.verify_jwt, version: row.version };
      }) },
      finance: financeEvidence.verification, baseline: { observed_at: new Date().toISOString(), ...poststate }, plan };
  }
  const postcheck = { result: B2_TERMINAL_RESULTS.postcheck, ...terminal.postcheck.proof };
  if (creator && canonicalJson(postcheck.operation.web) !== canonicalJson(web)) throw new Error('blocked');
  verifyV2CronOperation(postcheck.operation.tick, { cron: database.cron, after: lastMutationAt });
  const postcheckReceiptSha256 = sha256Hex(canonicalJson(postcheck));
  const snapshot = { complete: true, candidate_sha: approvedSha, project_ref: material.scope.projectRef,
    source: 'owner-control-plane', workflow_runtime: false, reviewed_policy_sha256: material.scope.policySha256,
    prior_release: { kind: 'post-release', release_id: releaseId, manifest_sha256: manifestSha256,
      postcheck_evidence_sha256: postcheckReceiptSha256 }, ...postcheck.baseline };
  // Revalidate the static poststate. A legitimate concurrent transaction can
  // change commerce inventory; its attribution was checked again above.
  const stableFinance = ({ premium_transaction_count, ...stable }) => stable;
  const { observed_at, finance: historicalFinance, ...recorded } = postcheck.baseline;
  const { finance: currentFinance, ...current } = poststate;
  if (canonicalJson(current) !== canonicalJson(recorded)
    || canonicalJson(stableFinance(currentFinance)) !== canonicalJson(stableFinance(historicalFinance))) throw new Error('blocked');
  const proposal = { policy, policyBytes, material, postcheck, postcheckReceiptSha256, snapshot, owner: material.scope.owner,
    ...(creator ? { expectedCreatorCatalog: database.catalog,
      ...(stage === 'baseline' ? { installedB2Baseline: await loadPredecessor() } : {}) } : {}),
    ...(runtimeAnchorSha ? { runtimeAnchorSha } : {}),
    ...(postcheckRuntimeAnchorSha ? { postcheckRuntimeAnchorSha } : {}) };
  if (stage === 'baseline') {
    if (runtimeSha === (runtimeAnchorSha ?? approvedSha)) {
      const proposed = proposeV2VerifiedBaseline({ ...proposal, currentBaseline: policy.baseline });
      prepareBaseline(Object.freeze({ releaseId, policySha256: proposed.digest, bytes: proposed.bytes,
        approvedSha, ...(runtimeAnchorSha ? { runtimeAnchorSha } : {}),
        postcheckReceiptSha256, postcheckJournalReceiptSha256: terminal.postcheck.receiptSha256 }));
      return null;
    }
    if (baselineDispatch?.policySha256 !== sha256Hex(runtimePolicyBytes)) throw new Error('blocked');
    const { pullRequestNumber, expectedHeadSha, policySha256, authorId, ownerId } = baselineDispatch;
    const commit = await observer.verifyPersistentBaselineCommit({ approvedSha: runtimeAnchorSha ?? approvedSha, currentSha: runtimeSha,
      currentTreeSha: runtimeTreeSha, dispatchedAt: baselineDispatchedAt,
      dispatch: { pullRequestNumber, expectedHeadSha, policySha256, authorId, ownerId } });
    return verifyV2BaselineSuccessor({ ...proposal, currentBaseline: runtimePolicy.baseline,
      successorPolicyBytes: runtimePolicyBytes, commit });
  }
  verifyB2FunctionBaselinePrestate(inventory, runtimePolicy);
  const verified = verifyV2FinalPlan({ material, postcheckReceiptSha256,
    baselineReceipt: { result: B2_TERMINAL_RESULTS.baseline, ...terminal.baseline.proof },
    plan, policySha256: sha256Hex(runtimePolicyBytes), currentSha: runtimeSha, currentTreeSha: runtimeTreeSha,
    ...(runtimeAnchorSha ? { runtimeAnchorSha } : {}) });
  return { ...verified, result: B2_TERMINAL_RESULTS['final-plan'],
    financeSha256: sha256Hex(canonicalJson(financeEvidence.verification)),
    migrationPlanSha256: sha256Hex(canonicalJson(migrationPlan)) };
}

/** The recovery successor may change only reviewed release infrastructure.
 * The original product material remains the authority for every provider action. */
export function prepareProtectedB2RuntimeCorrection({ repositoryRoot, approvedSha, correctionSha, webArtifactSha256 }) {
  const root = realpathSync(repositoryRoot);
  const gitBytes = (...args) => execFileSync('git', ['--no-replace-objects', '-C', root, ...args],
    { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const git = (...args) => gitBytes(...args).toString('utf8').trim();
  const shaPattern = /^[0-9a-f]{40}$/u;
  if (![approvedSha, correctionSha].every(value => typeof value === 'string' && shaPattern.test(value))
    || approvedSha === correctionSha) throw new Error('blocked');
  const revisions = [];
  let ancestor = correctionSha;
  while (ancestor !== approvedSha && revisions.length < 10) {
    revisions.unshift(ancestor);
    ancestor = git('show', '-s', '--format=%P', ancestor);
    if (!shaPattern.test(ancestor)) throw new Error('blocked');
  }
  if (ancestor !== approvedSha) throw new Error('blocked');
  // PR 195 was integrated but never registered; PR 196 was registered for v42.
  // PR 197 repaired the exact provider path representations and was registered.
  // The registered archive transport and encoding repairs precede the single
  // reviewed provider-native archive proof successor for the same material.
  const adoption = revisions.length >= 4 ? B2_AI_HANDOFF_V42_ADOPTION : undefined;
  if (adoption && (approvedSha !== 'e84a10c6502e4b02a599bc70735a2174ac3f2662'
    || revisions[0] !== '8fa1efa5f6313a417cae65a9208e199e87d270fe'
    || revisions[1] !== '229126e98e8e9a0f7e1f27807cf8cf41ff1edc07'
    || revisions[2] !== '4ae3bb30b4819ae80b0a4a6c3121e2f0b7ecdb00')) throw new Error('blocked');
  const repair = revisions.length >= 5;
  if (repair && revisions[3] !== 'e7b55474cbb9960fb1d9e84939c654b73d903720') throw new Error('blocked');
  const archiveTransport = revisions.length >= 6;
  if (archiveTransport && revisions[4] !== 'a4e72ebc64acb73f9eb8d8e895cf8bef4ab3183c') throw new Error('blocked');
  const archiveEncoding = revisions.length >= 7;
  if (archiveEncoding && revisions[5] !== 'bb4058d0188f7f114ca2633791018ebb3f5ab1b7') throw new Error('blocked');
  const providerArchiveProof = revisions.length >= 8;
  if (providerArchiveProof && revisions[6] !== 'c43ff57cc2bf4721e362acc2aebe88e8f22cd4f7') throw new Error('blocked');
  const postcheckRpcRepair = revisions.length >= 9;
  if (postcheckRpcRepair && revisions[7] !== '609012d130fbe5919eb56bf66750f1cbff97cfeb') throw new Error('blocked');
  const baselineProviderRepair = revisions.length === 10;
  if (baselineProviderRepair && revisions[8] !== '7e8ab28aed1f619f3791f3a9aa3b18efed5859e2') throw new Error('blocked');
  const allowed = new Set([
    '.github/workflows/nelyon-production-release.yml',
    'scripts/nelyon-private-authority-cli.mjs',
    'scripts/nelyon-private-authority-issuer.mjs',
    'scripts/nelyon-production-release.mjs',
    'scripts/nelyon-production-snapshot-adapter.mjs',
    'scripts/prove-web-control-centers-b2-disposable.mjs',
    'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
    'tests/nelyonB2JournalHistory.test.mjs',
    'tests/nelyonPrivateAuthorityCli.test.mjs',
    'tests/nelyonPrivateAuthorityWorkflow.test.mjs',
    'tests/nelyonProductionReleaseGate.test.mjs',
    'tests/nelyonProductionSnapshotAdapter.test.mjs',
    'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  ]);
  const successorAllowed = new Set([
    '.github/workflows/nelyon-production-release.yml',
    'scripts/nelyon-b2-explicit-connection.mjs',
    'scripts/nelyon-private-authority-cli.mjs',
    'scripts/nelyon-private-authority-issuer.mjs',
    'scripts/nelyon-production-snapshot-adapter.mjs',
    'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
    'tests/nelyonB2JournalHistory.test.mjs',
    'tests/nelyonB2ExplicitConnection.test.mjs',
    'tests/nelyonPrivateAuthorityCli.test.mjs',
    'tests/nelyonPrivateAuthorityWorkflow.test.mjs',
    'tests/nelyonProductionSnapshotAdapter.test.mjs',
    'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  ]);
  const readbackAllowed = new Set([
    '.github/workflows/nelyon-production-release.yml',
    'scripts/nelyon-private-authority-cli.mjs',
    'scripts/nelyon-private-authority-issuer.mjs',
    'scripts/nelyon-production-snapshot-adapter.mjs',
    'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
    'tests/nelyonB2JournalHistory.test.mjs',
    'tests/nelyonPrivateAuthorityCli.test.mjs',
    'tests/nelyonProductionSnapshotAdapter.test.mjs',
    'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  ]);
  function verifyChangedPaths(from, to, allowedPaths) {
    const changes = gitBytes('diff', '--name-status', '--no-renames', '-z', from, to).toString('utf8').split('\0');
    if (changes.length < 3 || changes.pop() !== '' || changes.length % 2 !== 0) throw new Error('blocked');
    for (let index = 0; index < changes.length; index += 2) {
      if (changes[index] !== 'M' || !allowedPaths.has(changes[index + 1])) throw new Error('blocked');
    }
  }
  const adoptionAllowed = new Set([...readbackAllowed,
    'scripts/nelyon-b2-explicit-connection.mjs',
    'scripts/nelyon-b2-function-deployment-proof.mjs',
    'tests/nelyonB2ExplicitConnection.test.mjs',
    'tests/nelyonB2PrivateRuntimeEndToEnd.test.mjs',
  ]);
  const repairAllowed = new Set([
    '.github/workflows/nelyon-production-release.yml',
    'scripts/nelyon-b2-explicit-connection.mjs',
    'scripts/nelyon-b2-function-deployment-proof.mjs',
    'scripts/nelyon-private-authority-cli.mjs',
    'scripts/nelyon-private-authority-issuer.mjs',
    'scripts/nelyon-production-snapshot-adapter.mjs',
    'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
    'tests/nelyonB2ExplicitConnection.test.mjs',
    'tests/nelyonB2JournalHistory.test.mjs',
    'tests/nelyonB2PrivateRuntimeEndToEnd.test.mjs',
    'tests/nelyonProductionSnapshotAdapter.test.mjs',
    'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  ]);
  const archiveTransportAllowed = new Set([
    '.github/workflows/nelyon-production-release.yml',
    'scripts/nelyon-private-authority-cli.mjs',
    'scripts/nelyon-private-authority-issuer.mjs',
    'scripts/nelyon-production-snapshot-adapter.mjs',
    'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
    'tests/nelyonB2JournalHistory.test.mjs',
    'tests/nelyonB2PrivateRuntimeEndToEnd.test.mjs',
    'tests/nelyonProductionSnapshotAdapter.test.mjs',
    'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  ]);
  const providerArchiveAllowed = new Set([...archiveTransportAllowed,
    'scripts/nelyon-b2-explicit-connection.mjs',
    'tests/nelyonB2ExplicitConnection.test.mjs',
  ]);
  const baselineProviderAllowed = new Set([
    '.github/workflows/nelyon-production-release.yml',
    'scripts/nelyon-private-authority-cli.mjs',
    'scripts/nelyon-private-authority-issuer.mjs',
    'scripts/nelyon-production-release.mjs',
    'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
    'tests/nelyonB2JournalHistory.test.mjs',
    'tests/nelyonB2PrivateRuntimeEndToEnd.test.mjs',
    'tests/nelyonProductionReleaseGate.test.mjs',
    'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  ]);
  const allowedLinks = [allowed, successorAllowed, readbackAllowed, adoptionAllowed, repairAllowed,
    archiveTransportAllowed, archiveTransportAllowed, providerArchiveAllowed, archiveTransportAllowed, baselineProviderAllowed];
  const lineage = [approvedSha, ...revisions];
  const creator = webArtifactSha256 !== undefined && webArtifactSha256 !== '';
  if (creator) {
    if (revisions.length > 2 || !/^[0-9a-f]{64}$/u.test(webArtifactSha256)) throw new Error('blocked');
    verifyChangedPaths(approvedSha, revisions[0], new Set([
      '.github/workflows/nelyon-production-release.yml',
      'scripts/nelyon-private-authority-cli.mjs', 'scripts/nelyon-private-authority-issuer.mjs',
      'scripts/nelyon-production-snapshot-adapter.mjs', 'scripts/nelyon-production-release.mjs',
      'tests/nelyonB2AuthorityObservation.test.mjs', 'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
      'tests/nelyonB2JournalHistory.test.mjs', 'tests/nelyonB2Compiler.test.mjs',
      'tests/nelyonProductionReleaseGate.test.mjs', 'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
    ]));
    if (revisions.length === 2) {
      if (approvedSha !== '62c1190d5cab14bcd575136ce7efe52f360c386d'
        || revisions[0] !== '00803276b62e927ee507b60611120a0d2ad13c21') throw new Error('blocked');
      verifyChangedPaths(revisions[0], revisions[1], new Set([
        '.github/workflows/nelyon-production-release.yml', 'scripts/nelyon-admin-production-release.mjs',
        'scripts/nelyon-private-authority-cli.mjs', 'scripts/nelyon-private-authority-issuer.mjs',
        'tests/nelyonAdminWebProtectedRelease.test.mjs', 'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
        'tests/nelyonB2JournalHistory.test.mjs', 'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
      ]));
    }
  } else {
    for (const [index, revision] of revisions.entries()) verifyChangedPaths(lineage[index], revision, allowedLinks[index]);
  }
  const prepare = source => creator
    ? prepareProtectedB2ReleaseMaterial({ repositoryRoot: root, approvedSha: source, webArtifactSha256 })
    : prepareB2ReleaseMaterialScope({ repositoryRoot: root, approvedSha: source,
      approvedTreeSha: git('rev-parse', source + '^{tree}'), integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA });
  const [material, ...reviewedMaterials] = lineage.map(prepare);
  const correctedMaterial = reviewedMaterials.at(-1);
  const runtimeFields = new Set(['reviewedSourceSha', 'reviewedSourceTreeSha', 'publicContractSha256', 'runtimeClosureSha256']);
  const stableScope = scope => Object.fromEntries(Object.entries(scope).filter(([key]) => !runtimeFields.has(key)));
  function verifyMaterialTransition(previous, next) {
    if (previous.releaseId === next.releaseId
      || canonicalJson(stableScope(previous.scope)) !== canonicalJson(stableScope(next.scope))
      || canonicalJson(previous.manifest) !== canonicalJson(next.manifest)
      || previous.scope.runtimeClosureSha256 === next.scope.runtimeClosureSha256) throw new Error('blocked');
  }
  const materialLineage = [material, ...reviewedMaterials];
  for (const [index, reviewed] of reviewedMaterials.entries()) verifyMaterialTransition(materialLineage[index], reviewed);
  if (new Set(materialLineage.map(item => item.scope.runtimeClosureSha256)).size !== materialLineage.length) throw new Error('blocked');
  return Object.freeze({ material,
    ...(reviewedMaterials.length >= 2 ? { firstCorrectedMaterial: reviewedMaterials[0] } : {}),
    ...(reviewedMaterials.length >= 3 ? { secondCorrectedMaterial: reviewedMaterials[1] } : {}),
    ...(adoption ? { adoption, functionAdoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256 } : {}),
    ...(repair ? { thirdCorrectedMaterial: reviewedMaterials[3] } : {}),
    ...(archiveTransport ? { fourthCorrectedMaterial: reviewedMaterials[4] } : {}),
    ...(archiveEncoding ? { fifthCorrectedMaterial: reviewedMaterials[5] } : {}),
    ...(providerArchiveProof ? { sixthCorrectedMaterial: reviewedMaterials[6], providerArchiveProof: true } : {}),
    ...(postcheckRpcRepair ? { seventhCorrectedMaterial: reviewedMaterials[7], postcheckRpcRepair: true } : {}),
    ...(baselineProviderRepair ? { eighthCorrectedMaterial: reviewedMaterials[8], baselineProviderRepair: true } : {}),
    correctedMaterial });
}

/** A protected invocation can act only on the checkpoint named by its authenticated job. */
async function executeProtectedB2PersistentStage({ environment, repositoryRoot, fetchImpl = fetch }, stage, ownerMode) {
  const env = (name, pattern) => environmentText(environment, name, pattern);
  const shaPattern = /^[0-9a-f]{40}$/u;
  const sha = env('INPUT_APPROVED_SHA', shaPattern);
  const ownerPreflight = ownerMode !== undefined;
  const readOnlyBaseline = ownerMode === 'READBACK';
  const isTerminal = Object.hasOwn(B2_TERMINAL_RESULTS, stage);
  const releaseId = env('INPUT_RELEASE_ID', /^nelyon-b2-v2-[0-9a-f]{64}$/u);
  const repository = ownerPreflight ? 'andressan101989/ClipDAG-9bh0w4-26004-20260525'
    : env('GITHUB_REPOSITORY', /^andressan101989\/ClipDAG-9bh0w4-26004-20260525$/u);
  const workflowPath = '.github/workflows/nelyon-production-release.yml';
  const root = realpathSync(repositoryRoot);
  const gitBytes = (...args) => execFileSync('git', ['--no-replace-objects', '-C', root, ...args],
    { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const git = (...args) => gitBytes(...args).toString('utf8').trim();
  const policyPath = '.github/nelyon-production-release-policy.json';
  const runtimeSha = readOnlyBaseline ? env('INPUT_BASELINE_SUCCESSOR_SHA', shaPattern)
    : ownerPreflight ? git('rev-parse', 'HEAD') : env('GITHUB_SHA', shaPattern);
  const runtimeTreeSha = git('rev-parse', 'HEAD^{tree}');
  if (process.versions.node !== '24.21.0'
    || (!ownerPreflight && (env('GITHUB_EVENT_NAME', /^workflow_dispatch$/u) !== 'workflow_dispatch'
      || env('GITHUB_REF', /^refs\/heads\/main$/u) !== 'refs/heads/main'
      || env('GITHUB_WORKFLOW_REF', /^.{1,1024}$/u) !== repository + '/' + workflowPath + '@refs/heads/main'))
    || git('rev-parse', 'HEAD') !== runtimeSha
    || env('INPUT_CONFIRMATION', /^RELEASE_V2_(PLAN|GATE|AUTHORITY|MIGRATIONS|FUNCTIONS|WEB|POSTCHECK|BASELINE|BASELINE_PREFLIGHT|BASELINE_PROMOTE|BASELINE_READBACK|FINAL_PLAN)_ONLY$/u)
      !== (ownerPreflight ? `RELEASE_V2_BASELINE_${ownerMode}_ONLY` : `RELEASE_V2_${stage.toUpperCase().replace('-', '_')}_ONLY`)) throw new Error('blocked');
  let runtimeAnchor = sha;
  let hasSuccessor = false;
  if (runtimeSha !== sha) {
    const parent = git('show', '-s', '--format=%P', runtimeSha);
    if (!shaPattern.test(parent)) throw new Error('blocked');
    const policyOnly = gitBytes('diff', '--name-only', '-z', parent, runtimeSha).toString('utf8') === policyPath + '\0';
    if (policyOnly && ['baseline', 'final-plan'].includes(stage)) {
      runtimeAnchor = parent;
      hasSuccessor = true;
    } else {
      if (!['migrations', 'functions', 'web', 'postcheck', 'baseline'].includes(stage)) throw new Error('blocked');
      runtimeAnchor = runtimeSha;
    }
  }
  if ((stage === 'final-plan' || readOnlyBaseline) && !hasSuccessor) throw new Error('blocked');
  const correction = runtimeAnchor === sha ? null : prepareProtectedB2RuntimeCorrection({
    repositoryRoot: root, approvedSha: sha, correctionSha: runtimeAnchor,
    webArtifactSha256: environment.INPUT_CREATOR_WEB_ARTIFACT_SHA256,
  });
  if (correction?.baselineProviderRepair && !['baseline', 'final-plan'].includes(stage)) throw new Error('blocked');
  if (correction?.postcheckRpcRepair && !['postcheck', 'baseline', 'final-plan'].includes(stage)) throw new Error('blocked');
  const material = correction?.material ?? prepareProtectedB2ReleaseMaterial({ repositoryRoot: root,
    approvedSha: sha, webArtifactSha256: environment.INPUT_CREATOR_WEB_ARTIFACT_SHA256 });
  const creator = material.scope.profile === CREATOR_STUDIO_PROFILE;
  if (stage === 'web' && !creator) throw new Error('blocked');
  const runtimeClosure = correction?.correctedMaterial.scope.runtimeClosureSha256 ?? material.scope.runtimeClosureSha256;
  if (material.releaseId !== releaseId || runtimeClosure !== env('PROTECTED_CLOSURE', /^[0-9a-f]{64}$/u)) throw new Error('blocked');
  if (ownerPreflight && (realpathSync(fileURLToPath(import.meta.url)) !== realpathSync(path.join(root,
    'scripts', 'nelyon-private-authority-cli.mjs'))
    || buildPrivateRuntimeClosure({ repositoryRoot: root, readFile: readFileSync }).closure_sha256 !== runtimeClosure)) throw new Error('blocked');
  const { schemaVersion, kind, owner, branch, operations, ...materialInput } = material.scope;
  const policyBytes = gitBytes('show', `${sha}:${policyPath}`);
  const runtimePolicyBytes = boundedRead(path.join(root, policyPath), 2 * 1024 * 1024);
  const committedRuntimePolicyBytes = hasSuccessor ? gitBytes('show', `${runtimeSha}:${policyPath}`) : policyBytes;
  if (sha256Hex(policyBytes) !== material.scope.policySha256
    || !runtimePolicyBytes.equals(committedRuntimePolicyBytes)
    || sha256Hex(readOnlyBaseline ? policyBytes : runtimePolicyBytes)
      !== env('NELYON_RELEASE_POLICY_SHA256', /^[0-9a-f]{64}$/u)) throw new Error('blocked');
  // Material preparation validated this exact policy before binding its digest.
  const policy = jsonBytes(policyBytes);
  const runtimePolicy = hasSuccessor ? jsonBytes(runtimePolicyBytes) : policy;
  if (hasSuccessor) validatePolicy(runtimePolicy);
  const githubToken = env(ownerPreflight ? 'NELYON_BASELINE_GITHUB_OWNER_READ_TOKEN' : 'GITHUB_TOKEN', /^[\x21-\x7e]{1,2048}$/u);
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl, repository, workflowPath,
    githubToken, apiOrigin: 'https://api.github.com' });
  const executionInput = { materialInput, stage,
    runId: env(ownerPreflight ? 'INPUT_BASELINE_PREVIEW_RUN_ID' : 'GITHUB_RUN_ID', /^[1-9][0-9]*$/u),
    dispatcherId: env('NELYON_RELEASE_DISPATCHER_ID', /^[1-9][0-9]*$/u),
    ...(ownerPreflight ? { completedBaselinePreview: true } : {}),
    ...(correction ? { runtimeCorrectionSha: runtimeAnchor } : {}),
    ...(readOnlyBaseline ? { observedBaselineSuccessorSha: runtimeSha }
      : hasSuccessor ? { closureCommitSha: runtimeSha } : {}) };
  const execution = await observer.verifyPersistentExecutionRun(executionInput);
  const { r2Config, store } = createProtectedB2JournalRuntime({ environment, fetchImpl });
  const token = env('SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u);
  const workspaceFiles = readApprovedMigrationFiles({ repositoryRoot: root, approvedSha: sha });
  const localFiles = workspaceFiles
    .filter(file => file.path.startsWith('supabase/migrations/')).map(({ path, bytes }) => ({ path, content: bytes }));
  const migration = material.manifest.migration;
  const migrations = creator ? material.manifest.migrations : [
    { path: migration.path, version: migration.path.split('/').at(-1).slice(0, 14), sha256: migration.sha256 },
  ];
  const manifest = { identity: { approved_sha: sha }, resources: { migrations } };
  async function capturePlan() {
    const ledger = await captureB2ReleaseMigrationLedger({ token, fetchImpl, baseline: policy.baseline });
    const plan = planReadOnlyMigrations({ projectRef: material.scope.projectRef, sourceSha: sha,
      migrationsEnabled: true, localFiles, remoteRows: ledger.items.map(({ version }) => ({ version })), manifest });
    return Object.freeze({ ...plan, remote_migration_inventory_sha256: ledger.sha256 });
  }
  const control = createB2ReleaseConsentControl(store);
  const observationOnlyAllowed = stage === 'migrations' || stage === 'functions' || stage === 'web' || isTerminal;
  const reference = await control.readApprovalReference(materialInput).catch(error => {
    if (isTerminal) return control.readObservationReference(materialInput);
    if (observationOnlyAllowed) return control.readReconciliationReference(materialInput);
    throw error;
  });
  if (reference.environmentId !== env('NELYON_RELEASE_OWNER_CONSENT_ENVIRONMENT_ID', /^[1-9][0-9]*$/u)) throw new Error('blocked');
  if (typeof reference.evidence !== 'string') throw new Error('blocked');
  const { evidence, ...reviewReference } = reference;
  const approval = authenticateArchivedB2PersistentOwnerDecision({ materialInput, ...reviewReference,
    bytes: Buffer.from(evidence, 'base64'), dispatcherId: executionInput.dispatcherId,
    publicKeyDerBase64: env('NELYON_RELEASE_OWNER_EVIDENCE_PUBLIC_KEY', /^[A-Za-z0-9+/=]{1,256}$/u) });
  // The new runtime review authorizes only this correction, not another release.
  const correctionReference = await control.readRuntimeCorrectionReference(approval);
  const successorReference = await control.readRuntimeSuccessorReference(approval);
  const readbackSuccessorReference = await control.readRuntimeReadbackSuccessorReference(approval);
  const readbackRepairReference = await control.readRuntimeReadbackRepairReference(approval);
  const archiveTransportRepairReference = await control.readRuntimeArchiveTransportRepairReference(approval);
  const archiveEncodingRepairReference = await control.readRuntimeArchiveEncodingRepairReference(approval);
  const providerArchiveProofReference = await control.readRuntimeProviderArchiveProofReference(approval);
  const postcheckRpcRepairReference = await control.readRuntimePostcheckRpcRepairReference(approval);
  const baselineProviderRepairReference = await control.readRuntimeBaselineProviderRepairReference(approval);
  if ((correction?.baselineProviderRepair === true) !== (baselineProviderRepairReference !== null)) throw new Error('blocked');
  function authenticateTechnicalReview(reviewedMaterial, recordedReference) {
    const scope = reviewedMaterial.scope;
    if (!recordedReference || recordedReference.reviewedSourceSha !== scope.reviewedSourceSha
      || recordedReference.reviewedSourceTreeSha !== scope.reviewedSourceTreeSha
      || recordedReference.runtimeClosureSha256 !== scope.runtimeClosureSha256
      || recordedReference.materialSha256 !== reviewedMaterial.sha256) throw new Error('blocked');
    const { schemaVersion: _schema, kind: _kind, owner: _owner, branch: _branch, operations: _operations,
      ...correctedInput } = scope;
    const { evidence: signedCorrection, ...correctionReview } = recordedReference.approvalReference;
    if (typeof signedCorrection !== 'string' || correctionReview.environmentId !== reference.environmentId) throw new Error('blocked');
    return authenticateArchivedB2PersistentOwnerDecision({ materialInput: correctedInput,
      ...correctionReview, decision: 'approve', bytes: Buffer.from(signedCorrection, 'base64'),
      dispatcherId: executionInput.dispatcherId,
      publicKeyDerBase64: env('NELYON_RELEASE_OWNER_EVIDENCE_PUBLIC_KEY', /^[A-Za-z0-9+/=]{1,256}$/u) });
  }
  if (correction) {
    const firstApproval = authenticateTechnicalReview(correction.firstCorrectedMaterial ?? correction.correctedMaterial,
      correctionReference);
    await control.verifyRuntimeCorrection(approval, firstApproval);
    if (correction.firstCorrectedMaterial) {
      const successorApproval = authenticateTechnicalReview(correction.secondCorrectedMaterial ?? correction.correctedMaterial,
        successorReference);
      await control.verifyRuntimeSuccessor(approval, firstApproval, successorApproval);
      if (creator) {
        if (successorReference.webRunId !== '52063131908'
          || !['web', 'postcheck', 'baseline', 'final-plan'].includes(stage)) throw new Error('blocked');
        if (stage === 'web') await observer.verifyCreatorWebUploadFailure({ releaseId,
          dispatcherId: executionInput.dispatcherId, runId: successorReference.webRunId, sourceSha: correctionReference.reviewedSourceSha });
      }
      if (correction.secondCorrectedMaterial) {
        const readbackApproval = authenticateTechnicalReview(correction.thirdCorrectedMaterial ?? correction.correctedMaterial, readbackSuccessorReference);
        await control.verifyRuntimeReadbackSuccessor(approval, firstApproval, successorApproval, readbackApproval,
          correction.functionAdoptionSha256);
        if (correction.thirdCorrectedMaterial) {
          const repairApproval = authenticateTechnicalReview(correction.fourthCorrectedMaterial ?? correction.correctedMaterial, readbackRepairReference);
          await control.verifyRuntimeReadbackRepair(approval, firstApproval, successorApproval, readbackApproval, repairApproval,
            correction.functionAdoptionSha256);
          if (correction.fourthCorrectedMaterial) {
            const transportApproval = authenticateTechnicalReview(correction.fifthCorrectedMaterial ?? correction.correctedMaterial, archiveTransportRepairReference);
            await control.verifyRuntimeArchiveTransportRepair(approval, firstApproval, successorApproval, readbackApproval, repairApproval, transportApproval,
              correction.functionAdoptionSha256);
            if (correction.fifthCorrectedMaterial) {
              const encodingApproval = authenticateTechnicalReview(correction.sixthCorrectedMaterial ?? correction.correctedMaterial, archiveEncodingRepairReference);
              await control.verifyRuntimeArchiveEncodingRepair(approval, firstApproval, successorApproval, readbackApproval,
                repairApproval, transportApproval, encodingApproval, correction.functionAdoptionSha256);
              if (correction.sixthCorrectedMaterial) {
                const providerProofApproval = authenticateTechnicalReview(correction.seventhCorrectedMaterial ?? correction.correctedMaterial, providerArchiveProofReference);
                await control.verifyRuntimeProviderArchiveProof(approval, firstApproval, successorApproval, readbackApproval,
                  repairApproval, transportApproval, encodingApproval, providerProofApproval, correction.functionAdoptionSha256);
                if (correction.seventhCorrectedMaterial) {
                  const postcheckRepairApproval = authenticateTechnicalReview(correction.eighthCorrectedMaterial ?? correction.correctedMaterial, postcheckRpcRepairReference);
                  await control.verifyRuntimePostcheckRpcRepair(approval, firstApproval, successorApproval, readbackApproval,
                    repairApproval, transportApproval, encodingApproval, providerProofApproval, postcheckRepairApproval, correction.functionAdoptionSha256);
                  if (correction.eighthCorrectedMaterial) {
                    const baselineRepairApproval = authenticateTechnicalReview(correction.correctedMaterial, baselineProviderRepairReference);
                    await control.verifyRuntimeBaselineProviderRepair(approval, firstApproval, successorApproval, readbackApproval,
                      repairApproval, transportApproval, encodingApproval, providerProofApproval, postcheckRepairApproval,
                      baselineRepairApproval, correction.functionAdoptionSha256);
                  }
                } else if (postcheckRpcRepairReference !== null) throw new Error('blocked');
              } else if (providerArchiveProofReference !== null || postcheckRpcRepairReference !== null) throw new Error('blocked');
            } else if (archiveEncodingRepairReference !== null || providerArchiveProofReference !== null
              || postcheckRpcRepairReference !== null) throw new Error('blocked');
          } else if (archiveTransportRepairReference !== null || archiveEncodingRepairReference !== null
            || providerArchiveProofReference !== null || postcheckRpcRepairReference !== null) throw new Error('blocked');
        } else if (readbackRepairReference !== null || archiveTransportRepairReference !== null
          || archiveEncodingRepairReference !== null || providerArchiveProofReference !== null
          || postcheckRpcRepairReference !== null) throw new Error('blocked');
      } else if (readbackSuccessorReference !== null || readbackRepairReference !== null
        || archiveTransportRepairReference !== null || archiveEncodingRepairReference !== null
        || providerArchiveProofReference !== null || postcheckRpcRepairReference !== null) throw new Error('blocked');
    } else if (successorReference !== null || readbackSuccessorReference !== null || readbackRepairReference !== null
      || archiveTransportRepairReference !== null || archiveEncodingRepairReference !== null
      || providerArchiveProofReference !== null || postcheckRpcRepairReference !== null) throw new Error('blocked');
  } else if (correctionReference !== null || successorReference !== null || readbackSuccessorReference !== null
    || readbackRepairReference !== null || archiveTransportRepairReference !== null || archiveEncodingRepairReference !== null
    || providerArchiveProofReference !== null || postcheckRpcRepairReference !== null) throw new Error('blocked');
  const renewal = createB2ReleaseEvidenceRenewal({ releaseId, approvedSha: sha, approvedTreeSha: material.scope.reviewedSourceTreeSha,
    token, fetchImpl, repository, backupPolicy: policy.supabase.backup });
  const archive = createR2B2CheckpointArchive(r2Config);
  const options = { material, store, archive, approval, execution, renewal };
  if (stage === 'plan') return executeB2PersistentPlanCheckpoint({ ...options, capturePlan });
  async function inspectGatePolicy() {
    if (policy.environment.authorization_mode !== 'automatic') throw new Error('blocked');
    const verifiedRun = await observer.verifyPersistentExecutionRun(executionInput);
    if (ownerPreflight) await observer.verifyPersistentBaselinePins({
      policySha256: material.scope.policySha256, runtimeClosureSha256: runtimeClosure,
    });
    const gateInputs = await observer.readPersistentGateInputs({ runId: execution.runId, environmentName: policy.environment.name });
    if (observationOnlyAllowed && gateInputs.branchPolicies.pages[0]?.items[0]?.type !== 'branch') throw new Error('blocked');
    verifyEnvironmentSnapshot({ environment: gateInputs.environment, branchPolicies: gateInputs.branchPolicies,
      expected: { id: policy.environment.id, name: policy.environment.name, owner: policy.owner,
        branch: policy.environment.protected_branch, authorizationMode: policy.environment.authorization_mode } });
    verifyAutomaticAuthorizationHistory({ approvals: gateInputs.approvals,
      expectedRunId: execution.runId, expectedRunAttempt: execution.runAttempt });
    verifyConcurrency({ runs: gateInputs.runs, currentRunId: execution.runId });
    const autoDeploy = verifyAutoDeployExpectation({ declaration: env('SUPABASE_GITHUB_AUTO_DEPLOY_EXPECTED', /^OFF$/u),
      policy: policy.auto_deploy });
    return { verifiedRun, evidence: { environmentId: String(policy.environment.id), policySha256: material.scope.policySha256,
      baselineSha: material.scope.baselineSha, manifestSha256: material.scope.manifestSha256, autoDeploy } };
  }
  if (stage === 'gate') return executeB2PersistentGateCheckpoint({ ...options, inspectGate: async ({ plan }) => {
    if (canonicalJson(await capturePlan()) !== canonicalJson(plan)) throw new Error('blocked');
    return (await inspectGatePolicy()).evidence;
  } });
  const runtimeMaterial = correction?.correctedMaterial ?? material;
  const creatorReaders = creator ? createCreatorStudioReadbacks({ material, repositoryRoot: root, policy, environment,
    fetchImpl, runtimeMaterial, candidateArtifact: await readProtectedCreatorBuild(material, root, runtimeMaterial) }) : undefined;
  if (stage === 'web') {
    const result = await creatorReaders.executeWeb({ ...options, verifyExecution: async () => (await inspectGatePolicy()).verifiedRun });
    if (result.checkpoint.status !== 'VERIFIED') throw new Error('blocked');
    return result;
  }
  if (stage === 'migrations') {
    const result = await executeB2PersistentMigrationsCheckpoint({ ...options,
      verifyExecution: async () => (await inspectGatePolicy()).verifiedRun,
      ...(creator ? creatorReaders : { captureProgress: ({ predecessor, successorCatalog }) => captureB2ReleaseMigrationProgress({
        token, fetchImpl, policy, predecessor, successorCatalog,
      }) }),
      applyMigration: async ({ verifyMutation, dispatchApply, projection }) => {
        if (process.platform !== 'linux' || material.scope.projectRef !== policy.supabase.project_ref) throw new Error('blocked');
        const parent = realpathSync(env('RUNNER_TEMP', /^.{1,4096}$/u));
        const binarySha256 = env('NELYON_SUPABASE_CLI_SHA256', /^[0-9a-f]{64}$/u);
        const binaryPath = resolveInstalledLinuxCliBinary({
          shimPath: env('NELYON_SUPABASE_CLI_SHIM', /^\/.{1,4095}$/u), binarySha256,
        });
        const source = { repositoryRoot: root, approvedSha: sha, projection };
        const files = projection ? readApprovedMigrationFiles(source) : workspaceFiles;
        const target = projection ? { ...manifest, resources: { migrations: projection.migrations
          .filter(row => row.version === projection.targetVersion) } } : manifest;
        const workspace = createHermeticMigrationWorkspace({ parent, binaryPath, binarySha256, files });
        try {
          const verifyContext = async () => {
            verifyHermeticGitSource(workspace, source);
            verifyHermeticMigrationManifest(workspace, target);
            return { cliVersion: '2.120.0', effectiveConfigVerified: true };
          };
          const connection = { workspace, manifest: target, verifyContext, verifyMutation, token,
            projectRef: material.scope.projectRef, host: `db.${material.scope.projectRef}.supabase.co`,
            request: createB2HttpAdapter({ fetchImpl }), execute: createB2Executor({ workspace }) };
          await runB2HermeticConnection({ ...connection, phase: 'dry-run' });
          await runB2HermeticConnection({ ...connection, phase: 'apply', dispatchApply });
        } finally {
          removeHermeticMigrationWorkspace(workspace, parent);
        }
      },
    });
    if (result.checkpoint.status !== 'VERIFIED') throw new Error('blocked');
    return result;
  }
  if (stage === 'functions' || isTerminal) {
    const projectRef = material.scope.projectRef;
    if ((!ownerPreflight && process.platform !== 'linux') || projectRef !== policy.supabase.project_ref) throw new Error('blocked');
    const functionManifest = readReviewedB2FunctionManifest(material);
    const verifyFunction = contract => {
      verifyFunctionContractAtRepository({ manifest: functionManifest, functionName: contract.name, repositoryRoot: root });
      const config = parseFunctionConfig(boundedRead(path.join(root, 'supabase', 'config.toml'), 2 * 1024 * 1024).toString('utf8'));
      if (sha256Hex(canonicalJson(config[contract.name])) !== contract.config_sha256) throw new Error('blocked');
    };
    const stages = {
      ...options,
      ...(correction?.adoption ? { adoption: correction.adoption } : {}),
      providerNativeArchiveProof: correction?.providerArchiveProof === true,
      verifyExecution: async () => (await inspectGatePolicy()).verifiedRun,
      verifyPrerequisites: async ({ authority, authoritySha256, migrations }) => {
        const { migrationPrestate: predecessor, successorCatalog } = authority;
        const records = successorCatalog?.records;
        if (successorCatalog?.schemaVersion !== 2 || !Array.isArray(records)
          || records.length !== B2_AUTHORITY_CATALOG_RECORD_COUNT_V2) throw new Error('blocked');
        const database = records.filter(record => record.kind !== 'function_inventory');
        const catalogSha256 = sha256Hex(canonicalJson(database));
        const binding = b2ReadinessCheckpointBytes(material, 'migrations', { authoritySha256, catalogSha256 });
        if (database.length !== B2_AUTHORITY_DATABASE_RECORD_COUNT_V2
          || sha256Hex(binding) !== migrations.expectedPostStateSha256) throw new Error('blocked');
        const observed = await captureB2ReleaseMigrationProgress({ token, fetchImpl, policy, predecessor, successorCatalog });
        if (observed.state !== 'VERIFIED' || observed.catalog?.count !== database.length
          || observed.catalog.sha256 !== catalogSha256) throw new Error('blocked');
        return observed;
      },
      verifyFunction,
      readRows: () => deployedFunctionRows(environment, fetchImpl),
      readback: ({ contract, ...target }) => {
        const source = functionManifest.resources.function_contracts.find(row => row.name === contract.name);
        if (source?.source_sha256 !== contract.source_sha256 || source.verify_jwt !== contract.verify_jwt) throw new Error('blocked');
        return captureReviewedB2FunctionReadback({ ...target, projectRef, contract: source, token, fetchImpl,
          readArchive: readB2EdgeArchive, providerNativeArchiveProof: correction?.providerArchiveProof === true });
      },
    };
    if (creator) Object.assign(stages, creatorReaders);
    if (isTerminal) {
      let baselineProposal;
      const baselineInput = () => {
        if (!baselineProposal) throw new Error('blocked');
        return { approvedSha: runtimeAnchor, policySha256: baselineProposal.policySha256, authorId: executionInput.dispatcherId,
          pullRequestNumber: env('INPUT_BASELINE_PR_NUMBER', /^[1-9][0-9]*$/u),
          expectedHeadSha: env('INPUT_BASELINE_PR_HEAD', shaPattern) };
      };
      const promote = ownerMode === 'PROMOTE';
      const result = await executeB2PersistentTerminalCheckpoint({ ...stages, stage,
        ...(correction ? { runtimeAnchorSha: runtimeAnchor } : {}),
        preview: stage === 'baseline' && !hasSuccessor && !promote,
        requireDispatched: (stage === 'baseline' && hasSuccessor) || stage === 'final-plan',
        readOnlyBaseline,
        observe: context => observeProtectedB2Closure({ ...context, stage, material, policy, policyBytes,
          runtimePolicy, runtimePolicyBytes, runtimeSha, runtimeTreeSha, fetchImpl, token, observer, localFiles,
          ...(correction ? { runtimeAnchorSha: runtimeAnchor } : {}),
          ...(correction?.baselineProviderRepair
            ? { postcheckRuntimeAnchorSha: correction.eighthCorrectedMaterial.scope.reviewedSourceSha } : {}),
          loadPredecessor: () => loadInstalledB2Baseline({ policy, repositoryRoot: root, environment, fetchImpl,
            reviewedMaterial: material }),
          prepareBaseline: proposal => { baselineProposal = proposal; } }),
        ...(promote ? { prepareBaselineMerge: async () => {
          const prepareMerge = createB2BaselineMergeExecutor({ fetchImpl, githubToken,
            githubMergeToken: env('NELYON_BASELINE_GITHUB_OWNER_MERGE_TOKEN', /^[\x21-\x7e]{1,2048}$/u) });
          return prepareMerge(baselineInput());
        } } : {}),
      });
      if (promote || readOnlyBaseline) return result;
      if (!baselineProposal) {
        if (ownerPreflight) throw new Error('blocked');
        return result;
      }
      // Proposal publication is not an authorization to merge. Check the
      // signed consent again even when resuming a dispatched observation.
      await control.readActive(approval);
      await verifyB2PersistentRun(material, execution, async () => (await inspectGatePolicy()).verifiedRun);
      if (ownerPreflight) {
        const verifyPullRequest = createB2BaselineMergePreflight({ fetchImpl, githubToken });
        const pullRequest = await verifyPullRequest(baselineInput());
        await control.readActive(approval);
        return Object.freeze({ releaseId, pullRequest, result: 'BASELINE_PR_READ_ONLY_PREFLIGHT' });
      }
      return Object.freeze({ ...result, result: 'BASELINE_PROMOTION_PENDING', baselineProposal });
    }
    const home = realpathSync(env('RUNNER_TEMP', /^.{1,4096}$/u));
    const binaryPath = resolveInstalledLinuxCliBinary({
      shimPath: env('NELYON_SUPABASE_CLI_SHIM', /^\/.{1,4095}$/u),
      binarySha256: env('NELYON_SUPABASE_CLI_SHA256', /^[0-9a-f]{64}$/u),
    });
    const execute = createProtectedB2FunctionExecutor({ binary: binaryPath, repositoryRoot: root,
      projectRef, token, home, execute: execFile });
    stages.prepareLaunch = contract => prepareB2FunctionLaunch({ projectRef, binaryPath, repositoryRoot: root,
      token, name: contract.name, execute, profile: material.scope.profile });
    let last = null;
    for (const ignored of material.manifest.functions) {
      const next = await executeB2PersistentFunctionCheckpoint(stages);
      if (next.complete) return Object.freeze({ releaseId, checkpoint: last, complete: true });
      if (next.checkpoint?.status !== 'VERIFIED') throw new Error('blocked');
      last = next.checkpoint;
    }
    if (!(await executeB2PersistentFunctionCheckpoint(stages)).complete) throw new Error('blocked');
    return Object.freeze({ releaseId, checkpoint: last, complete: true });
  }
  const approvedTreeSha = material.scope.reviewedSourceTreeSha;
  const prepare = createB2PersistentAuthorityPreparation({ material, approval, input: {
    repositoryRoot: root, approvedSha: sha, approvedTreeSha, integrationBaseSha: material.scope.integrationBaseSha,
  } });
  return executeB2PersistentAuthorityCheckpoint({ ...options, prepareAuthority: async ({ gate }, precedingCapture) => {
    const observation = await captureB2AuthorityObservation({ approvedSha: sha, approvedTreeSha,
      profile: material.scope.profile, backupPolicy: policy.supabase.backup, token, fetchImpl, repository });
    const prepared = await prepare(observation);
    verifyB2FunctionBaselinePrestate(prepared.functionPrestate.items, policy);
    const catalog = creator ? prepareCreatorStudioCatalog({ repositoryRoot: root, approvedSha: sha,
      migrations: material.manifest.migrations }) : undefined;
    const migrationPrestate = await captureB2ReleaseMigrationPrestate({ token, fetchImpl, policy,
      advisorBaselineItems: observation.securityAdvisor.baselineItems,
      ...(creator ? { creatorCatalog: catalog, installedB2Baseline: await loadInstalledB2Baseline({
        policy, repositoryRoot: root, environment, fetchImpl, reviewedMaterial: material }) } : {}) });
    let webPrestate;
    let advisorPredecessor;
    if (creator) {
      const progress = await captureCreatorStudioMigrationProgress({ token, fetchImpl, baseline: policy.baseline,
        migrations: catalog.migrations, predecessorSha256: migrationPrestate.ledgerSha256 });
      if (progress.index !== 0 || progress.cronSha256 !== migrationPrestate.cronSha256) throw new Error('blocked');
      const observed = await captureCreatorStudioCatalog({ token, fetchImpl, catalog, index: 0,
        expectedSha256: prepared.successorCatalog[0] });
      if (!observed.matches) throw new Error('blocked');
      advisorPredecessor = creatorStudioAdvisorPredecessor(observed);
      webPrestate = await creatorReaders.captureWebPrestate();
    }
    const freshPlan = await capturePlan();
    if (freshPlan.remote_migration_inventory_sha256 !== migrationPrestate.ledgerSha256) throw new Error('blocked');
    const freshPlanBytes = b2ReadinessCheckpointBytes(material, 'plan', freshPlan);
    if (canonicalJson(gate) !== canonicalJson({ ...(await inspectGatePolicy()).evidence,
      planSha256: sha256Hex(freshPlanBytes) })) throw new Error('blocked');
    const finance = await captureB2ReleaseFinancePrestate({ token, fetchImpl, policy, releaseId, runId: execution.runId,
      ledgerSha256: migrationPrestate.ledgerSha256 });
    const financePrestate = precedingCapture?.financePrestate ?? finance;
    // Preserve the original capture time and mutable inventory commitments.
    // Concurrent commerce can change them while the B2 predecessor stays valid.
    const stableFinance = ['schemaVersion', 'kind', 'projectRef', 'releaseId', 'ledgerSha256', 'phase',
      'baselineFinanceSha256', 'schemaSha256', 'authoritySha256', 'policySha256', 'releaseMovementBdag'];
    if (stableFinance.some(key => finance[key] !== financePrestate[key])) throw new Error('blocked');
    return { ...prepared, migrationPrestate, financePrestate, ...(creator ? { webPrestate, advisorPredecessor } : {}) };
  } });
}

export function executeProtectedB2PersistentPlan(options) {
  return executeProtectedB2PersistentStage(options, 'plan');
}

export function executeProtectedB2PersistentGate(options) {
  return executeProtectedB2PersistentStage(options, 'gate');
}

export function executeProtectedB2PersistentAuthority(options) {
  return executeProtectedB2PersistentStage(options, 'authority');
}

export function executeProtectedB2PersistentMigrations(options) {
  return executeProtectedB2PersistentStage(options, 'migrations');
}

export function executeProtectedB2PersistentFunctions(options) {
  return executeProtectedB2PersistentStage(options, 'functions');
}

export function executeProtectedB2PersistentWeb(options) {
  return executeProtectedB2PersistentStage(options, 'web');
}

export function executeProtectedB2PersistentPostcheck(options) {
  return executeProtectedB2PersistentStage(options, 'postcheck');
}

export function executeProtectedB2PersistentBaseline(options) {
  return executeProtectedB2PersistentStage(options, 'baseline');
}

export function inspectProtectedB2OwnerBaseline(options) {
  if (process.env.GITHUB_ACTIONS === 'true') throw new Error('blocked');
  return executeProtectedB2PersistentStage(options, 'baseline', 'PREFLIGHT');
}

export function promoteProtectedB2OwnerBaseline(options) {
  if (process.env.GITHUB_ACTIONS === 'true') throw new Error('blocked');
  return executeProtectedB2PersistentStage(options, 'baseline', 'PROMOTE');
}

export function inspectProtectedB2OwnerBaselineSuccessor(options) {
  if (process.env.GITHUB_ACTIONS === 'true') throw new Error('blocked');
  return executeProtectedB2PersistentStage(options, 'baseline', 'READBACK');
}

export function executeProtectedB2PersistentFinalPlan(options) {
  return executeProtectedB2PersistentStage(options, 'final-plan');
}

export async function executeAuthorityObservation({ invocation, environment, fetchImpl, repositoryRoot,
  captureImpl = captureB2AuthorityObservation, verifyImpl = verifyB2AuthorityObservation,
  prepareImpl = prepareB2AuthorityPreissuanceFromVerifiedObservation,
  nodeVersion = process.versions.node, execFileSyncImpl = execFileSync }) {
  const expectedRepository = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
  const expectedWorkflowRef = `${expectedRepository}/.github/workflows/nelyon-production-release.yml@refs/heads/main`;
  if (!invocation || typeof invocation !== 'object' || Array.isArray(invocation) || types.isProxy(invocation)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(invocation))
    || Object.getOwnPropertySymbols(invocation).length !== 0 || typeof repositoryRoot !== 'string'
    || typeof fetchImpl !== 'function' || typeof captureImpl !== 'function' || typeof verifyImpl !== 'function'
    || typeof prepareImpl !== 'function'
    || typeof execFileSyncImpl !== 'function' || nodeVersion !== '24.21.0') throw new Error('blocked');
  const invocationDescriptors = Object.getOwnPropertyDescriptors(invocation);
  if (JSON.stringify(Object.keys(invocationDescriptors).sort())
      !== JSON.stringify(['action', 'inputs', 'preissuanceOutput', 'verificationOutput'])
    || Object.values(invocationDescriptors).some(descriptor => !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
    || invocationDescriptors.action.value !== 'authority-observe') throw new Error('blocked');
  const inputs = invocationDescriptors.inputs.value;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs) || types.isProxy(inputs)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(inputs))
    || Object.getOwnPropertySymbols(inputs).length !== 0) throw new Error('blocked');
  const descriptors = Object.getOwnPropertyDescriptors(inputs);
  if (JSON.stringify(Object.keys(descriptors).sort())
      !== JSON.stringify(['approvedSha', 'approvedTree', 'integrationBaseSha', 'policy'])
    || Object.values(descriptors).some(descriptor => !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)) {
    throw new Error('blocked');
  }
  const approvedSha = descriptors.approvedSha.value;
  const approvedTreeSha = descriptors.approvedTree.value;
  if (!/^[0-9a-f]{40}$/u.test(approvedSha) || !/^[0-9a-f]{40}$/u.test(approvedTreeSha)
    || descriptors.integrationBaseSha.value !== B2_AUTHORITY_INTEGRATION_BASE_SHA
    || environmentText(environment, 'GITHUB_EVENT_NAME', /^workflow_dispatch$/u) !== 'workflow_dispatch'
    || environmentText(environment, 'GITHUB_REPOSITORY', /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u) !== expectedRepository
    || environmentText(environment, 'GITHUB_REF', /^refs\/heads\/main$/u) !== 'refs/heads/main'
    || environmentText(environment, 'GITHUB_WORKFLOW_REF', /^.{1,1024}$/u) !== expectedWorkflowRef
    || environmentText(environment, 'GITHUB_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== 'andressan101989'
    || environmentText(environment, 'GITHUB_TRIGGERING_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== 'andressan101989'
    || environmentText(environment, 'GITHUB_SHA', /^[0-9a-f]{40}$/u) !== approvedSha
    || environmentText(environment, 'NELYON_APPROVED_SHA', /^[0-9a-f]{40}$/u) !== approvedSha
    || environmentText(environment, 'NELYON_APPROVED_TREE', /^[0-9a-f]{40}$/u) !== approvedTreeSha) {
    throw new Error('blocked');
  }
  const root = realpathSync(repositoryRoot);
  const head = execFileSyncImpl('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const tree = execFileSyncImpl('git', ['-C', root, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  if (head !== approvedSha || tree !== approvedTreeSha) throw new Error('blocked');
  const expectedPolicy = path.join(root, '.github', 'nelyon-production-release-policy.json');
  const declaredPolicy = path.resolve(descriptors.policy.value);
  const policyStat = lstatSync(declaredPolicy, { throwIfNoEntry: false });
  if (declaredPolicy !== expectedPolicy || !policyStat || !policyStat.isFile() || policyStat.isSymbolicLink()
    || realpathSync(declaredPolicy) !== expectedPolicy) throw new Error('blocked');
  const policy = jsonBytes(boundedRead(declaredPolicy, 2 * 1024 * 1024));
  validatePolicy(policy);
  if (policy.owner !== 'andressan101989' || policy.repository !== expectedRepository
    || policy.supabase?.project_ref !== 'aewwdlvbwpczqyvkwvvj'
    || canonicalJson(policy.supabase?.backup) !== canonicalJson({
      max_age_seconds: 86_400, require_physical: true, required_status: 'COMPLETED',
    })) throw new Error('blocked');
  const output = safeStageOutput(environment, invocationDescriptors.verificationOutput.value);
  const expectedOutput = path.join(realpathSync(environmentText(environment, 'RUNNER_TEMP', /^.{1,4096}$/u)),
    'nelyon-b2-authority-observation', 'observation.json');
  const preissuanceOutput = safeStageOutput(environment, invocationDescriptors.preissuanceOutput.value);
  const expectedPreissuanceOutput = path.join(path.dirname(expectedOutput), 'preissuance.json');
  if (output !== expectedOutput || preissuanceOutput !== expectedPreissuanceOutput
    || preissuanceOutput === output) throw new Error('blocked');
  const observation = await captureImpl({
    approvedSha,
    approvedTreeSha,
    backupPolicy: policy.supabase.backup,
    fetchImpl,
    repository: expectedRepository,
    token: environmentText(environment, 'SUPABASE_ACCESS_TOKEN', /^[\x21-\x7e]{1,2048}$/u),
  });
  const verified = verifyImpl(observation);
  const summary = prepareImpl({ repositoryRoot: root, approvedSha, approvedTreeSha,
    integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA, observation: verified });
  const artifact = materializeB2AuthorityPreissuanceArtifact(summary,
    environmentText(environment, 'GITHUB_RUN_ID', /^[1-9][0-9]*$/u));
  writeB2AuthorityObservationMetadata({ observationOutput: output, preissuanceOutput,
    observationJson: `${canonicalJson(verified)}\n`, preissuanceJson: `${canonicalJson(artifact)}\n` });
  return SUCCESS;
}

export async function executeAuthorityIssuance({ invocation, environment, fetchImpl, repositoryRoot,
  now = () => new Date().toISOString() }) {
  const expectedRepository = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
  const expectedWorkflow = '.github/workflows/nelyon-production-release.yml';
  const expectedWorkflowRef = `${expectedRepository}/${expectedWorkflow}@refs/heads/main`;
  if (!invocation || typeof invocation !== 'object' || Array.isArray(invocation) || types.isProxy(invocation)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(invocation))
    || Object.getOwnPropertySymbols(invocation).length !== 0 || typeof repositoryRoot !== 'string'
    || typeof fetchImpl !== 'function' || typeof now !== 'function' || process.versions.node !== '24.21.0') {
    throw new Error('blocked');
  }
  const invocationDescriptors = Object.getOwnPropertyDescriptors(invocation);
  if (JSON.stringify(Object.keys(invocationDescriptors).sort())
      !== JSON.stringify(['action', 'approvedDescriptorOutput', 'inputs', 'verificationOutput'])
    || Object.values(invocationDescriptors).some(descriptor => !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
    || invocationDescriptors.action.value !== 'authority-issue') throw new Error('blocked');
  const inputs = invocationDescriptors.inputs.value;
  const expectedInputs = ['approvedSha', 'approvedTree', 'integrationBaseSha', 'observationRun',
    'observationSha256', 'policy', 'releaseId'];
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs) || types.isProxy(inputs)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(inputs))
    || JSON.stringify(Object.keys(inputs).sort()) !== JSON.stringify(expectedInputs)) throw new Error('blocked');
  const approvedSha = inputs.approvedSha;
  const approvedTreeSha = inputs.approvedTree;
  if (!/^[0-9a-f]{40}$/u.test(approvedSha) || !/^[0-9a-f]{40}$/u.test(approvedTreeSha)
    || inputs.integrationBaseSha !== B2_AUTHORITY_INTEGRATION_BASE_SHA
    || !/^[1-9][0-9]*$/u.test(inputs.observationRun)
    || !/^[0-9a-f]{64}$/u.test(inputs.observationSha256)
    || !/^b2-authority-[0-9a-f]{64}$/u.test(inputs.releaseId)
    || environmentText(environment, 'GITHUB_EVENT_NAME', /^workflow_dispatch$/u) !== 'workflow_dispatch'
    || environmentText(environment, 'GITHUB_REPOSITORY', /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u) !== expectedRepository
    || environmentText(environment, 'GITHUB_REF', /^refs\/heads\/main$/u) !== 'refs/heads/main'
    || environmentText(environment, 'GITHUB_WORKFLOW_REF', /^.{1,1024}$/u) !== expectedWorkflowRef
    || environmentText(environment, 'GITHUB_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== 'andressan101989'
    || environmentText(environment, 'GITHUB_TRIGGERING_ACTOR', /^[A-Za-z0-9-]{1,39}$/u) !== 'andressan101989'
    || environmentText(environment, 'GITHUB_SHA', /^[0-9a-f]{40}$/u) !== approvedSha
    || environmentText(environment, 'NELYON_APPROVED_SHA', /^[0-9a-f]{40}$/u) !== approvedSha
    || environmentText(environment, 'NELYON_APPROVED_TREE', /^[0-9a-f]{40}$/u) !== approvedTreeSha
    || environmentText(environment, 'GITHUB_RUN_ATTEMPT', /^1$/u) !== '1') throw new Error('blocked');
  const runId = environmentText(environment, 'GITHUB_RUN_ID', /^[1-9][0-9]*$/u);
  const root = realpathSync(repositoryRoot);
  if (execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== approvedSha
    || execFileSync('git', ['-C', root, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== approvedTreeSha) {
    throw new Error('blocked');
  }
  const expectedPolicy = path.join(root, '.github', 'nelyon-production-release-policy.json');
  if (path.resolve(inputs.policy) !== expectedPolicy || realpathSync(path.resolve(inputs.policy)) !== expectedPolicy) {
    throw new Error('blocked');
  }
  const policy = jsonBytes(boundedRead(expectedPolicy, 2 * 1024 * 1024));
  validatePolicy(policy);
  if (policy.owner !== 'andressan101989' || policy.repository !== expectedRepository) throw new Error('blocked');
  const output = safeStageOutput(environment, invocationDescriptors.verificationOutput.value);
  const expectedOutput = path.join(realpathSync(environmentText(environment, 'RUNNER_TEMP', /^.{1,4096}$/u)),
    'nelyon-b2-authority-issue', 'receipt.json');
  const approvedDescriptorOutput = safeStageOutput(environment,
    invocationDescriptors.approvedDescriptorOutput.value);
  const expectedDescriptorOutput = path.join(path.dirname(expectedOutput),
    'nelyon-web-control-centers-b2-release-descriptor.json');
  if (output !== expectedOutput || approvedDescriptorOutput !== expectedDescriptorOutput
    || approvedDescriptorOutput === output) throw new Error('blocked');

  const observer = await authorityIssuanceBoundary('OBSERVER_CONFIGURATION', async () =>
    createB2AuthorityIssuanceGithubObserver({ fetchImpl,
      githubToken: environmentText(environment, 'GITHUB_TOKEN', /^[\x21-\x7e]{1,2048}$/u),
      repository: expectedRepository, workflowPath: expectedWorkflow, apiOrigin: 'https://api.github.com' }));
  const observation = await authorityIssuanceBoundary('OBSERVATION_AUTHENTICATION', async () =>
    observer.authenticateObservation({ runId: inputs.observationRun, runAttempt: 1,
      approvedSha, approvedTreeSha, expectedObservationSha256: inputs.observationSha256 }));
  const preparation = await authorityIssuanceBoundary('AUTHORITY_PREPARATION', async () =>
    prepareB2AuthorityIssuance({ repositoryRoot: root, approvedSha, approvedTreeSha,
      integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA, observation }));
  const summary = await authorityIssuanceBoundary('PUBLIC_IDENTITY', async () => {
    const prepared = readB2AuthorityPreparationSummary(preparation);
    if (prepared.releaseId !== inputs.releaseId
      || prepared.preissuanceSha256 !== inputs.releaseId.slice('b2-authority-'.length)) throw new Error('blocked');
    return prepared;
  });
  const approval = await authorityIssuanceBoundary('OWNER_APPROVAL', async () =>
    observer.authenticateOwnerApproval({ runId, runAttempt: 1, approvedSha,
      approvedTreeSha, releaseId: inputs.releaseId, preissuanceSha256: summary.preissuanceSha256, observation }));
  const publisher = await authorityIssuanceBoundary('PUBLISHER_CONFIGURATION', async () => {
    if (environmentText(environment, 'NELYON_PRIVATE_AUTHORITY_PROVIDER', /^r2$/u) !== 'r2') {
      throw new Error('blocked');
    }
    return createR2PrivateAuthorityPublisher({
      accountId: environmentText(environment, 'NELYON_PRIVATE_AUTHORITY_R2_ACCOUNT_ID', /^[0-9a-f]{32}$/u),
      bucket: environmentText(environment, 'NELYON_PRIVATE_AUTHORITY_R2_BUCKET', /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u),
      accessKeyId: environmentText(environment, 'NELYON_PRIVATE_AUTHORITY_R2_ACCESS_KEY_ID', /^[\x21-\x7e]{1,512}$/u),
      secretAccessKey: environmentText(environment, 'NELYON_PRIVATE_AUTHORITY_R2_SECRET_ACCESS_KEY', /^[\x21-\x7e]{1,512}$/u),
      fetch: fetchImpl,
      timeoutMs: 10_000,
    });
  });
  const receipt = await authorityIssuanceBoundary('AUTHORITY_BUILD_OR_RECEIPT', async () =>
    issueB2PrivateAuthority({ preparation, observation, approval, publisher, issuedAt: now() }));
  const issuedDescriptor = await authorityIssuanceBoundary('DESCRIPTOR_MATERIALIZATION', async () => {
    const issuedDescriptor = readB2ApprovedDescriptorMaterialization(receipt);
    if (receipt.descriptor?.sha256 !== issuedDescriptor.sha256
      || receipt.descriptor?.byteLength !== issuedDescriptor.byteLength
      || receipt.descriptor?.path !== issuedDescriptor.path
      || receipt.publicContractSha256 !== summary.publicContractSha256) throw new Error('blocked');
    return issuedDescriptor;
  });
  await authorityIssuanceBoundary('METADATA_WRITE', async () =>
    writeB2AuthorityIssuanceMetadata({ descriptorOutput: approvedDescriptorOutput, receiptOutput: output,
      descriptorJson: issuedDescriptor.descriptorJson, receiptJson: `${canonicalJson(receipt)}\n` }));
  return SUCCESS;
}

const productionHost = Object.freeze({
  async execute(invocation) {
    const repositoryRoot = process.cwd();
    if (invocation.action === 'r2-access-probe') {
      return executeR2AccessProbe({ invocation, environment: copyProductionEnvironment(process.env),
        fetchImpl: globalThis.fetch, repositoryRoot });
    }
    if (invocation.action === 'authority-observe') {
      return executeAuthorityObservation({ invocation, environment: copyProductionEnvironment(process.env),
        fetchImpl: globalThis.fetch, repositoryRoot });
    }
    if (invocation.action === 'authority-issue') {
      return executeAuthorityIssuance({ invocation, environment: copyProductionEnvironment(process.env),
        fetchImpl: globalThis.fetch, repositoryRoot });
    }
    const publicInputs = loadProductionPublicInputs(invocation.inputs, repositoryRoot);
    assertProductionInvocationIdentity(publicInputs, process.env);
    let manifest;
    try { manifest = JSON.parse(publicInputs.manifestBytes.toString('utf8')); } catch { throw new Error('blocked'); }
    const bootstrapCapability = await bootstrapPrivateAuthorityRuntime({
      environment: closureEnvironment(process.env),
      manifestClosure: manifest.runtime_closure,
      repositoryRoot,
      readFile: readFileSync,
      nodeVersion: process.versions.node,
    });
    const environment = copyProductionEnvironment(process.env);
    if (invocation.action === 'stage-b2-recovery-source') {
      return stageProtectedB2RecoverySource({ bootstrapCapability, environment,
        policyBytes: publicInputs.policyBytes, runId: invocation.inputs.recoverySourceRun, fetchImpl: globalThis.fetch });
    }
    const recoveryAction = invocation.action.includes('recovery');
    const request = jsonBytes(publicInputs.requestBytes);
    const protectedB2Runtime = recoveryAction
      ? adminRecoveryRequiresProtectedB2Runtime({ request, environment })
      : false;
    let recoveryRuntime = null;
    if (recoveryAction && protectedB2Runtime) {
      recoveryRuntime = await loadProtectedB2RecoveryRuntime({ bootstrapCapability,
        environment, policyBytes: publicInputs.policyBytes,
        runId: invocation.inputs.recoverySourceRun, runAttempt: null,
        releaseBundle: { directory: path.resolve(invocation.inputs.releaseBundle) },
        gateEvidence: { directory: path.resolve(invocation.inputs.gateEvidence) }, fetchImpl: globalThis.fetch });
    }
    const integratedSource = !recoveryAction ? verifyB2IntegratedSource({ cwd: repositoryRoot,
      policy: jsonBytes(publicInputs.policyBytes), request, manifest, descriptorBytes: publicInputs.descriptorBytes }) : undefined;
    return createPrivateAuthorityRuntime({
      ...(integratedSource ? { integratedSource } : {}),
      bootstrapCapability,
      environment,
      fetchImpl: globalThis.fetch,
      now: () => new Date().toISOString(),
      host: createPrivateAuthorityProductionHost({ publicInputs, environment, fetchImpl: globalThis.fetch,
        repositoryRoot, recoveryRuntime, integratedSource }),
      ...(recoveryRuntime ? { recoveryRuntime } : {}),
    }).execute(invocation);
  },
  stdout: process.stdout,
  stderr: process.stderr,
});

export async function runPrivateAuthorityCli(argv, suppliedHost = productionHost) {
  let host;
  try { host = trustedHost(suppliedHost); }
  catch { return 2; }
  let invocation;
  try { invocation = parse(argv); }
  catch {
    writeStatus(host, 'PRIVATE_AUTHORITY_STAGE_INVALID');
    return 2;
  }
  try {
    const result = await host.execute(invocation);
    if (!isClosedSuccess(result)) throw new Error('invalid');
    if (!writeStatus(host, null)) return 2;
    return 0;
  } catch (error) {
    const code = sanitizedCode(error);
    writeStatus(host, code, readAuthorityIssuanceDiagnostic(error)
      ?? readPrivateAuthorityDiagnostic(error) ?? readSnapshotDiagnostic(error));
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await runPrivateAuthorityCli(process.argv.slice(2));
}
