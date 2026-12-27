import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign as signEd25519, verify as verifyEd25519 } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { TextDecoder, types } from 'node:util';

import {
  buildFunctionContracts,
  buildFunctionGraph,
  compileCreatorStudioResources,
  CREATOR_STUDIO_PROFILE,
  CREATOR_STUDIO_FUNCTION_SCOPE,
  CREATOR_STUDIO_MIGRATION_VERSIONS,
  CREATOR_STUDIO_MIGRATION_NAMES,
  canonicalJson,
  parseB2ReleaseDescriptor,
  parseFunctionConfig,
  validatePolicy,
} from './nelyon-production-release.mjs';
import { prepareCreatorStudioCatalog, prepareCreatorStudioCatalogEvidence,
  verifyB2AuthorityObservation, verifyFreshB2ReleaseEvidence } from './nelyon-production-snapshot-adapter.mjs';
import {
  B2_ADVISOR_AUTHORIZATION_CONTRACT_SHA256,
  B2_ADVISOR_CHANGED_OBJECT_IDENTITIES,
  B2_ADVISOR_CHANGED_OBJECT_IDENTITIES_V2,
  B2_AUTHORITY_EDGE_FUNCTION_SCOPE,
  B2_AUTHORITY_CATALOG_RECORD_COUNT_V2,
  B2_V1_MIGRATION_SHA256,
  computeB2AdvisorAuthorizations,
  normalizeB2SuccessorCatalogFromDisposableEvidence,
  runB2ReviewedAuthorityEvidenceProofs,
  verifyB2AdvisorAuthorizationClaims,
} from './nelyon-b2-authority-preparation.mjs';
import { B2_AI_HANDOFF_V42_ADOPTION, B2_AI_HANDOFF_V42_ADOPTION_SHA256 } from './nelyon-b2-function-deployment-proof.mjs';
import { parseB2PrivateAuthority } from './nelyon-private-authority.mjs';
import {
  buildPrivateRuntimeClosureFromExactBytes,
  privateRuntimeClosureMemberPaths,
} from './nelyon-private-runtime-closure.mjs';
import { readR2PrivateAuthorityPublisherDiagnostic } from './nelyon-private-authority-provider.mjs';

const REPOSITORY = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
const WORKFLOW = '.github/workflows/nelyon-production-release.yml';
const BASELINE_POLICY_PATH = '.github/nelyon-production-release-policy.json';
const BASELINE_CHECK_WORKFLOW = '.github/workflows/nelyon-main-base-verification.yml';
const BASELINE_CHECK_CONTEXT = 'nelyon-main-base-proof';
const GITHUB_ACTIONS_APP_ID = 15368;
const OWNER = 'andressan101989';
const B2_PROJECT = 'aewwdlvbwpczqyvkwvvj';
const OWNER_CONSENT_ENVIRONMENT = 'nelyon-release-owner-consent';
const API_ORIGIN = 'https://api.github.com';
const DESCRIPTOR_PATH = '.github/nelyon-web-control-centers-b2-release-descriptor.json';
export const B2_AUTHORITY_INTEGRATION_BASE_SHA = '109395035d13ba3db8d338dc3b2524191defe873';
const HEX64 = /^[0-9a-f]{64}$/u;
const SHA40 = /^[0-9a-f]{40}$/u;
const POSITIVE_INTEGER = /^[1-9][0-9]*$/u;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 100;
const PAGE_SIZE = 100;
const OWNER_APPROVAL_READ_ATTEMPTS = 3;
const OWNER_APPROVAL_READ_DELAY_MS = 250;
const observationCapabilities = new WeakMap();
const approvalCapabilities = new WeakMap();
const persistentDecisionCapabilities = new WeakMap();
const reviewedB2FunctionManifests = new WeakMap();
const preparationCapabilities = new WeakMap();
const issuanceCapabilities = new WeakMap();
const issuanceDiagnostics = new WeakMap();

export function readB2AuthorityIssuanceDiagnostic(error) {
  return issuanceDiagnostics.get(error);
}

function reject(category = null, r2Diagnostic = null) {
  const error = new Error('B2 authority issuance blocked');
  error.code = 'B2_AUTHORITY_ISSUANCE_BLOCKED';
  error.stack = 'Error: B2 authority issuance blocked';
  if (category === 'R2_WRITE_READBACK') {
    const diagnostic = { phase: 'AUTHORITY_ISSUANCE', category };
    if (r2Diagnostic && typeof r2Diagnostic === 'object' && Object.isFrozen(r2Diagnostic)
      && typeof r2Diagnostic.phase === 'string') {
      diagnostic.r2Phase = r2Diagnostic.phase;
      if (Number.isInteger(r2Diagnostic.httpStatus)) diagnostic.httpStatus = r2Diagnostic.httpStatus;
      if (r2Diagnostic.exhausted === true) diagnostic.exhausted = true;
    }
    issuanceDiagnostics.set(error, Object.freeze(diagnostic));
  }
  throw Object.freeze(error);
}

function plain(value, array = false) {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value) !== array
    || ![array ? Array.prototype : Object.prototype, null].includes(Object.getPrototypeOf(value))) reject();
  return value;
}

function exact(value, keys) {
  plain(value);
  if (Object.getOwnPropertySymbols(value).length !== 0) reject();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const actual = Object.keys(descriptors);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) reject();
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true) reject();
  }
  return value;
}

function text(value, pattern, maximum = 512) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') < 1
    || Buffer.byteLength(value, 'utf8') > maximum || !pattern.test(value)
    || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) reject();
  return value;
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function githubTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)
    || !Number.isFinite(Date.parse(value))) reject();
  const normalized = new Date(value).toISOString();
  if (normalized.replace('.000Z', 'Z') !== value && normalized !== value) reject();
  return normalized;
}

function positiveIntegerString(value) {
  if (typeof value !== 'string' && typeof value !== 'number') reject();
  const string = typeof value === 'string' ? value : `${value}`;
  if (!POSITIVE_INTEGER.test(string) || !Number.isSafeInteger(Number(string))) reject();
  return string;
}

function canonicalBytes(value) {
  return Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
}

function uniqueJsonKeys(source) {
  const stack = [];
  for (const match of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],]/gu)) {
    const token = match[0];
    if (token === '{') stack.push({ keys: new Set(), keyNext: true });
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ',') { if (stack.at(-1)) stack.at(-1).keyNext = true; }
    else if (stack.at(-1)?.keyNext) {
      const key = JSON.parse(token);
      if (stack.at(-1).keys.has(key)) reject();
      stack.at(-1).keys.add(key);
      stack.at(-1).keyNext = false;
    }
  }
  if (stack.length !== 0) reject();
}

function parseJson(bytes, array = false) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes.length > MAX_JSON_BYTES) reject();
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { reject(); }
  if (!Buffer.from(source, 'utf8').equals(bytes)) reject();
  uniqueJsonKeys(source);
  let value;
  try { value = JSON.parse(source); } catch { reject(); }
  return plain(value, array);
}

async function responseBytes(response, maximum) {
  if (!response || typeof response !== 'object' || response.ok !== true || response.status !== 200) reject();
  const declared = response.headers?.get?.('content-length');
  if (declared !== null && declared !== undefined
    && (!/^\d+$/u.test(declared) || Number(declared) > maximum)) reject();
  let bytes;
  try { bytes = Buffer.from(await response.arrayBuffer()); } catch { reject(); }
  if (bytes.length < 1 || bytes.length > maximum || (declared != null && Number(declared) !== bytes.length)) reject();
  return bytes;
}

async function request(fetchImpl, token, url, maximum, accept) {
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10_000),
      headers: { accept, authorization: `Bearer ${token}`, 'user-agent': 'nelyon-b2-authority-issuer-v1',
        'x-github-api-version': '2022-11-28' } });
  } catch { reject(); }
  return responseBytes(response, maximum);
}

async function jsonRequest(fetchImpl, token, url, array = false) {
  return parseJson(await request(fetchImpl, token, url, MAX_JSON_BYTES, 'application/vnd.github+json'), array);
}

async function paginate({ fetchImpl, token, url, field }) {
  const values = [];
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const separator = url.includes('?') ? '&' : '?';
    const body = await jsonRequest(fetchImpl, token, `${url}${separator}per_page=${PAGE_SIZE}&page=${page}`);
    if (!Number.isSafeInteger(body.total_count) || body.total_count < 0
      || body.total_count > MAX_PAGES * PAGE_SIZE || !Array.isArray(body[field])) reject();
    if (total === null) total = body.total_count;
    if (body.total_count !== total || body[field].length > PAGE_SIZE) reject();
    values.push(...body[field]);
    if (values.length === total) return values;
    if (values.length > total || body[field].length !== PAGE_SIZE) reject();
  }
  reject();
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function extractObservation(archive) {
  if (!Buffer.isBuffer(archive) || archive.length < 22 || archive.length > MAX_ARCHIVE_BYTES) reject();
  let end = -1;
  for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65_557); offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0 || archive.readUInt16LE(end + 4) !== 0 || archive.readUInt16LE(end + 6) !== 0
    || archive.readUInt16LE(end + 8) !== 1 || archive.readUInt16LE(end + 10) !== 1
    || archive.readUInt16LE(end + 20) !== 0) reject();
  const centralSize = archive.readUInt32LE(end + 12);
  const centralOffset = archive.readUInt32LE(end + 16);
  if (centralOffset + centralSize !== end || centralSize < 46
    || archive.readUInt32LE(centralOffset) !== 0x02014b50) reject();
  const flags = archive.readUInt16LE(centralOffset + 8);
  const method = archive.readUInt16LE(centralOffset + 10);
  const crc = archive.readUInt32LE(centralOffset + 16);
  const compressedSize = archive.readUInt32LE(centralOffset + 20);
  const uncompressedSize = archive.readUInt32LE(centralOffset + 24);
  const nameLength = archive.readUInt16LE(centralOffset + 28);
  const extraLength = archive.readUInt16LE(centralOffset + 30);
  const commentLength = archive.readUInt16LE(centralOffset + 32);
  const localOffset = archive.readUInt32LE(centralOffset + 42);
  if ((flags & ~0x0808) !== 0 || ![0, 8].includes(method) || uncompressedSize > MAX_JSON_BYTES
    || centralOffset + 46 + nameLength + extraLength + commentLength !== end || localOffset !== 0
    || localOffset + 30 > centralOffset
    || archive.readUInt32LE(localOffset) !== 0x04034b50) reject();
  const name = new TextDecoder('utf-8', { fatal: true }).decode(
    archive.subarray(centralOffset + 46, centralOffset + 46 + nameLength));
  const localNameLength = archive.readUInt16LE(localOffset + 26);
  const localExtraLength = archive.readUInt16LE(localOffset + 28);
  const streamed = (flags & 0x0008) !== 0;
  if (name !== 'observation.json' || archive.readUInt16LE(localOffset + 6) !== flags
    || archive.readUInt16LE(localOffset + 8) !== method || localNameLength !== nameLength
    || (!streamed && (archive.readUInt32LE(localOffset + 14) !== crc
      || archive.readUInt32LE(localOffset + 18) !== compressedSize
      || archive.readUInt32LE(localOffset + 22) !== uncompressedSize))
    || (streamed && (archive.readUInt32LE(localOffset + 14) !== 0
      || archive.readUInt32LE(localOffset + 18) !== 0
      || archive.readUInt32LE(localOffset + 22) !== 0))) reject();
  const localName = archive.subarray(localOffset + 30, localOffset + 30 + localNameLength);
  if (!localName.equals(Buffer.from(name, 'utf8'))) reject();
  const payloadStart = localOffset + 30 + localNameLength + localExtraLength;
  const payloadEnd = payloadStart + compressedSize;
  if (payloadEnd > centralOffset) reject();
  if (streamed) {
    const descriptorLength = centralOffset - payloadEnd;
    const descriptorOffset = descriptorLength === 16 ? payloadEnd + 4 : payloadEnd;
    if (![12, 16].includes(descriptorLength)
      || (descriptorLength === 16 && archive.readUInt32LE(payloadEnd) !== 0x08074b50)
      || archive.readUInt32LE(descriptorOffset) !== crc
      || archive.readUInt32LE(descriptorOffset + 4) !== compressedSize
      || archive.readUInt32LE(descriptorOffset + 8) !== uncompressedSize) reject();
  } else if (payloadEnd !== centralOffset) reject();
  let bytes;
  try {
    const compressed = archive.subarray(payloadStart, payloadEnd);
    bytes = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: MAX_JSON_BYTES });
  } catch { reject(); }
  if (bytes.length !== uncompressedSize || crc32(bytes) !== crc) reject();
  return bytes;
}

function validateIdentityRun(run, { runId, approvedSha, completed, displayTitle = null }) {
  plain(run);
  const repository = plain(run.repository);
  const actor = plain(run.actor);
  const triggeringActor = plain(run.triggering_actor);
  if (positiveIntegerString(run.id) !== runId || run.run_attempt !== 1
    || run.event !== 'workflow_dispatch' || run.head_branch !== 'main' || run.head_sha !== approvedSha
    || run.path !== WORKFLOW || repository.full_name !== REPOSITORY
    || actor.login !== OWNER || triggeringActor.login !== OWNER
    || positiveIntegerString(actor.id) !== positiveIntegerString(triggeringActor.id)
    || (completed ? (run.status !== 'completed' || run.conclusion !== 'success')
      : (run.status !== 'in_progress' || run.conclusion !== null))
    || (displayTitle !== null && run.display_title !== displayTitle)) reject();
  return { actor: { login: actor.login, id: positiveIntegerString(actor.id) },
    triggeringActor: { login: triggeringActor.login, id: positiveIntegerString(triggeringActor.id) },
    createdAt: githubTime(run.created_at) };
}

function validateJob(jobs, { id, runId, name, approvedSha, completed }) {
  const matches = jobs.filter(job => job?.name === name);
  if (matches.length !== 1) reject();
  const job = plain(matches[0]);
  if (positiveIntegerString(job.id) !== positiveIntegerString(id ?? job.id)
    || positiveIntegerString(job.run_id) !== runId || job.run_attempt !== 1 || job.head_sha !== approvedSha
    || (completed ? (job.status !== 'completed' || job.conclusion !== 'success')
      : (job.status !== 'in_progress' || job.conclusion !== null))) reject();
  return positiveIntegerString(job.id);
}

function capabilityState(map, capability) {
  const state = map.get(capability);
  if (!state) reject();
  return state;
}

export function computeB2AuthorityPreissuance(value) {
  exact(value, ['repository', 'workflowPath', 'approvedSha', 'approvedTreeSha', 'publicContractSha256',
    'manifestSha256', 'policySha256', 'baselineSha', 'runtimeClosureSha256', 'observationSha256']);
  if (value.repository !== REPOSITORY || value.workflowPath !== WORKFLOW || !SHA40.test(value.approvedSha)
    || !SHA40.test(value.approvedTreeSha) || !SHA40.test(value.baselineSha)
    || [value.publicContractSha256, value.manifestSha256, value.policySha256,
      value.runtimeClosureSha256, value.observationSha256].some(item => !HEX64.test(item))) reject();
  const contract = Object.freeze({ schemaVersion: 1, operation: 'web-control-centers-b2-authority-issue', ...value });
  return Object.freeze({ contract, preissuanceSha256: digest(canonicalBytes(contract)) });
}

/** Public identity of the reviewed material. It authenticates no owner decision
 * and carries no provider or workflow evidence. Canonical bytes end in one LF. */
export function computeB2ReleaseMaterialScope(value) {
  const creator = Object.hasOwn(plain(value), 'profile');
  exact(value, ['repository', 'workflowPath', 'environment', 'projectRef', 'reviewedSourceSha',
    'reviewedSourceTreeSha', 'integrationBaseSha', 'baselineSha', 'publicContractSha256',
    'manifestSha256', 'policySha256', 'runtimeClosureSha256', ...(creator ? ['profile'] : [])]);
  if (value.repository !== REPOSITORY || value.workflowPath !== WORKFLOW || value.environment !== 'production'
    || value.projectRef !== B2_PROJECT
    || (creator ? value.profile !== CREATOR_STUDIO_PROFILE || typeof value.integrationBaseSha !== 'string'
      || !SHA40.test(value.integrationBaseSha)
      || value.integrationBaseSha === B2_AUTHORITY_INTEGRATION_BASE_SHA || value.integrationBaseSha === value.reviewedSourceSha
      : value.integrationBaseSha !== B2_AUTHORITY_INTEGRATION_BASE_SHA)
    || [value.reviewedSourceSha, value.reviewedSourceTreeSha, value.baselineSha]
      .some(item => typeof item !== 'string' || !SHA40.test(item))
    || [value.publicContractSha256, value.manifestSha256, value.policySha256, value.runtimeClosureSha256]
      .some(item => typeof item !== 'string' || !HEX64.test(item))) reject();
  const scope = Object.freeze({ schemaVersion: 2, kind: 'nelyon-b2-release-material',
    owner: OWNER, branch: 'refs/heads/main', ...value,
    operations: Object.freeze(['observe', 'issue-technical-authority', 'plan', 'gate',
      ...(creator ? ['apply-reviewed-migration-prefix', 'deploy-reviewed-functions', 'activate-signed-reels',
        'upload-reviewed-web-version', 'promote-reviewed-web-version'] : ['apply-reviewed-migration', 'deploy-reviewed-functions']),
      'verify-reviewed-cron',
      'reconcile-and-resume', 'postcheck', 'promote-verified-baseline']),
  });
  const sha256 = digest(Buffer.from(canonicalJson(scope), 'utf8'));
  return Object.freeze({ scope, sha256, releaseId: `nelyon-b2-v2-${sha256}` });
}

function verifyBaselinePolicyBlob(blob, blobSha, policySha256) {
  if (blob.sha !== blobSha || blob.encoding !== 'base64' || typeof blob.content !== 'string') reject();
  const content = blob.content.replace(/\n/gu, '');
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length !== blob.size || bytes.toString('base64') !== content || digest(bytes) !== policySha256) reject();
}

/** Read-only admission evidence for the exact policy PR on protected main. */
async function readOwnerBaselineSquashSetting(fetchImpl, token, repo) {
  // REST exposes merge-related settings only to contents-write credentials.
  // GraphQL can attest the missing field with the same read-only owner observer.
  // An explicit REST refusal is never overridden.
  if (Object.hasOwn(repo, 'allow_squash_merge')) return repo.allow_squash_merge === true;
  let response;
  try {
    response = await fetchImpl(API_ORIGIN + '/graphql', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { accept: 'application/vnd.github+json', 'content-type': 'application/json',
        authorization: 'Bearer ' + token, 'user-agent': 'nelyon-b2-authority-issuer-v1' },
      body: JSON.stringify({ query: 'query { repository(owner:"andressan101989",name:"ClipDAG-9bh0w4-26004-20260525"){ nameWithOwner squashMergeAllowed viewerPermission } }' }),
    });
  } catch { reject(); }
  const result = parseJson(await responseBytes(response, MAX_JSON_BYTES));
  if (Object.hasOwn(result, 'errors') && (!Array.isArray(result.errors) || result.errors.length !== 0)) reject();
  const observed = result.data?.repository;
  return observed?.nameWithOwner === REPOSITORY && observed.viewerPermission === 'ADMIN'
    && observed.squashMergeAllowed === true;
}

export function createB2BaselineMergePreflight(options) {
  exact(options, ['fetchImpl', 'githubToken']);
  const { fetchImpl, githubToken } = options;
  if (typeof fetchImpl !== 'function' || types.isProxy(fetchImpl)) reject();
  text(githubToken, /^[\x21-\x7e]+$/u, 2048);
  const base = API_ORIGIN + '/repos/' + REPOSITORY;
  const read = (url) => jsonRequest((target, init) => fetchImpl(target, { ...init, redirect: 'error' }), githubToken, url);

  return async function verify(input) {
    exact(input, ['approvedSha', 'pullRequestNumber', 'expectedHeadSha', 'policySha256', 'authorId']);
    const { approvedSha, expectedHeadSha, policySha256 } = input;
    if (typeof approvedSha !== 'string' || typeof expectedHeadSha !== 'string' || typeof policySha256 !== 'string'
      || !SHA40.test(approvedSha) || !SHA40.test(expectedHeadSha) || expectedHeadSha === approvedSha
      || !HEX64.test(policySha256)) reject();
    const pullRequestNumber = positiveIntegerString(input.pullRequestNumber);
    const authorId = positiveIntegerString(input.authorId);
    const pullUrl = base + '/pulls/' + pullRequestNumber;
    const [user, repo, main, protection, pull, head] = await Promise.all([
      read(API_ORIGIN + '/user'), read(base), read(base + '/branches/main'), read(base + '/branches/main/protection'),
      read(pullUrl), read(base + '/commits/' + expectedHeadSha),
    ]);
    const ownerId = positiveIntegerString(repo.owner?.id);
    const requiredChecks = protection.required_status_checks;
    if (repo.full_name !== REPOSITORY || repo.owner?.login !== OWNER || user.login !== OWNER
      || positiveIntegerString(user.id) !== ownerId
      || main.name !== 'main' || main.protected !== true || main.commit?.sha !== approvedSha
      || protection.enforce_admins?.enabled !== true || protection.required_linear_history?.enabled !== true
      || protection.allow_force_pushes?.enabled !== false || protection.allow_deletions?.enabled !== false
      || !protection.required_pull_request_reviews
      || requiredChecks?.strict !== true || !Array.isArray(requiredChecks.checks)
      || !requiredChecks.checks.some(check => check?.context === BASELINE_CHECK_CONTEXT && check.app_id === GITHUB_ACTIONS_APP_ID)
      || pull.state !== 'open' || pull.merged !== false || pull.draft !== false || pull.auto_merge !== null
      || positiveIntegerString(pull.number) !== pullRequestNumber
      || authorId === ownerId || positiveIntegerString(pull.user?.id) !== authorId || pull.base?.ref !== 'main'
      || pull.base?.repo?.full_name !== REPOSITORY || pull.base?.sha !== approvedSha
      || pull.head?.repo?.full_name !== REPOSITORY || pull.head?.sha !== expectedHeadSha
      || head.sha !== expectedHeadSha || head.commit?.verification?.verified !== true
      || head.commit?.verification?.reason !== 'valid' || head.parents?.length !== 1
      || head.parents[0]?.sha !== approvedSha || head.files?.length !== 1
      || head.files[0]?.filename !== BASELINE_POLICY_PATH || head.files[0]?.status !== 'modified'
      || !SHA40.test(head.files[0]?.sha ?? '')) reject();
    if (!await readOwnerBaselineSquashSetting(fetchImpl, githubToken, repo)) reject();
    const [blob, workflow] = await Promise.all([
      read(base + '/git/blobs/' + head.files[0].sha),
      read(base + '/actions/workflows/nelyon-main-base-verification.yml'),
    ]);
    verifyBaselinePolicyBlob(blob, head.files[0].sha, policySha256);
    if (workflow.path !== BASELINE_CHECK_WORKFLOW || workflow.state !== 'active') reject();
    const workflowId = positiveIntegerString(workflow.id);
    const runs = await read(base + '/actions/workflows/' + workflowId
      + '/runs?event=pull_request&head_sha=' + expectedHeadSha + '&per_page=1');
    const run = runs.workflow_runs?.[0];
    if (!run || positiveIntegerString(run.workflow_id) !== workflowId || run.path !== BASELINE_CHECK_WORKFLOW
      || run.event !== 'pull_request' || run.head_sha !== expectedHeadSha
      || run.status !== 'completed' || run.conclusion !== 'success'
      || !Array.isArray(run.pull_requests) || !run.pull_requests.some(associated =>
        String(associated?.number) === pullRequestNumber && associated.base?.ref === 'main'
        && associated.base?.sha === approvedSha && associated.head?.sha === expectedHeadSha)) reject();
    const checkWorkflowRunId = positiveIntegerString(run.id);
    const attempt = positiveIntegerString(run.run_attempt);
    const jobs = await read(base + '/actions/runs/' + checkWorkflowRunId + '/attempts/' + attempt + '/jobs?per_page=100');
    if (jobs.total_count !== 1 || !Array.isArray(jobs.jobs) || jobs.jobs.length !== 1) reject();
    const [job] = jobs.jobs;
    if (job?.name !== BASELINE_CHECK_CONTEXT || job.head_sha !== expectedHeadSha
      || job.status !== 'completed' || job.conclusion !== 'success') reject();
    const checkRunId = positiveIntegerString(job.id);
    const checkUrl = base + '/check-runs/' + checkRunId;
    if (job.check_run_url !== checkUrl) reject();
    const check = await read(checkUrl);
    if (positiveIntegerString(check.id) !== checkRunId || check.name !== BASELINE_CHECK_CONTEXT
      || check.app?.id !== GITHUB_ACTIONS_APP_ID || check.head_sha !== expectedHeadSha
      || check.status !== 'completed' || check.conclusion !== 'success') reject();
    return Object.freeze({ approvedSha, pullRequestNumber, expectedHeadSha, policySha256, authorId, ownerId,
      checkWorkflowRunId, checkRunId });
  };
}

/** Authenticate the proposed policy squash before reserving a journal dispatch.
 * A successful transport response is only a readback hint. */
export function createB2BaselineMergeExecutor(options) {
  exact(options, ['fetchImpl', 'githubToken', 'githubMergeToken']);
  const { fetchImpl, githubToken, githubMergeToken } = options;
  const preflight = createB2BaselineMergePreflight({ fetchImpl, githubToken });
  text(githubMergeToken, /^[\x21-\x7e]+$/u, 2048);
  async function authenticate(input) {
    const checked = await preflight(input);
    const merger = await jsonRequest((url, init) => fetchImpl(url, { ...init, redirect: 'error' }),
      githubMergeToken, API_ORIGIN + '/user');
    if (merger.login !== OWNER || positiveIntegerString(merger.id) !== checked.ownerId) reject();
    return checked;
  }
  return async function prepare(input) {
    try {
      const pullRequest = await authenticate(input);
      const { approvedSha, authorId, policySha256, pullRequestNumber, expectedHeadSha } = pullRequest;
      const reviewed = Object.freeze({ approvedSha, authorId, policySha256, pullRequestNumber, expectedHeadSha });
      let used = false;
      return Object.freeze({ pullRequest, async launch(verifyDispatch) {
        try {
          if (used || typeof verifyDispatch !== 'function' || types.isProxy(verifyDispatch)) reject();
          used = true;
          const checked = await authenticate(reviewed);
          await verifyDispatch(checked);
          const response = await fetchImpl(API_ORIGIN + '/repos/' + REPOSITORY + '/pulls/' + pullRequestNumber + '/merge', {
            method: 'PUT',
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
            headers: {
              accept: 'application/vnd.github+json', 'content-type': 'application/json',
              authorization: `Bearer ${githubMergeToken}`, 'user-agent': 'nelyon-b2-authority-issuer-v1',
              'x-github-api-version': '2022-11-28',
            },
            body: JSON.stringify({ sha: expectedHeadSha, merge_method: 'squash' }),
          });
          if (response?.status !== 200) reject();
          const receipt = parseJson(await responseBytes(response, MAX_JSON_BYTES));
          if (receipt.merged !== true || typeof receipt.sha !== 'string' || !SHA40.test(receipt.sha)
            || receipt.sha === approvedSha) reject();
          return receipt.sha;
        } catch { reject(); }
      } });
    } catch { reject(); }
  };
}
export function createB2AuthorityIssuanceGithubObserver(options) {
  exact(options, ['fetchImpl', 'githubToken', 'repository', 'workflowPath', 'apiOrigin']);
  if (typeof options.fetchImpl !== 'function' || types.isProxy(options.fetchImpl)
    || options.repository !== REPOSITORY || options.workflowPath !== WORKFLOW
    || options.apiOrigin !== API_ORIGIN) reject();
  text(options.githubToken, /^[\x21-\x7e]+$/u, 2048);
  const base = `${API_ORIGIN}/repos/${REPOSITORY}`;
  const fetchImpl = options.fetchImpl;
  const token = options.githubToken;
  return Object.freeze({
    async verifyCreatorWebUploadFailure({ releaseId, dispatcherId, runId, sourceSha }) {
      if (runId !== '52063131908' || !MATERIAL_RELEASE_ID.test(releaseId)
        || sourceSha !== '00803276b62e927ee507b60611120a0d2ad13c21') reject();
      const url = base + '/actions/runs/' + runId + '/attempts/1';
      const run = await jsonRequest(fetchImpl, token, url);
      if (positiveIntegerString(run.id) !== runId || run.run_attempt !== 1 || run.status !== 'completed'
        || run.conclusion !== 'failure' || run.path !== WORKFLOW || run.event !== 'workflow_dispatch'
        || run.head_branch !== 'main' || run.head_sha !== sourceSha || run.repository?.full_name !== REPOSITORY
        || positiveIntegerString(run.actor?.id) !== dispatcherId || positiveIntegerString(run.triggering_actor?.id) !== dispatcherId
        || run.display_title !== 'Nelyon production release | release_v2_web | ' + releaseId) reject();
      const jobs = await paginate({ fetchImpl, token, url: url + '/jobs', field: 'jobs' });
      const executed = jobs.filter(item => item.conclusion !== 'skipped');
      const [job] = executed;
      if (executed.length !== 1 || !job
        || positiveIntegerString(job.id) !== '160980564954' || positiveIntegerString(job.run_id) !== runId
        || job.name !== 'Verify and publish Creator Studio web with persistent consent'
        || job.run_attempt !== 1 || job.head_sha !== sourceSha || job.status !== 'completed' || job.conclusion !== 'failure'
        || !job.steps?.some(step => step.name === 'Verify exact B2 migration plan with persistent consent'
          && step.status === 'completed' && step.conclusion === 'failure')) reject();
    },
    async verifyPersistentExecutionRun(input) {
      const keys = ['materialInput', 'runId', 'dispatcherId', 'stage'];
      if (Object.hasOwn(plain(input), 'closureCommitSha')) keys.push('closureCommitSha');
      if (Object.hasOwn(input, 'runtimeCorrectionSha')) keys.push('runtimeCorrectionSha');
      if (Object.hasOwn(input, 'completedBaselinePreview')) keys.push('completedBaselinePreview');
      if (Object.hasOwn(input, 'observedBaselineSuccessorSha')) keys.push('observedBaselineSuccessorSha');
      exact(input, keys);
      const { stage } = input;
      const completed = keys.includes('completedBaselinePreview');
      if (completed && (input.completedBaselinePreview !== true || stage !== 'baseline'
        || keys.includes('closureCommitSha'))) reject();
      const jobName = new Map([
        ['plan', 'Plan reviewed B2 material with persistent consent'],
        ['gate', 'Verify B2 admission with persistent consent'],
        ['authority', 'Prepare B2 technical authority with persistent consent'],
        ['migrations', 'Apply reviewed B2 migration with persistent consent'],
        ['functions', 'Deploy reviewed B2 functions with persistent consent'],
        ['web', 'Verify and publish Creator Studio web with persistent consent'],
        ['postcheck', 'Verify B2 production postcheck with persistent consent'],
        ['baseline', 'Reconcile protected B2 baseline with persistent consent'],
        ['final-plan', 'Verify final B2 plan with persistent consent'],
      ]).get(stage);
      if (!jobName) reject();
      const { scope, releaseId } = computeB2ReleaseMaterialScope(input.materialInput);
      if (stage === 'web' && scope.profile !== CREATOR_STUDIO_PROFILE) reject();
      const creatorCorrection = scope.profile === CREATOR_STUDIO_PROFILE && keys.includes('runtimeCorrectionSha');
      if (creatorCorrection && !['functions', 'migrations', 'web', 'postcheck', 'baseline', 'final-plan'].includes(stage)) reject();
      const runtimeAnchorSha = input.runtimeCorrectionSha ?? scope.reviewedSourceSha;
      if (keys.includes('runtimeCorrectionSha') && ((!creatorCorrection && !['migrations', 'functions', 'postcheck', 'baseline', 'final-plan'].includes(stage))
        || typeof runtimeAnchorSha !== 'string' || !SHA40.test(runtimeAnchorSha)
        || runtimeAnchorSha === scope.reviewedSourceSha)) reject();
      const headSha = input.closureCommitSha ?? runtimeAnchorSha;
      const observedSuccessor = keys.includes('observedBaselineSuccessorSha');
      if (observedSuccessor && (!completed || typeof input.observedBaselineSuccessorSha !== 'string'
        || !SHA40.test(input.observedBaselineSuccessorSha) || input.observedBaselineSuccessorSha === headSha)) reject();
      if (Object.hasOwn(input, 'closureCommitSha') && (!['baseline', 'final-plan'].includes(stage)
        || typeof headSha !== 'string' || !SHA40.test(headSha) || headSha === runtimeAnchorSha
        || headSha === scope.reviewedSourceSha)) reject();
      if (observedSuccessor && input.observedBaselineSuccessorSha === scope.reviewedSourceSha) reject();
      if (stage === 'final-plan' && headSha === runtimeAnchorSha) reject();
      const runId = positiveIntegerString(input.runId);
      const dispatcherId = positiveIntegerString(input.dispatcherId);
      const repository = await jsonRequest(fetchImpl, token, base);
      const owner = plain(repository.owner);
      if (repository.full_name !== REPOSITORY || owner.login !== OWNER
        || positiveIntegerString(owner.id) === dispatcherId) reject();
      const main = await jsonRequest(fetchImpl, token, base + '/branches/main');
      if (main.name !== 'main' || main.protected !== true
        || main.commit?.sha !== (observedSuccessor ? input.observedBaselineSuccessorSha : headSha)) reject();
      const url = base + '/actions/runs/' + runId + '/attempts/1';
      const run = await jsonRequest(fetchImpl, token, url);
      if (positiveIntegerString(run.id) !== runId || run.run_attempt !== 1
        || run.status !== (completed ? 'completed' : 'in_progress')
        || run.conclusion !== (completed ? 'success' : null) || run.path !== WORKFLOW || run.event !== 'workflow_dispatch'
        || run.head_branch !== 'main' || run.head_sha !== headSha
        || run.repository?.full_name !== REPOSITORY || positiveIntegerString(run.actor?.id) !== dispatcherId
        || positiveIntegerString(run.triggering_actor?.id) !== dispatcherId
        || run.display_title !== `Nelyon production release | release_v2_${stage.replace('-', '_')} | ${releaseId}`) reject();
      const jobs = await paginate({ fetchImpl, token, url: url + '/jobs', field: 'jobs' });
      validateJob(jobs, { runId, name: jobName,
        approvedSha: headSha, completed });
      return Object.freeze({ runId, runAttempt: 1, releaseId });
    },
    async verifyPersistentBaselineCommit(input) {
      exact(input, ['approvedSha', 'currentSha', 'currentTreeSha', 'dispatchedAt', 'dispatch']);
      const { approvedSha, currentSha, currentTreeSha, dispatchedAt, dispatch } = input;
      if (![approvedSha, currentSha, currentTreeSha].every(value => typeof value === 'string' && SHA40.test(value))
        || approvedSha === currentSha || githubTime(dispatchedAt) !== dispatchedAt) reject();
      exact(dispatch, ['pullRequestNumber', 'expectedHeadSha', 'policySha256', 'authorId', 'ownerId']);
      const { expectedHeadSha, policySha256 } = dispatch;
      if (typeof expectedHeadSha !== 'string' || !SHA40.test(expectedHeadSha) || expectedHeadSha === approvedSha
        || typeof policySha256 !== 'string' || !HEX64.test(policySha256)) reject();
      const pullRequestNumber = positiveIntegerString(dispatch.pullRequestNumber);
      const authorId = positiveIntegerString(dispatch.authorId);
      const read = (suffix, array = false) => jsonRequest((url, init) => fetchImpl(url, { ...init, redirect: 'error' }),
        token, base + suffix, array);
      const [repository, main, change, associated] = await Promise.all([
        read(''), read('/branches/main'), read('/commits/' + currentSha),
        read('/commits/' + currentSha + '/pulls?per_page=100', true),
      ]);
      const owner = plain(repository.owner);
      const ownerId = positiveIntegerString(owner.id);
      if (repository.full_name !== REPOSITORY || owner.login !== OWNER || authorId === ownerId
        || positiveIntegerString(dispatch.ownerId) !== ownerId
        || main.name !== 'main' || main.protected !== true || main.commit?.sha !== currentSha
        || change.sha !== currentSha || change.commit?.tree?.sha !== currentTreeSha
        || change.commit?.verification?.verified !== true || change.commit?.verification?.reason !== 'valid'
        || !Array.isArray(change.parents) || change.parents.length !== 1 || change.parents[0]?.sha !== approvedSha
        || !Array.isArray(change.files) || change.files.length !== 1
        || change.files[0]?.filename !== BASELINE_POLICY_PATH || change.files[0].status !== 'modified'
        || typeof change.files[0].sha !== 'string' || !SHA40.test(change.files[0].sha)) reject();
      const matches = associated.filter(pull => pull?.merge_commit_sha === currentSha && pull.base?.ref === 'main'
        && pull.base?.repo?.full_name === REPOSITORY);
      if (associated.length >= 100 || matches.length !== 1 || positiveIntegerString(matches[0].number) !== pullRequestNumber) reject();
      const pull = await read('/pulls/' + pullRequestNumber);
      if (positiveIntegerString(pull.number) !== pullRequestNumber || pull.state !== 'closed' || pull.merged !== true || pull.draft !== false
        || pull.merge_commit_sha !== currentSha || pull.base?.ref !== 'main'
        || pull.base?.repo?.full_name !== REPOSITORY || pull.head?.repo?.full_name !== REPOSITORY
        || pull.head?.sha !== expectedHeadSha || pull.merged_by?.login !== OWNER
        || positiveIntegerString(pull.merged_by.id) !== ownerId
        || positiveIntegerString(pull.user?.id) !== authorId
        || githubTime(pull.merged_at) < dispatchedAt) reject();
      verifyBaselinePolicyBlob(await read('/git/blobs/' + change.files[0].sha), change.files[0].sha, policySha256);
      return Object.freeze({ sha: currentSha, treeSha: currentTreeSha, parentSha: approvedSha,
        changedPaths: Object.freeze([BASELINE_POLICY_PATH]), protectedBranch: 'main', source: 'owner-control-plane', verified: true });
    },
    async verifyPersistentBaselinePins(input) {
      exact(input, ['policySha256', 'runtimeClosureSha256']);
      const pins = {
        NELYON_RELEASE_POLICY_SHA256: input.policySha256,
        NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256: input.runtimeClosureSha256,
      };
      if (Object.values(pins).some(value => typeof value !== 'string' || !HEX64.test(value))) reject();
      await Promise.all(Object.entries(pins).map(async ([name, value]) => {
        const result = await jsonRequest((url, init) => fetchImpl(url, { ...init, redirect: 'error' }),
          token, base + '/environments/production/variables/' + name);
        if (result.name !== name || result.value !== value) reject();
      }));
    },
    async readPersistentGateInputs({ runId, environmentName }) {
      const currentRun = positiveIntegerString(runId);
      if (environmentName !== 'production') reject();
      const environmentUrl = `${base}/environments/${environmentName}`;
      const ownerRun = `${base}/actions/runs/${currentRun}`;
      const statuses = ['requested', 'queued', 'waiting', 'pending', 'in_progress'];
      const envelope = items => ({ complete: true, pages: [{ items }] });
      const [environment, branchPolicies, reviews, ...runs] = await Promise.all([
        jsonRequest(fetchImpl, token, environmentUrl),
        paginate({ fetchImpl, token, url: `${environmentUrl}/deployment-branch-policies`, field: 'branch_policies' }),
        jsonRequest(fetchImpl, token, ownerRun + '/approvals', true),
        ...statuses.map(status => paginate({ fetchImpl, token,
          url: `${base}/actions/workflows/nelyon-production-release.yml/runs?status=${status}`, field: 'workflow_runs' })),
      ]);
      return { environment, branchPolicies: envelope(branchPolicies), runs: envelope(runs.flat()),
        approvals: { ...envelope(reviews), sourceRunId: currentRun, sourceRunAttempt: 1 } };
    },
    async authenticatePersistentOwnerDecision(input) {
      const keys = ['materialInput', 'runId', 'environmentId', 'decision'];
      if (Object.hasOwn(plain(input), 'dispatcherId')) keys.push('dispatcherId');
      exact(input, keys);
      const { scope, releaseId, sha256 } = computeB2ReleaseMaterialScope(input.materialInput);
      const runId = positiveIntegerString(input.runId);
      const environmentId = positiveIntegerString(input.environmentId);
      const dispatcherId = keys.includes('dispatcherId') ? positiveIntegerString(input.dispatcherId) : null;
      if (!['approve', 'revoke'].includes(input.decision)) reject();
      const owner = plain((await jsonRequest(fetchImpl, token, base)).owner);
      if (owner.login !== OWNER) reject();
      const ownerId = positiveIntegerString(owner.id);
      const environmentUrl = `${base}/environments/${OWNER_CONSENT_ENVIRONMENT}`;
      const environment = plain(await jsonRequest(fetchImpl, token, environmentUrl));
      const rules = plain(environment.protection_rules, true);
      const reviewerRules = rules.filter(rule => rule?.type === 'required_reviewers');
      const reviewerRule = reviewerRules[0];
      if (positiveIntegerString(environment.id) !== environmentId || environment.name !== OWNER_CONSENT_ENVIRONMENT
        || environment.can_admins_bypass !== false
        || environment.deployment_branch_policy?.protected_branches !== false
        || environment.deployment_branch_policy?.custom_branch_policies !== true
        || reviewerRules.length !== 1 || reviewerRule.prevent_self_review !== true
        || rules.some(rule => !['required_reviewers', 'branch_policy'].includes(rule?.type))
        || !Array.isArray(reviewerRule.reviewers) || reviewerRule.reviewers.length !== 1
        || reviewerRule.reviewers[0]?.type !== 'User'
        || reviewerRule.reviewers[0]?.reviewer?.login !== OWNER
        || positiveIntegerString(reviewerRule.reviewers[0]?.reviewer?.id) !== ownerId) reject();
      const branches = await paginate({ fetchImpl, token, url: `${environmentUrl}/deployment-branch-policies`,
        field: 'branch_policies' });
      if (branches.length !== 1 || branches[0]?.type !== 'branch' || branches[0]?.name !== 'main') reject();

      // Review history is addressed by run, so reruns cannot be used for registration.
      const runUrl = `${base}/actions/runs/${runId}`;
      const run = plain(await jsonRequest(fetchImpl, token, runUrl));
      const actorId = positiveIntegerString(run.actor?.id);
      const triggeringActorId = positiveIntegerString(run.triggering_actor?.id);
      let decisionSourceSha = scope.reviewedSourceSha;
      if (input.decision === 'revoke') {
        const main = await jsonRequest(fetchImpl, token, `${base}/git/ref/heads/main`);
        if (main.ref !== 'refs/heads/main' || main.object?.type !== 'commit'
          || typeof main.object.sha !== 'string' || !SHA40.test(main.object.sha)
          || typeof run.head_sha !== 'string' || !SHA40.test(run.head_sha)) reject();
        decisionSourceSha = run.head_sha;
        if (decisionSourceSha !== main.object.sha) {
          const comparison = await jsonRequest(fetchImpl, token,
            `${base}/compare/${decisionSourceSha}...${main.object.sha}`);
          if (comparison.status !== 'ahead' || comparison.merge_base_commit?.sha !== decisionSourceSha) reject();
        }
      }
      if (positiveIntegerString(run.id) !== runId || run.run_attempt !== 1 || run.event !== 'workflow_dispatch'
        || run.head_branch !== 'main' || run.head_sha !== decisionSourceSha
        || run.path !== WORKFLOW || run.repository?.full_name !== REPOSITORY
        || actorId !== triggeringActorId || actorId === ownerId || (dispatcherId !== null && actorId !== dispatcherId)
        || run.status !== 'completed' || run.conclusion !== 'success'
        || run.display_title !== `Nelyon B2 consent | ${input.decision} | ${releaseId}`) reject();
      const commit = await jsonRequest(fetchImpl, token, `${base}/git/commits/${scope.reviewedSourceSha}`);
      if (commit.sha !== scope.reviewedSourceSha || commit.tree?.sha !== scope.reviewedSourceTreeSha) reject();
      const jobs = await paginate({ fetchImpl, token, url: `${runUrl}/attempts/1/jobs`, field: 'jobs' });
      const jobId = validateJob(jobs, { runId, name: 'Record persistent B2 owner consent',
        approvedSha: decisionSourceSha, completed: true });
      const reviews = await jsonRequest(fetchImpl, token, `${runUrl}/approvals`, true);
      const record = reviews[0];
      if (reviews.length !== 1 || record?.state !== 'approved'
        || record?.comment !== `NELYON_RELEASE_V2_${input.decision.toUpperCase()} ${releaseId}`
        || record?.user?.login !== OWNER || positiveIntegerString(record?.user?.id) !== ownerId
        || !Array.isArray(record.environments) || record.environments.length !== 1
        || record.environments[0]?.name !== OWNER_CONSENT_ENVIRONMENT
        || positiveIntegerString(record.environments[0]?.id) !== environmentId) reject();
      const decision = Object.freeze({ schemaVersion: 2, kind: 'nelyon-b2-persistent-owner-decision',
        decision: input.decision, releaseId, materialSha256: sha256, environmentId, runId, runAttempt: 1, jobId,
        decisionSourceSha, dispatcherId: actorId, recordedAt: githubTime(run.updated_at),
        reviewer: Object.freeze({ login: OWNER, id: ownerId }) });
      const capability = Object.freeze({ schemaVersion: 2, result: 'AUTHENTICATED_PERSISTENT_OWNER_DECISION' });
      persistentDecisionCapabilities.set(capability, Object.freeze({ decision, scope }));
      return capability;
    },

    async authenticateObservation(input) {
      exact(input, ['runId', 'runAttempt', 'approvedSha', 'approvedTreeSha', 'expectedObservationSha256']);
      const runId = positiveIntegerString(input.runId);
      if (input.runAttempt !== 1 || !SHA40.test(input.approvedSha) || !SHA40.test(input.approvedTreeSha)
        || !HEX64.test(input.expectedObservationSha256)) reject();
      const repository = await jsonRequest(fetchImpl, token, base);
      const owner = plain(repository.owner);
      if (owner.login !== OWNER) reject();
      const ownerId = positiveIntegerString(owner.id);
      const run = await jsonRequest(fetchImpl, token, `${base}/actions/runs/${runId}/attempts/1`);
      const runIdentity = validateIdentityRun(run, { runId, approvedSha: input.approvedSha, completed: true });
      if (runIdentity.actor.id !== ownerId || runIdentity.triggeringActor.id !== ownerId) reject();
      const commit = await jsonRequest(fetchImpl, token, `${base}/git/commits/${input.approvedSha}`);
      if (commit.sha !== input.approvedSha || commit.tree?.sha !== input.approvedTreeSha) reject();
      const jobs = await paginate({ fetchImpl, token,
        url: `${base}/actions/runs/${runId}/attempts/1/jobs`, field: 'jobs' });
      const jobId = validateJob(jobs, { runId, name: 'Observe fresh B2 backup and Vault/Edge parity',
        approvedSha: input.approvedSha, completed: true });
      const artifacts = await paginate({ fetchImpl, token, url: `${base}/actions/runs/${runId}/artifacts`,
        field: 'artifacts' });
      const expectedName = `nelyon-b2-authority-observation-${runId}`;
      const matches = artifacts.filter(artifact => artifact?.name === expectedName);
      if (matches.length !== 1) reject();
      const artifact = plain(matches[0]);
      const artifactId = positiveIntegerString(artifact.id);
      if (!Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes < 1
        || artifact.size_in_bytes > MAX_ARCHIVE_BYTES || artifact.expired !== false
        || typeof artifact.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(artifact.digest)
        || artifact.workflow_run?.id !== Number(runId) || artifact.workflow_run?.head_branch !== 'main'
        || artifact.workflow_run?.head_sha !== input.approvedSha) reject();
      const archive = await request(fetchImpl, token, `${base}/actions/artifacts/${artifactId}/zip`,
        MAX_ARCHIVE_BYTES, 'application/vnd.github+json');
      if (archive.length !== artifact.size_in_bytes || `sha256:${digest(archive)}` !== artifact.digest) reject();
      const observationBytes = extractObservation(archive);
      const observation = parseJson(observationBytes);
      if (!canonicalBytes(observation).equals(observationBytes)) reject();
      verifyB2AuthorityObservation(observation);
      if (observation.observationSha256 !== input.expectedObservationSha256
        || observation.approvedSha !== input.approvedSha || observation.approvedTreeSha !== input.approvedTreeSha
        || observation.repository !== REPOSITORY) reject();
      const capability = Object.freeze({ schemaVersion: 1, result: 'AUTHENTICATED_AUTHORITY_OBSERVATION' });
      observationCapabilities.set(capability, Object.freeze({ observation, runId, runAttempt: 1,
        jobId, runCreatedAt: runIdentity.createdAt, actor: runIdentity.actor,
        triggeringActor: runIdentity.triggeringActor, artifact: Object.freeze({ id: artifactId, name: expectedName,
          digest: artifact.digest, bytes: archive.length, observationBytes: observationBytes.length }) }));
      return capability;
    },

    async authenticateOwnerApproval(input) {
      exact(input, ['runId', 'runAttempt', 'approvedSha', 'approvedTreeSha', 'releaseId',
        'preissuanceSha256', 'observation']);
      const observation = capabilityState(observationCapabilities, input.observation);
      const runId = positiveIntegerString(input.runId);
      if (input.runAttempt !== 1 || input.approvedSha !== observation.observation.approvedSha
        || input.approvedTreeSha !== observation.observation.approvedTreeSha
        || !HEX64.test(input.preissuanceSha256)
        || input.releaseId !== `b2-authority-${input.preissuanceSha256}`) reject();
      let evidence;
      for (let attempt = 1; attempt <= OWNER_APPROVAL_READ_ATTEMPTS; attempt += 1) {
        try {
          const repository = await jsonRequest(fetchImpl, token, base);
          const owner = plain(repository.owner);
          if (owner.login !== OWNER) reject();
          const ownerId = positiveIntegerString(owner.id);
          const run = await jsonRequest(fetchImpl, token, `${base}/actions/runs/${runId}/attempts/1`);
          const runIdentity = validateIdentityRun(run, { runId, approvedSha: input.approvedSha,
            completed: false, displayTitle: input.releaseId });
          if (runIdentity.actor.login !== OWNER || runIdentity.triggeringActor.login !== OWNER
            || runIdentity.actor.id !== ownerId || runIdentity.triggeringActor.id !== ownerId
            || runIdentity.actor.login !== observation.actor.login
            || runIdentity.triggeringActor.login !== observation.triggeringActor.login
            || runIdentity.actor.id !== observation.actor.id
            || runIdentity.triggeringActor.id !== observation.triggeringActor.id) reject();
          const jobs = await paginate({ fetchImpl, token,
            url: `${base}/actions/runs/${runId}/attempts/1/jobs`, field: 'jobs' });
          const jobId = validateJob(jobs, { runId, name: 'Issue immutable B2 private authority',
            approvedSha: input.approvedSha, completed: false });
          const runs = await paginate({ fetchImpl, token,
            url: `${base}/actions/workflows/nelyon-production-release.yml/runs?branch=main&event=workflow_dispatch&exclude_pull_requests=true`,
            field: 'workflow_runs' });
          const matching = runs.filter(item => item?.display_title === input.releaseId);
          if (matching.length !== 1 || positiveIntegerString(matching[0].id) !== runId) reject();
          const approvedAt = runIdentity.createdAt;
          if (Date.parse(approvedAt) <= Date.parse(observation.observation.completedObservedAt)) reject();
          const expiresAt = new Date(Math.min(Date.parse(observation.observation.backup.expiresAt),
            Date.parse(observation.observation.vaultEdgeParity.expiresAt))).toISOString();
          if (Date.parse(approvedAt) >= Date.parse(expiresAt)) reject();
          evidence = Object.freeze({ runIdentity, jobId, approvedAt, expiresAt });
          break;
        } catch (error) {
          if (attempt === OWNER_APPROVAL_READ_ATTEMPTS) throw error;
          await new Promise(resolve => setTimeout(resolve, OWNER_APPROVAL_READ_DELAY_MS));
        }
      }
      const { runIdentity, jobId, approvedAt, expiresAt } = evidence;
      const authorizationSha256 = digest(canonicalBytes({ schemaVersion: 1, releaseId: input.releaseId,
        preissuanceSha256: input.preissuanceSha256, observationSha256: observation.observation.observationSha256,
        observationRunId: observation.runId, observationJobId: observation.jobId,
        observationArtifactId: observation.artifact.id, observationArtifactDigest: observation.artifact.digest,
        observationActor: observation.actor, observationTriggeringActor: observation.triggeringActor,
        issueRunId: runId, issueJobId: jobId, actor: runIdentity.actor,
        triggeringActor: runIdentity.triggeringActor, approvedAt, expiresAt }));
      const approval = Object.freeze({ schemaVersion: 1, decision: 'APPROVED',
        scope: Object.freeze(['web-control-centers-b2']), authorizationSha256, approvedAt, expiresAt });
      const capability = Object.freeze({ schemaVersion: 1, result: 'AUTHENTICATED_OWNER_APPROVAL' });
      approvalCapabilities.set(capability, Object.freeze({ approval, actor: runIdentity.actor,
        triggeringActor: runIdentity.triggeringActor, runId, runAttempt: 1, jobId,
        releaseId: input.releaseId, preissuanceSha256: input.preissuanceSha256,
        observationCapability: input.observation }));
      return capability;
    },
  });
}

export function readTrustedB2PersistentOwnerDecision(capability) {
  return capabilityState(persistentDecisionCapabilities, capability).decision;
}


const archivedPersistentDecisionCapabilities = new WeakSet();
const OWNER_DECISION_EVIDENCE_DOMAIN = Buffer.from('nelyon:b2:persistent-owner-decision:v1\0', 'utf8');
const OWNER_DECISION_EVIDENCE_KIND = 'nelyon-b2-persistent-owner-decision-evidence';
const MAX_OWNER_DECISION_EVIDENCE_BYTES = 16 * 1024;

function ownerDecisionEvidenceKey(value, privateKey) {
  text(value, /^[A-Za-z0-9+/]+={0,2}$/u, 256);
  const bytes = Buffer.from(value, 'base64');
  try {
    if (bytes.length === 0 || bytes.toString('base64') !== value) reject();
    const type = privateKey ? 'pkcs8' : 'spki';
    const key = privateKey ? createPrivateKey({ key: bytes, format: 'der', type })
      : createPublicKey({ key: bytes, format: 'der', type });
    if (key.asymmetricKeyType !== 'ed25519' || !key.export({ format: 'der', type }).equals(bytes)) reject();
    return key;
  } finally { bytes.fill(0); }
}

function validateArchivedOwnerDecision(decision, scope) {
  exact(decision, ['schemaVersion', 'kind', 'decision', 'releaseId', 'materialSha256', 'environmentId',
    'runId', 'runAttempt', 'jobId', 'decisionSourceSha', 'dispatcherId', 'recordedAt', 'reviewer']);
  exact(decision.reviewer, ['login', 'id']);
  for (const value of [decision.environmentId, decision.runId, decision.jobId, decision.dispatcherId, decision.reviewer.id]) {
    if (typeof value !== 'string' || positiveIntegerString(value) !== value) reject();
  }
  const { releaseId, sha256 } = computeB2ReleaseMaterialScope(scope);
  if (decision.schemaVersion !== 2 || decision.kind !== 'nelyon-b2-persistent-owner-decision'
    || !['approve', 'revoke'].includes(decision.decision) || decision.releaseId !== releaseId
    || decision.materialSha256 !== sha256 || decision.runAttempt !== 1
    || decision.reviewer.login !== OWNER || decision.dispatcherId === decision.reviewer.id
    || typeof decision.decisionSourceSha !== 'string' || !SHA40.test(decision.decisionSourceSha)
    || (decision.decision === 'approve' && decision.decisionSourceSha !== scope.reviewedSourceSha)
    || githubTime(decision.recordedAt) !== decision.recordedAt) reject();
}

function ownerDecisionMaterialInput(scope) {
  exact(scope, ['schemaVersion', 'kind', 'owner', 'branch', 'repository', 'workflowPath', 'environment',
    'projectRef', 'reviewedSourceSha', 'reviewedSourceTreeSha', 'integrationBaseSha', 'baselineSha',
    'publicContractSha256', 'manifestSha256', 'policySha256', 'runtimeClosureSha256', 'operations',
    ...(Object.hasOwn(plain(scope), 'profile') ? ['profile'] : [])]);
  const { schemaVersion, kind, owner, branch, operations, ...materialInput } = scope;
  const computed = computeB2ReleaseMaterialScope(materialInput);
  if (canonicalJson(scope) !== canonicalJson(computed.scope)) reject();
  return materialInput;
}

/** Attest only facts authenticated by the live GitHub observer. Archived
 * capabilities cannot be re-signed into a new capture provenance. No key is
 * generated, provisioned, retained or logged by this pure boundary. */
export function signB2PersistentOwnerDecision(capability, privateKeyDerBase64) {
  try {
    const state = capabilityState(persistentDecisionCapabilities, capability);
    if (archivedPersistentDecisionCapabilities.has(capability)) reject();
    const materialInput = ownerDecisionMaterialInput(state.scope);
    validateArchivedOwnerDecision(state.decision, materialInput);
    const payload = { scope: state.scope, decision: state.decision };
    const signatureBase64 = signEd25519(null, Buffer.concat([
      OWNER_DECISION_EVIDENCE_DOMAIN, canonicalBytes(payload),
    ]), ownerDecisionEvidenceKey(privateKeyDerBase64, true)).toString('base64');
    const bytes = canonicalBytes({ schemaVersion: 1, kind: OWNER_DECISION_EVIDENCE_KIND,
      algorithm: 'Ed25519', payload, signatureBase64 });
    if (bytes.length > MAX_OWNER_DECISION_EVIDENCE_BYTES) reject();
    return bytes;
  } catch { reject(); }
}

/** The caller supplies an independently pinned key and the exact expected
 * reference. This authenticates historical claims, not current journal status,
 * retention, live execution authority or permission to dispatch. */
export function authenticateArchivedB2PersistentOwnerDecision(input) {
  try {
    exact(input, ['bytes', 'materialInput', 'dispatcherId', 'environmentId', 'runId', 'decision', 'publicKeyDerBase64']);
    const { bytes, materialInput, dispatcherId, environmentId, runId, decision, publicKeyDerBase64 } = input;
    if (types.isProxy(bytes) || !Buffer.isBuffer(bytes) || bytes.length < 2
      || bytes.length > MAX_OWNER_DECISION_EVIDENCE_BYTES) reject();
    for (const value of [dispatcherId, environmentId, runId]) {
      if (typeof value !== 'string' || positiveIntegerString(value) !== value) reject();
    }
    if (!['approve', 'revoke'].includes(decision)) reject();
    const document = parseJson(bytes);
    exact(document, ['schemaVersion', 'kind', 'algorithm', 'payload', 'signatureBase64']);
    exact(document.payload, ['scope', 'decision']);
    if (!canonicalBytes(document).equals(bytes) || document.schemaVersion !== 1
      || document.kind !== OWNER_DECISION_EVIDENCE_KIND || document.algorithm !== 'Ed25519') reject();
    const computed = computeB2ReleaseMaterialScope(materialInput);
    ownerDecisionMaterialInput(document.payload.scope);
    if (canonicalJson(document.payload.scope) !== canonicalJson(computed.scope)) reject();
    const archivedDecision = document.payload.decision;
    validateArchivedOwnerDecision(archivedDecision, materialInput);
    if (archivedDecision.dispatcherId !== dispatcherId || archivedDecision.environmentId !== environmentId
      || archivedDecision.runId !== runId || archivedDecision.decision !== decision) reject();
    text(document.signatureBase64, /^[A-Za-z0-9+/]{86}==$/u, 88);
    const signature = Buffer.from(document.signatureBase64, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== document.signatureBase64
      || !verifyEd25519(null, Buffer.concat([OWNER_DECISION_EVIDENCE_DOMAIN, canonicalBytes(document.payload)]),
        ownerDecisionEvidenceKey(publicKeyDerBase64, false), signature)) reject();
    Object.freeze(archivedDecision.reviewer);
    Object.freeze(archivedDecision);
    const capability = Object.freeze({ schemaVersion: 2, result: 'AUTHENTICATED_PERSISTENT_OWNER_DECISION' });
    archivedPersistentDecisionCapabilities.add(capability);
    persistentDecisionCapabilities.set(capability, Object.freeze({ decision: archivedDecision, scope: computed.scope,
      evidenceSha256: digest(bytes), evidencePublicKeySha256: digest(Buffer.from(publicKeyDerBase64, 'base64')) }));
    return capability;
  } catch { reject(); }
}

const MATERIAL_RELEASE_ID = /^nelyon-b2-v2-([0-9a-f]{64})$/u;
const B2_READINESS_STAGES = Object.freeze(['plan', 'gate', 'authority']);
const B2_CLOSURE_STAGES = Object.freeze(['postcheck', 'baseline', 'final-plan']);
const B2_RELEASE_STAGES = Object.freeze([...B2_READINESS_STAGES, 'migrations',
  ...B2_AUTHORITY_EDGE_FUNCTION_SCOPE.map(item => `function:${item.name}`), ...B2_CLOSURE_STAGES]);

const CREATOR_STUDIO_STAGES = Object.freeze([...B2_READINESS_STAGES,
  ...CREATOR_STUDIO_MIGRATION_VERSIONS.slice(0, -1).map(version => 'migration:' + version),
  ...CREATOR_STUDIO_FUNCTION_SCOPE.map(item => 'function:' + item.name),
  'migration:' + CREATOR_STUDIO_MIGRATION_VERSIONS.at(-1), 'web:upload', 'web:promote', ...B2_CLOSURE_STAGES]);

function releaseStages(row) {
  if (!Object.hasOwn(row, 'profile')) return B2_RELEASE_STAGES;
  if (row.profile !== CREATOR_STUDIO_PROFILE) reject();
  return CREATOR_STUDIO_STAGES;
}

const requiresB2ProviderReceipt = stage => stage.startsWith('function:') || stage.startsWith('web:')
  || stage.startsWith('migration:') || B2_CLOSURE_STAGES.includes(stage);

function ownerDecisionReference(decision, evidence) {
  const reference = { runId: decision.runId, environmentId: decision.environmentId };
  if (evidence !== undefined) {
    if (!Buffer.isBuffer(evidence) || evidence.length === 0 || evidence.length > 16 * 1024) reject();
    reference.evidence = evidence.toString('base64');
  }
  return reference;
}

function validateDecisionReference(value) {
  const keys = ['runId', 'environmentId'];
  if (Object.hasOwn(plain(value), 'evidence')) keys.push('evidence');
  exact(value, keys);
  if (positiveIntegerString(value.runId) !== value.runId
    || positiveIntegerString(value.environmentId) !== value.environmentId) reject();
  if (keys.includes('evidence')) {
    if (typeof value.evidence !== 'string' || value.evidence.length === 0 || value.evidence.length > 21848) reject();
    const bytes = Buffer.from(value.evidence, 'base64');
    if (bytes.length > 16 * 1024 || bytes.toString('base64') !== value.evidence) reject();
  }
}

// The first Creator correction remains bound to the scheduler. A subsequent
// review can cover only the already dispatched upload of this same release.
const CREATOR_READBACK_STAGE = 'function:process-scheduled-publications';

function canRegisterRuntimeSuccessor(row) {
  const last = row.checkpoints.at(-1);
  return row.profile === CREATOR_STUDIO_PROFILE
    ? last?.stage === 'web:upload' && last.status === 'PENDING' && last.dispatchedAt !== null
    : last?.stage === 'migrations' && last.status === 'VERIFIED';
}

function runtimeCorrectionStage(row) {
  return row.profile === CREATOR_STUDIO_PROFILE ? CREATOR_READBACK_STAGE : 'migrations';
}

function validateRuntimeCorrection(row, correction = row.runtimeCorrection, predecessor = null) {
  const creator = row.profile === CREATOR_STUDIO_PROFILE;
  const webSuccessor = creator && predecessor !== null;
  const keys = ['materialSha256', 'reviewedSourceSha', 'reviewedSourceTreeSha', 'runtimeClosureSha256',
    'approvalSha256', 'approvalReference'];
  if (creator) keys.push('functionStage', 'functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt');
  else keys.push('migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256');
  if (predecessor) keys.push('predecessorMaterialSha256', 'predecessorReviewedSourceSha');
  if (webSuccessor) keys.push('webIntentId', 'webFence', 'webExpectedPostStateSha256', 'webDispatchedAt', 'webRunId');
  else if (predecessor) keys.push('migrationVerifiedAt');
  exact(correction, keys);
  if ([correction.materialSha256, correction.runtimeClosureSha256, correction.approvalSha256,
    ...(creator ? [correction.functionIntentId, correction.functionExpectedPostStateSha256]
      : [correction.migrationIntentId, correction.migrationExpectedPostStateSha256])]
    .some(value => typeof value !== 'string' || !HEX64.test(value))
    || [correction.reviewedSourceSha, correction.reviewedSourceTreeSha]
      .some(value => typeof value !== 'string' || !SHA40.test(value))
    || correction.materialSha256 === row.materialSha256 || row.approvalSha256 === null
    || correction.approvalSha256 === row.approvalSha256) reject();
  validateDecisionReference(correction.approvalReference);
  if (!Object.hasOwn(correction.approvalReference, 'evidence')
    || correction.approvalReference.environmentId !== row.approvalReference.environmentId
    || correction.approvalReference.runId === row.approvalReference.runId) reject();
  if (creator) {
    const target = row.checkpoints.find(entry => entry.stage === CREATOR_READBACK_STAGE);
    if (!target || target.dispatchedAt === null || correction.functionStage !== target.stage
      || correction.functionIntentId !== target.intentId || correction.functionFence !== target.fence
      || correction.functionExpectedPostStateSha256 !== target.expectedPostStateSha256
      || correction.functionDispatchedAt !== target.dispatchedAt) reject();
    if (webSuccessor) {
      const upload = row.checkpoints.find(entry => entry.stage === 'web:upload');
      if (target.status !== 'VERIFIED' || !upload || upload.dispatchedAt === null
        || correction.predecessorMaterialSha256 !== predecessor.materialSha256
        || correction.predecessorReviewedSourceSha !== predecessor.reviewedSourceSha
        || runtimeReferencesOverlap(correction, predecessor)
        || correction.webRunId !== upload.runId || correction.webIntentId !== upload.intentId
        || correction.webFence !== upload.fence || correction.webDispatchedAt !== upload.dispatchedAt
        || correction.webExpectedPostStateSha256 !== upload.expectedPostStateSha256) reject();
    }
    return;
  }
  const migration = row.checkpoints.find(entry => entry.stage === 'migrations');
  if (!migration || migration.dispatchedAt === null || migration.intentId !== correction.migrationIntentId
    || migration.fence !== correction.migrationFence
    || migration.expectedPostStateSha256 !== correction.migrationExpectedPostStateSha256) reject();
  if (predecessor && (correction.predecessorMaterialSha256 !== predecessor.materialSha256
    || correction.predecessorReviewedSourceSha !== predecessor.reviewedSourceSha
    || correction.materialSha256 === predecessor.materialSha256
    || correction.reviewedSourceSha === predecessor.reviewedSourceSha
    || correction.reviewedSourceTreeSha === predecessor.reviewedSourceTreeSha
    || correction.runtimeClosureSha256 === predecessor.runtimeClosureSha256
    || correction.approvalSha256 === predecessor.approvalSha256
    || correction.approvalReference.runId === predecessor.approvalReference.runId
    || migration.status !== 'VERIFIED' || correction.migrationVerifiedAt !== migration.verifiedAt)) reject();
}

function runtimeReferencesOverlap(left, right) {
  return ['materialSha256', 'reviewedSourceSha', 'reviewedSourceTreeSha', 'runtimeClosureSha256', 'approvalSha256']
    .some(key => left[key] === right[key]) || left.approvalReference.runId === right.approvalReference.runId;
}

const B2_READBACK_SUCCESSOR_STAGE = 'function:ai-handoff';

function validateRuntimeReadbackReference(row, successor, predecessor, earlier, requireAdoption = false) {
  if (!predecessor || earlier.some(reference => !reference)) reject();
  const keys = ['materialSha256', 'reviewedSourceSha', 'reviewedSourceTreeSha', 'runtimeClosureSha256',
    'approvalSha256', 'approvalReference', 'migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256',
    'predecessorMaterialSha256', 'predecessorReviewedSourceSha', 'migrationVerifiedAt',
    'functionStage', 'functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt'];
  if (Object.hasOwn(plain(successor), 'functionAdoptionSha256')) keys.push('functionAdoptionSha256');
  exact(successor, keys);
  const { functionStage, functionIntentId, functionFence, functionExpectedPostStateSha256,
    functionDispatchedAt, functionAdoptionSha256, ...reference } = successor;
  validateRuntimeCorrection(row, reference, predecessor);
  if (earlier.some(prior => runtimeReferencesOverlap(reference, prior))) reject();
  const checkpoint = row.checkpoints.find(entry => entry.stage === B2_READBACK_SUCCESSOR_STAGE);
  if (functionStage !== B2_READBACK_SUCCESSOR_STAGE || !checkpoint || checkpoint.dispatchedAt === null
    || functionIntentId !== checkpoint.intentId || functionFence !== checkpoint.fence
    || functionExpectedPostStateSha256 !== checkpoint.expectedPostStateSha256
    || functionDispatchedAt !== checkpoint.dispatchedAt) reject();
  if (keys.includes('functionAdoptionSha256') && (functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
    || checkpoint.dispatchedAt >= B2_AI_HANDOFF_V42_ADOPTION.updatedAt)) reject();
  if (requireAdoption && (functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
    || predecessor.functionAdoptionSha256 !== functionAdoptionSha256)) reject();
}

function pendingB2Postcheck(row) {
  const index = releaseStages(row).indexOf('postcheck');
  const checkpoint = row.checkpoints.at(-1);
  return row.checkpoints.length === index + 1
    && row.checkpoints.slice(0, index).every(entry => entry.status === 'VERIFIED')
    && checkpoint?.stage === 'postcheck' && checkpoint.status === 'PENDING' && checkpoint.dispatchedAt !== null;
}

function validateRuntimePostcheckRpcReference(row, reference) {
  exact(reference, ['materialSha256', 'reviewedSourceSha', 'reviewedSourceTreeSha', 'runtimeClosureSha256',
    'approvalSha256', 'approvalReference', 'migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256',
    'predecessorMaterialSha256', 'predecessorReviewedSourceSha', 'migrationVerifiedAt',
    'functionStage', 'functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt',
    'functionAdoptionSha256', 'postcheckStage', 'postcheckIntentId', 'postcheckFence',
    'postcheckExpectedPostStateSha256', 'postcheckDispatchedAt']);
  const { postcheckStage, postcheckIntentId, postcheckFence, postcheckExpectedPostStateSha256,
    postcheckDispatchedAt, ...runtimeReference } = reference;
  validateRuntimeReadbackReference(row, runtimeReference, row.runtimeProviderArchiveProof, [
    row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair,
    row.runtimeArchiveTransportRepair, row.runtimeArchiveEncodingRepair,
  ], true);
  const checkpoint = row.checkpoints.find(entry => entry.stage === 'postcheck');
  if (postcheckStage !== 'postcheck' || !checkpoint || checkpoint.dispatchedAt === null
    || postcheckIntentId !== checkpoint.intentId || postcheckFence !== checkpoint.fence
    || postcheckExpectedPostStateSha256 !== checkpoint.expectedPostStateSha256
    || postcheckDispatchedAt !== checkpoint.dispatchedAt) reject();
}

function readyB2BaselineProviderRepair(row) {
  const index = releaseStages(row).indexOf('baseline');
  return row.checkpoints.length === index
    && row.checkpoints.every(entry => entry.status === 'VERIFIED')
    && row.checkpoints.at(-1)?.stage === 'postcheck';
}

function validateRuntimeBaselineProviderReference(row, reference) {
  exact(reference, ['materialSha256', 'reviewedSourceSha', 'reviewedSourceTreeSha', 'runtimeClosureSha256',
    'approvalSha256', 'approvalReference', 'migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256',
    'predecessorMaterialSha256', 'predecessorReviewedSourceSha', 'migrationVerifiedAt',
    'functionStage', 'functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt',
    'functionAdoptionSha256', 'postcheckStage', 'postcheckIntentId', 'postcheckFence',
    'postcheckExpectedPostStateSha256', 'postcheckDispatchedAt', 'postcheckVerifiedAt', 'postcheckProviderReceiptSha256']);
  const { postcheckStage, postcheckIntentId, postcheckFence, postcheckExpectedPostStateSha256,
    postcheckDispatchedAt, postcheckVerifiedAt, postcheckProviderReceiptSha256, ...runtimeReference } = reference;
  validateRuntimeReadbackReference(row, runtimeReference, row.runtimePostcheckRpcRepair, [
    row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair,
    row.runtimeArchiveTransportRepair, row.runtimeArchiveEncodingRepair, row.runtimeProviderArchiveProof,
  ], true);
  const checkpoint = row.checkpoints.find(entry => entry.stage === 'postcheck');
  if (postcheckStage !== 'postcheck' || !checkpoint || checkpoint.status !== 'VERIFIED' || checkpoint.dispatchedAt === null
    || postcheckIntentId !== checkpoint.intentId || postcheckFence !== checkpoint.fence
    || postcheckExpectedPostStateSha256 !== checkpoint.expectedPostStateSha256
    || postcheckDispatchedAt !== checkpoint.dispatchedAt || postcheckVerifiedAt !== checkpoint.verifiedAt
    || postcheckProviderReceiptSha256 !== checkpoint.providerReceiptSha256) reject();
}

function validateReleaseCheckpoints(row, revision, fences) {
  const stages = releaseStages(row);
  if (!Array.isArray(row.checkpoints) || row.checkpoints.length > stages.length
    || (row.approvalSha256 === null && row.checkpoints.length !== 0)) reject();
  let priorFence = 0;
  let priorVerifiedAt = null;
  for (const [index, entry] of row.checkpoints.entries()) {
    const keys = ['stage', 'fence', 'status', 'runId', 'runAttempt', 'enteredAt', 'verifiedAt',
      'dispatchedAt', 'intentId', 'evidenceSha256', 'expectedPostStateSha256'];
    const recordsReceipt = requiresB2ProviderReceipt(stages[index]) && entry?.status === 'VERIFIED';
    if (recordsReceipt) keys.push('providerReceiptSha256');
    if (Object.hasOwn(entry, 'webRecovery')) {
      keys.push('webRecovery');
      const { webRecovery: retry } = entry;
      exact(retry, ['runId', 'fence', 'dispatchedAt', 'evidenceSha256']);
      if (row.profile !== CREATOR_STUDIO_PROFILE || entry.stage !== 'web:upload' || !row.runtimeSuccessor
        || entry.dispatchedAt === null || positiveIntegerString(retry.runId) !== retry.runId
        || retry.runId === entry.runId || !Number.isSafeInteger(retry.fence) || retry.fence <= entry.fence
        || retry.fence > revision || fences.has(retry.fence) || githubTime(retry.dispatchedAt) !== retry.dispatchedAt
        || retry.dispatchedAt <= entry.dispatchedAt || (entry.verifiedAt && retry.dispatchedAt > entry.verifiedAt)
        || typeof retry.evidenceSha256 !== 'string' || !HEX64.test(retry.evidenceSha256)) reject();
    }
    exact(entry, keys);
    if (recordsReceipt && (typeof entry.providerReceiptSha256 !== 'string' || !HEX64.test(entry.providerReceiptSha256))) reject();
    if (entry.stage !== stages[index] || !Number.isSafeInteger(entry.fence)
      || entry.fence <= priorFence || entry.fence > revision || fences.has(entry.fence)
      || positiveIntegerString(entry.runId) !== entry.runId || entry.runAttempt !== 1
      || [entry.intentId, entry.evidenceSha256, entry.expectedPostStateSha256]
        .some(value => typeof value !== 'string' || !HEX64.test(value))) reject();
    const enteredAt = githubTime(entry.enteredAt);
    if (enteredAt !== entry.enteredAt || (priorVerifiedAt !== null && enteredAt < priorVerifiedAt)) reject();
    if (entry.dispatchedAt !== null
      && (githubTime(entry.dispatchedAt) !== entry.dispatchedAt || entry.dispatchedAt < enteredAt)) reject();
    if (entry.status === 'PENDING') {
      if (index !== row.checkpoints.length - 1 || entry.verifiedAt !== null || row.status === 'COMPLETED') reject();
    } else if (entry.status !== 'VERIFIED' || entry.dispatchedAt === null
      || githubTime(entry.verifiedAt) !== entry.verifiedAt || entry.verifiedAt < entry.dispatchedAt) reject();
    priorFence = entry.webRecovery?.fence ?? entry.fence;
    priorVerifiedAt = entry.verifiedAt;
    fences.add(entry.fence);
    if (entry.webRecovery) fences.add(entry.webRecovery.fence);
  }
  const finished = row.checkpoints.length === stages.length
    && row.checkpoints.at(-1)?.status === 'VERIFIED';
  if ((row.status === 'COMPLETED' && !finished) || (row.status === 'OPEN' && finished)) reject();
}

function consentHeadState(snapshot) {
  exact(snapshot, ['bytes', 'sha256', 'etag']);
  if (!Buffer.isBuffer(snapshot.bytes) || typeof snapshot.sha256 !== 'string'
    || digest(snapshot.bytes) !== snapshot.sha256 || typeof snapshot.etag !== 'string'
    || !/^"[0-9a-f]{32}"$/u.test(snapshot.etag)) reject();
  const state = parseJson(snapshot.bytes);
  if (!Buffer.from(canonicalJson(state), 'utf8').equals(snapshot.bytes)) reject();
  return validateConsentState(state);
}

function validateConsentState(state) {
  exact(state, ['schemaVersion', 'revision', 'consents']);
  if (state.schemaVersion !== 2 || !Number.isSafeInteger(state.revision) || state.revision < 0
    || !Array.isArray(state.consents) || (state.revision === 0) !== (state.consents.length === 0)
    || state.consents.length > state.revision) reject();
  const ids = new Set();
  const fences = new Set();
  const corrections = new Set();
  let open = null;
  let pending = null;
  for (const row of state.consents) {
    const keys = ['releaseId', 'materialSha256', 'status', 'reviewerId',
      'approvalSha256', 'approvalReference', 'revocationSha256', 'revocationReference', 'checkpoints'];
    if (Object.hasOwn(plain(row), 'profile')) keys.push('profile');
    if (Object.hasOwn(row, 'runtimeCorrection')) keys.push('runtimeCorrection');
    if (Object.hasOwn(row, 'runtimeSuccessor')) keys.push('runtimeSuccessor');
    if (Object.hasOwn(row, 'runtimeReadbackSuccessor')) keys.push('runtimeReadbackSuccessor');
    if (Object.hasOwn(row, 'runtimeReadbackRepair')) keys.push('runtimeReadbackRepair');
    if (Object.hasOwn(row, 'runtimeArchiveTransportRepair')) keys.push('runtimeArchiveTransportRepair');
    if (Object.hasOwn(row, 'runtimeArchiveEncodingRepair')) keys.push('runtimeArchiveEncodingRepair');
    if (Object.hasOwn(row, 'runtimeProviderArchiveProof')) keys.push('runtimeProviderArchiveProof');
    if (Object.hasOwn(row, 'runtimePostcheckRpcRepair')) keys.push('runtimePostcheckRpcRepair');
    if (Object.hasOwn(row, 'runtimeBaselineProviderRepair')) keys.push('runtimeBaselineProviderRepair');
    exact(row, keys);
    if (row.profile === CREATOR_STUDIO_PROFILE && keys.some(key => key.startsWith('runtime')
      && !['runtimeCorrection', 'runtimeSuccessor'].includes(key))) reject();
    if (typeof row.releaseId !== 'string' || typeof row.materialSha256 !== 'string'
      || !MATERIAL_RELEASE_ID.test(row.releaseId) || row.releaseId !== `nelyon-b2-v2-${row.materialSha256}`
      || ids.has(row.releaseId) || typeof row.reviewerId !== 'string'
      || positiveIntegerString(row.reviewerId) !== row.reviewerId
      || (row.approvalSha256 !== null && (typeof row.approvalSha256 !== 'string' || !HEX64.test(row.approvalSha256)))
      || (row.approvalSha256 === null) !== (row.approvalReference === null)) reject();
    if (row.approvalReference !== null) validateDecisionReference(row.approvalReference);
    if (row.status === 'OPEN' || row.status === 'COMPLETED') {
      if (row.approvalSha256 === null || row.revocationSha256 !== null || row.revocationReference !== null) reject();
      if (row.status === 'OPEN') {
        if (open !== null) reject();
        open = row.releaseId;
      }
    } else if (row.status !== 'REVOKED' || typeof row.revocationSha256 !== 'string'
      || !HEX64.test(row.revocationSha256)) reject();
    if (row.status === 'REVOKED') validateDecisionReference(row.revocationReference);
    validateReleaseCheckpoints(row, state.revision, fences);
    if (keys.includes('runtimeCorrection')) {
      validateRuntimeCorrection(row);
      if (corrections.has(row.runtimeCorrection.materialSha256)) reject();
      corrections.add(row.runtimeCorrection.materialSha256);
    }
    if (keys.includes('runtimeSuccessor')) {
      if (!keys.includes('runtimeCorrection')) reject();
      validateRuntimeCorrection(row, row.runtimeSuccessor, row.runtimeCorrection);
      if (corrections.has(row.runtimeSuccessor.materialSha256)) reject();
      corrections.add(row.runtimeSuccessor.materialSha256);
    }
    if (keys.includes('runtimeReadbackSuccessor')) {
      validateRuntimeReadbackReference(row, row.runtimeReadbackSuccessor, row.runtimeSuccessor, [row.runtimeCorrection]);
      if (corrections.has(row.runtimeReadbackSuccessor.materialSha256)) reject();
      corrections.add(row.runtimeReadbackSuccessor.materialSha256);
    }
    if (keys.includes('runtimeReadbackRepair')) {
      validateRuntimeReadbackReference(row, row.runtimeReadbackRepair, row.runtimeReadbackSuccessor,
        [row.runtimeCorrection, row.runtimeSuccessor], true);
      if (corrections.has(row.runtimeReadbackRepair.materialSha256)) reject();
      corrections.add(row.runtimeReadbackRepair.materialSha256);
    }
    if (keys.includes('runtimeArchiveTransportRepair')) {
      validateRuntimeReadbackReference(row, row.runtimeArchiveTransportRepair, row.runtimeReadbackRepair,
        [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor], true);
      if (corrections.has(row.runtimeArchiveTransportRepair.materialSha256)) reject();
      corrections.add(row.runtimeArchiveTransportRepair.materialSha256);
    }
    if (keys.includes('runtimeArchiveEncodingRepair')) {
      validateRuntimeReadbackReference(row, row.runtimeArchiveEncodingRepair, row.runtimeArchiveTransportRepair,
        [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair], true);
      if (corrections.has(row.runtimeArchiveEncodingRepair.materialSha256)) reject();
      corrections.add(row.runtimeArchiveEncodingRepair.materialSha256);
    }
    if (keys.includes('runtimeProviderArchiveProof')) {
      validateRuntimeReadbackReference(row, row.runtimeProviderArchiveProof, row.runtimeArchiveEncodingRepair,
        [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair,
          row.runtimeArchiveTransportRepair], true);
      if (corrections.has(row.runtimeProviderArchiveProof.materialSha256)) reject();
      corrections.add(row.runtimeProviderArchiveProof.materialSha256);
    }
    if (keys.includes('runtimePostcheckRpcRepair')) {
      validateRuntimePostcheckRpcReference(row, row.runtimePostcheckRpcRepair);
      if (corrections.has(row.runtimePostcheckRpcRepair.materialSha256)) reject();
      corrections.add(row.runtimePostcheckRpcRepair.materialSha256);
    }
    if (keys.includes('runtimeBaselineProviderRepair')) {
      validateRuntimeBaselineProviderReference(row, row.runtimeBaselineProviderRepair);
      if (corrections.has(row.runtimeBaselineProviderRepair.materialSha256)) reject();
      corrections.add(row.runtimeBaselineProviderRepair.materialSha256);
    }
    if (row.checkpoints.at(-1)?.status === 'PENDING') {
      if (pending !== null) reject();
      pending = row.releaseId;
    }
    ids.add(row.releaseId);
  }
  if (open !== null && pending !== null && open !== pending) reject();
  if (state.consents.some(row => corrections.has(row.materialSha256))) reject();
  return state;
}

// Reject executable JavaScript values before inspecting the existing JSON record
// grammar. Provider history is data; validation must not invoke getters or traps.
function journalPlainData(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (!value || typeof value !== 'object' || types.isProxy(value) || ancestors.has(value)) reject();
  const array = Array.isArray(value);
  if (![array ? Array.prototype : Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.getOwnPropertySymbols(value).length !== 0) reject();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors);
  if (array) {
    const length = descriptors.length?.value;
    if (!Number.isSafeInteger(length) || length < 0 || keys.length !== length + 1) reject();
    for (let index = 0; index < length; index += 1) {
      if (!Object.hasOwn(descriptors, String(index))) reject();
    }
  }
  ancestors.add(value);
  try {
    for (const key of keys) {
      if (array && key === 'length') continue;
      const descriptor = descriptors[key];
      if (!Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true) reject();
      journalPlainData(descriptor.value, ancestors);
    }
  } finally { ancestors.delete(value); }
}

/** Pure history grammar only. This does not authenticate owner decisions,
 * prove a provider effect, or authorize an execution. Stamped retirement needs
 * a separately trusted no-launch disposition and is deliberately rejected here. */
export function validateB2JournalTransition(previous, next) {
  try {
    journalPlainData(previous);
    journalPlainData(next);
    validateConsentState(previous);
    validateConsentState(next);
    if (previous.revision === Number.MAX_SAFE_INTEGER || next.revision !== previous.revision + 1) reject();
    const same = (left, right) => canonicalJson(left) === canonicalJson(right);
    const except = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
    const before = new Map(previous.consents.map(row => [row.releaseId, row]));
    const after = new Map(next.consents.map(row => [row.releaseId, row]));
    if ([...before.keys()].some(id => !after.has(id)) || after.size > before.size + 1) reject();
    const changed = next.consents.filter(row => !before.has(row.releaseId) || !same(row, before.get(row.releaseId)));
    // A revision-only write fences an uncertain older conditional write. Row
    // order is immaterial: writeRow moves its one changed consent to the end.
    if (changed.length === 0) return true;
    if (changed.length !== 1) reject();
    const current = changed[0], prior = before.get(current.releaseId);
    if (!prior) {
      if (Object.hasOwn(current, 'runtimeCorrection') || Object.hasOwn(current, 'runtimeSuccessor')
        || Object.hasOwn(current, 'runtimeReadbackSuccessor') || Object.hasOwn(current, 'runtimeReadbackRepair')
        || Object.hasOwn(current, 'runtimeArchiveTransportRepair') || Object.hasOwn(current, 'runtimeArchiveEncodingRepair')
        || Object.hasOwn(current, 'runtimeProviderArchiveProof') || Object.hasOwn(current, 'runtimePostcheckRpcRepair')
        || Object.hasOwn(current, 'runtimeBaselineProviderRepair') || current.checkpoints.length !== 0 || !['OPEN', 'REVOKED'].includes(current.status)
        || (current.status === 'REVOKED' && current.approvalSha256 !== null)) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeCorrection') && Object.hasOwn(current, 'runtimeCorrection')) {
      const pending = prior.checkpoints.at(-1);
      if (prior.status !== 'OPEN' || pending?.stage !== runtimeCorrectionStage(prior) || pending.status !== 'PENDING'
        || pending.dispatchedAt === null || !same(prior, except(current, ['runtimeCorrection']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeSuccessor') && Object.hasOwn(current, 'runtimeSuccessor')) {
      if (prior.status !== 'OPEN' || !prior.runtimeCorrection || !canRegisterRuntimeSuccessor(prior)
        || !same(prior, except(current, ['runtimeSuccessor']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeReadbackSuccessor') && Object.hasOwn(current, 'runtimeReadbackSuccessor')) {
      const checkpoint = prior.checkpoints.at(-1);
      if (prior.status !== 'OPEN' || !prior.runtimeCorrection || !prior.runtimeSuccessor
        || checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING'
        || checkpoint.dispatchedAt === null || !same(prior, except(current, ['runtimeReadbackSuccessor']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeReadbackRepair') && Object.hasOwn(current, 'runtimeReadbackRepair')) {
      const checkpoint = prior.checkpoints.at(-1);
      if (prior.status !== 'OPEN' || prior.runtimeReadbackSuccessor?.functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
        || checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING'
        || checkpoint.dispatchedAt === null || !same(prior, except(current, ['runtimeReadbackRepair']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeArchiveTransportRepair') && Object.hasOwn(current, 'runtimeArchiveTransportRepair')) {
      const checkpoint = prior.checkpoints.at(-1);
      if (prior.status !== 'OPEN' || prior.runtimeReadbackRepair?.functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
        || checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING'
        || checkpoint.dispatchedAt === null || !same(prior, except(current, ['runtimeArchiveTransportRepair']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeArchiveEncodingRepair') && Object.hasOwn(current, 'runtimeArchiveEncodingRepair')) {
      const checkpoint = prior.checkpoints.at(-1);
      if (prior.status !== 'OPEN' || prior.runtimeArchiveTransportRepair?.functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
        || checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING'
        || checkpoint.dispatchedAt === null || !same(prior, except(current, ['runtimeArchiveEncodingRepair']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeProviderArchiveProof') && Object.hasOwn(current, 'runtimeProviderArchiveProof')) {
      const checkpoint = prior.checkpoints.at(-1);
      if (prior.status !== 'OPEN' || prior.runtimeArchiveEncodingRepair?.functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
        || checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING'
        || checkpoint.dispatchedAt === null || !same(prior, except(current, ['runtimeProviderArchiveProof']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimePostcheckRpcRepair') && Object.hasOwn(current, 'runtimePostcheckRpcRepair')) {
      if (prior.status !== 'OPEN' || prior.runtimeProviderArchiveProof?.functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
        || !pendingB2Postcheck(prior) || !same(prior, except(current, ['runtimePostcheckRpcRepair']))) reject();
      return true;
    }
    if (!Object.hasOwn(prior, 'runtimeBaselineProviderRepair') && Object.hasOwn(current, 'runtimeBaselineProviderRepair')) {
      if (prior.status !== 'OPEN' || prior.runtimePostcheckRpcRepair?.functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
        || !readyB2BaselineProviderRepair(prior) || !same(prior, except(current, ['runtimeBaselineProviderRepair']))) reject();
      return true;
    }
    if (!same(except(prior, ['status', 'revocationSha256', 'revocationReference', 'checkpoints']),
      except(current, ['status', 'revocationSha256', 'revocationReference', 'checkpoints']))) reject();
    if (prior.status === 'COMPLETED') reject();
    if (prior.status === 'REVOKED') {
      if (current.status !== 'REVOKED' || current.revocationSha256 !== prior.revocationSha256
        || !same(current.revocationReference, prior.revocationReference)) reject();
    } else if (current.status === 'REVOKED') {
      if (!same(current.checkpoints, prior.checkpoints)) reject();
      return true;
    }
    const oldEntries = prior.checkpoints, entries = current.checkpoints;
    if (entries.length === oldEntries.length + 1) {
      const entry = entries.at(-1);
      if (prior.status !== 'OPEN' || current.status !== 'OPEN'
        || !same(entries.slice(0, -1), oldEntries) || entry.status !== 'PENDING'
        || entry.dispatchedAt !== null || entry.fence !== next.revision) reject();
      return true;
    }
    if (entries.length === oldEntries.length - 1) {
      const retired = oldEntries.at(-1);
      if (current.status !== prior.status || retired.status !== 'PENDING' || retired.dispatchedAt !== null
        || !same(entries, oldEntries.slice(0, -1))) reject();
      return true;
    }
    if (entries.length !== oldEntries.length || entries.length === 0
      || !same(entries.slice(0, -1), oldEntries.slice(0, -1))) reject();
    const oldEntry = oldEntries.at(-1), entry = entries.at(-1);
    if (oldEntry.status !== 'PENDING') reject();
    if (oldEntry.dispatchedAt === null) {
      if (prior.status !== 'OPEN' || current.status !== 'OPEN' || entry.status !== 'PENDING'
        || entry.dispatchedAt === null
        || !same(except(oldEntry, ['dispatchedAt', 'evidenceSha256']), except(entry, ['dispatchedAt', 'evidenceSha256']))) reject();
      return true;
    }
    if (!oldEntry.webRecovery && entry.webRecovery) {
      if (prior.status !== 'OPEN' || current.status !== 'OPEN' || !prior.runtimeSuccessor
        || entry.webRecovery.fence !== next.revision || !same(oldEntry, except(entry, ['webRecovery']))) reject();
      return true;
    }
    if (entry.status !== 'VERIFIED'
      || !same(except(oldEntry, ['status', 'verifiedAt']),
        except(entry, ['status', 'verifiedAt', 'providerReceiptSha256']))
      || current.status !== (prior.status === 'OPEN' && entries.length === releaseStages(prior).length ? 'COMPLETED' : prior.status)) reject();
    return true;
  } catch { reject(); }
}

/** Conditional admission and effect reconciliation share the consent head.
 * verifyEffect must be a trusted provider read, returning an exact successor
 * digest or null for an unresolved result. Its output is never a retry permit. */
export function createB2ReleaseConsentControl(store, { verifyEffect, now = () => new Date().toISOString() } = {}) {
  exact(store, ['readHead', 'compareAndSwap']);
  if ([store.readHead, store.compareAndSwap, now, ...(verifyEffect === undefined ? [] : [verifyEffect])]
    .some(value => typeof value !== 'function' || types.isProxy(value))) reject();
  const { readHead, compareAndSwap } = store;
  const permits = new WeakMap();
  const activeDispatches = new WeakMap();
  async function writeRow(current, state, row) {
    if (state.revision === Number.MAX_SAFE_INTEGER) reject();
    const consents = state.consents.filter(item => item.releaseId !== row.releaseId).concat(row);
    const bytes = Buffer.from(canonicalJson({ schemaVersion: 2, revision: state.revision + 1, consents }), 'utf8');
    const written = await compareAndSwap(current.etag, bytes);
    if (written === null) reject();
    consentHeadState(written);
    if (!written.bytes.equals(bytes)) reject();
    return Object.freeze(row);
  }
  function hasUnstampedReadiness(row) {
    const pending = row.checkpoints.at(-1);
    return pending?.status === 'PENDING' && pending.dispatchedAt === null
      && B2_READINESS_STAGES.includes(pending.stage);
  }
  async function retireRevokedReadiness(current, state, row) {
    if (row.status !== 'REVOKED') reject();
    if (!hasUnstampedReadiness(row)) return Object.freeze(row);
    return writeRow(current, state, { ...row, checkpoints: row.checkpoints.slice(0, -1) });
  }
  async function readApproval(capability, allowedStatuses) {
    const { decision, scope } = capabilityState(persistentDecisionCapabilities, capability);
    if (decision.decision !== 'approve') reject();
    const current = await readHead();
    const state = consentHeadState(current);
    const row = state.consents.find(item => item.releaseId === decision.releaseId && allowedStatuses.includes(item.status));
    if (!row || row.profile !== scope.profile || row.reviewerId !== decision.reviewer.id
      || row.approvalReference?.runId !== decision.runId
      || row.approvalReference.environmentId !== decision.environmentId
      || row.approvalSha256 !== digest(Buffer.from(canonicalJson(decision), 'utf8'))) reject();
    return { current, state, row, scope };
  }
  function runtimeCorrectionFor(row, oldCapability, correctedCapability, evidence) {
    const original = capabilityState(persistentDecisionCapabilities, oldCapability);
    const corrected = capabilityState(persistentDecisionCapabilities, correctedCapability);
    const oldDecision = original.decision, decision = corrected.decision;
    const scope = corrected.scope, oldScope = original.scope;
    const runtimeFields = new Set(['reviewedSourceSha', 'reviewedSourceTreeSha', 'publicContractSha256', 'runtimeClosureSha256']);
    const stableScope = value => Object.fromEntries(Object.entries(value).filter(([key]) => !runtimeFields.has(key)));
    if (!archivedPersistentDecisionCapabilities.has(oldCapability)
      || !archivedPersistentDecisionCapabilities.has(correctedCapability)
      || original.evidencePublicKeySha256 !== corrected.evidencePublicKeySha256
      || typeof row.approvalReference?.evidence !== 'string'
      || original.evidenceSha256 !== digest(Buffer.from(row.approvalReference.evidence, 'base64'))
      || oldDecision.decision !== 'approve' || decision.decision !== 'approve'
      || oldDecision.reviewer.id !== decision.reviewer.id || oldDecision.dispatcherId !== decision.dispatcherId
      || oldDecision.environmentId !== decision.environmentId || oldDecision.runId === decision.runId
      || oldDecision.materialSha256 === decision.materialSha256
      || scope.reviewedSourceSha === oldScope.reviewedSourceSha
      || scope.reviewedSourceTreeSha === oldScope.reviewedSourceTreeSha
      || scope.runtimeClosureSha256 === oldScope.runtimeClosureSha256
      || canonicalJson(stableScope(oldScope)) !== canonicalJson(stableScope(scope))
      || !Buffer.isBuffer(evidence) || types.isProxy(evidence) || digest(evidence) !== corrected.evidenceSha256) reject();
    const target = row.checkpoints.find(entry => entry.stage === runtimeCorrectionStage(row));
    if (!target || target.dispatchedAt === null || decision.recordedAt <= target.dispatchedAt
      || decision.recordedAt <= oldDecision.recordedAt) reject();
    return Object.freeze({ materialSha256: decision.materialSha256, reviewedSourceSha: scope.reviewedSourceSha,
      reviewedSourceTreeSha: scope.reviewedSourceTreeSha, runtimeClosureSha256: scope.runtimeClosureSha256,
      approvalSha256: digest(Buffer.from(canonicalJson(decision), 'utf8')),
      approvalReference: ownerDecisionReference(decision, evidence),
      ...(row.profile === CREATOR_STUDIO_PROFILE ? {
        functionStage: target.stage, functionIntentId: target.intentId, functionFence: target.fence,
        functionExpectedPostStateSha256: target.expectedPostStateSha256, functionDispatchedAt: target.dispatchedAt,
      } : { migrationIntentId: target.intentId, migrationFence: target.fence,
        migrationExpectedPostStateSha256: target.expectedPostStateSha256 }) });
  }
  function runtimeSuccessorFor(row, oldCapability, firstCapability, nextCapability, evidence) {
    const first = row.runtimeCorrection;
    if (!first || canonicalJson(runtimeCorrectionFor(row, oldCapability, firstCapability,
      Buffer.from(first.approvalReference.evidence, 'base64'))) !== canonicalJson(first)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, nextCapability, evidence);
    const firstDecision = capabilityState(persistentDecisionCapabilities, firstCapability).decision;
    const nextDecision = capabilityState(persistentDecisionCapabilities, nextCapability).decision;
    if (row.profile === CREATOR_STUDIO_PROFILE) {
      const upload = row.checkpoints.find(entry => entry.stage === 'web:upload');
      if (!upload?.dispatchedAt || nextDecision.recordedAt <= upload.dispatchedAt
        || nextDecision.recordedAt <= firstDecision.recordedAt || runtimeReferencesOverlap(next, first)) reject();
      const successor = Object.freeze({ ...next, predecessorMaterialSha256: first.materialSha256,
        predecessorReviewedSourceSha: first.reviewedSourceSha, webIntentId: upload.intentId, webFence: upload.fence,
        webExpectedPostStateSha256: upload.expectedPostStateSha256, webDispatchedAt: upload.dispatchedAt, webRunId: upload.runId });
      validateRuntimeCorrection(row, successor, first);
      return successor;
    }
    const migration = row.checkpoints.find(entry => entry.stage === 'migrations');
    if (migration?.status !== 'VERIFIED' || nextDecision.recordedAt <= migration.verifiedAt
      || nextDecision.recordedAt <= firstDecision.recordedAt
      || next.materialSha256 === first.materialSha256 || next.reviewedSourceSha === first.reviewedSourceSha
      || next.reviewedSourceTreeSha === first.reviewedSourceTreeSha
      || next.runtimeClosureSha256 === first.runtimeClosureSha256
      || next.approvalSha256 === first.approvalSha256 || next.approvalReference.runId === first.approvalReference.runId) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: first.materialSha256,
      predecessorReviewedSourceSha: first.reviewedSourceSha, migrationVerifiedAt: migration.verifiedAt });
  }
  function runtimeReadbackSuccessorFor(row, oldCapability, firstCapability, secondCapability, thirdCapability, evidence, functionAdoptionSha256) {
    const second = row.runtimeSuccessor;
    if (!second || canonicalJson(runtimeSuccessorFor(row, oldCapability, firstCapability, secondCapability,
      Buffer.from(second.approvalReference.evidence, 'base64'))) !== canonicalJson(second)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, thirdCapability, evidence);
    const secondDecision = capabilityState(persistentDecisionCapabilities, secondCapability).decision;
    const thirdDecision = capabilityState(persistentDecisionCapabilities, thirdCapability).decision;
    const checkpoint = row.checkpoints.find(entry => entry.stage === B2_READBACK_SUCCESSOR_STAGE);
    if (!checkpoint || checkpoint.dispatchedAt === null
      || thirdDecision.recordedAt <= secondDecision.recordedAt || thirdDecision.recordedAt <= checkpoint.dispatchedAt
      || runtimeReferencesOverlap(next, row.runtimeCorrection) || runtimeReferencesOverlap(next, second)) reject();
    if (functionAdoptionSha256 !== undefined && (functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || checkpoint.dispatchedAt >= B2_AI_HANDOFF_V42_ADOPTION.updatedAt
      || thirdDecision.recordedAt <= B2_AI_HANDOFF_V42_ADOPTION.updatedAt)) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: second.materialSha256,
      predecessorReviewedSourceSha: second.reviewedSourceSha, migrationVerifiedAt: second.migrationVerifiedAt,
      functionStage: checkpoint.stage, functionIntentId: checkpoint.intentId, functionFence: checkpoint.fence,
      functionExpectedPostStateSha256: checkpoint.expectedPostStateSha256, functionDispatchedAt: checkpoint.dispatchedAt,
      ...(functionAdoptionSha256 === undefined ? {} : { functionAdoptionSha256 }) });
  }
  function runtimeReadbackRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability, fourthCapability,
    evidence, functionAdoptionSha256) {
    const third = row.runtimeReadbackSuccessor;
    if (!third || functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || third.functionAdoptionSha256 !== functionAdoptionSha256
      || canonicalJson(runtimeReadbackSuccessorFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
        Buffer.from(third.approvalReference.evidence, 'base64'), functionAdoptionSha256)) !== canonicalJson(third)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, fourthCapability, evidence);
    const thirdDecision = capabilityState(persistentDecisionCapabilities, thirdCapability).decision;
    const fourthDecision = capabilityState(persistentDecisionCapabilities, fourthCapability).decision;
    if (fourthDecision.recordedAt <= thirdDecision.recordedAt
      || [row.runtimeCorrection, row.runtimeSuccessor, third].some(previous => runtimeReferencesOverlap(next, previous))) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: third.materialSha256,
      predecessorReviewedSourceSha: third.reviewedSourceSha, migrationVerifiedAt: third.migrationVerifiedAt,
      functionStage: third.functionStage, functionIntentId: third.functionIntentId, functionFence: third.functionFence,
      functionExpectedPostStateSha256: third.functionExpectedPostStateSha256, functionDispatchedAt: third.functionDispatchedAt,
      functionAdoptionSha256 });
  }
  function runtimeArchiveTransportRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
    fourthCapability, fifthCapability, evidence, functionAdoptionSha256) {
    const fourth = row.runtimeReadbackRepair;
    if (!fourth || functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || fourth.functionAdoptionSha256 !== functionAdoptionSha256
      || canonicalJson(runtimeReadbackRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
        fourthCapability, Buffer.from(fourth.approvalReference.evidence, 'base64'), functionAdoptionSha256)) !== canonicalJson(fourth)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, fifthCapability, evidence);
    const fourthDecision = capabilityState(persistentDecisionCapabilities, fourthCapability).decision;
    const fifthDecision = capabilityState(persistentDecisionCapabilities, fifthCapability).decision;
    if (fifthDecision.recordedAt <= fourthDecision.recordedAt
      || [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, fourth]
        .some(previous => runtimeReferencesOverlap(next, previous))) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: fourth.materialSha256,
      predecessorReviewedSourceSha: fourth.reviewedSourceSha, migrationVerifiedAt: fourth.migrationVerifiedAt,
      functionStage: fourth.functionStage, functionIntentId: fourth.functionIntentId, functionFence: fourth.functionFence,
      functionExpectedPostStateSha256: fourth.functionExpectedPostStateSha256, functionDispatchedAt: fourth.functionDispatchedAt,
      functionAdoptionSha256 });
  }
  function runtimeArchiveEncodingRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
    fourthCapability, fifthCapability, sixthCapability, evidence, functionAdoptionSha256) {
    const fifth = row.runtimeArchiveTransportRepair;
    if (!fifth || functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || fifth.functionAdoptionSha256 !== functionAdoptionSha256
      || canonicalJson(runtimeArchiveTransportRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
        fourthCapability, fifthCapability, Buffer.from(fifth.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(fifth)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, sixthCapability, evidence);
    const fifthDecision = capabilityState(persistentDecisionCapabilities, fifthCapability).decision;
    const sixthDecision = capabilityState(persistentDecisionCapabilities, sixthCapability).decision;
    if (sixthDecision.recordedAt <= fifthDecision.recordedAt
      || [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair, fifth]
        .some(previous => runtimeReferencesOverlap(next, previous))) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: fifth.materialSha256,
      predecessorReviewedSourceSha: fifth.reviewedSourceSha, migrationVerifiedAt: fifth.migrationVerifiedAt,
      functionStage: fifth.functionStage, functionIntentId: fifth.functionIntentId, functionFence: fifth.functionFence,
      functionExpectedPostStateSha256: fifth.functionExpectedPostStateSha256, functionDispatchedAt: fifth.functionDispatchedAt,
      functionAdoptionSha256 });
  }
  function runtimeProviderArchiveProofFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
    fourthCapability, fifthCapability, sixthCapability, seventhCapability, evidence, functionAdoptionSha256) {
    const sixth = row.runtimeArchiveEncodingRepair;
    if (!sixth || functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || sixth.functionAdoptionSha256 !== functionAdoptionSha256
      || canonicalJson(runtimeArchiveEncodingRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
        fourthCapability, fifthCapability, sixthCapability, Buffer.from(sixth.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(sixth)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, seventhCapability, evidence);
    const sixthDecision = capabilityState(persistentDecisionCapabilities, sixthCapability).decision;
    const seventhDecision = capabilityState(persistentDecisionCapabilities, seventhCapability).decision;
    if (seventhDecision.recordedAt <= sixthDecision.recordedAt
      || [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair,
        row.runtimeArchiveTransportRepair, sixth].some(previous => runtimeReferencesOverlap(next, previous))) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: sixth.materialSha256,
      predecessorReviewedSourceSha: sixth.reviewedSourceSha, migrationVerifiedAt: sixth.migrationVerifiedAt,
      functionStage: sixth.functionStage, functionIntentId: sixth.functionIntentId, functionFence: sixth.functionFence,
      functionExpectedPostStateSha256: sixth.functionExpectedPostStateSha256, functionDispatchedAt: sixth.functionDispatchedAt,
      functionAdoptionSha256 });
  }
  function runtimePostcheckRpcRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
    fourthCapability, fifthCapability, sixthCapability, seventhCapability, eighthCapability, evidence, functionAdoptionSha256) {
    const seventh = row.runtimeProviderArchiveProof;
    if (!seventh || functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || seventh.functionAdoptionSha256 !== functionAdoptionSha256
      || canonicalJson(runtimeProviderArchiveProofFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
        fourthCapability, fifthCapability, sixthCapability, seventhCapability, Buffer.from(seventh.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(seventh)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, eighthCapability, evidence);
    const seventhDecision = capabilityState(persistentDecisionCapabilities, seventhCapability).decision;
    const eighthDecision = capabilityState(persistentDecisionCapabilities, eighthCapability).decision;
    const checkpoint = row.checkpoints.find(entry => entry.stage === 'postcheck');
    if (!checkpoint || checkpoint.dispatchedAt === null || eighthDecision.recordedAt <= checkpoint.dispatchedAt
      || eighthDecision.recordedAt <= seventhDecision.recordedAt
      || [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair,
        row.runtimeArchiveTransportRepair, row.runtimeArchiveEncodingRepair, seventh]
        .some(previous => runtimeReferencesOverlap(next, previous))) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: seventh.materialSha256,
      predecessorReviewedSourceSha: seventh.reviewedSourceSha, migrationVerifiedAt: seventh.migrationVerifiedAt,
      functionStage: seventh.functionStage, functionIntentId: seventh.functionIntentId, functionFence: seventh.functionFence,
      functionExpectedPostStateSha256: seventh.functionExpectedPostStateSha256, functionDispatchedAt: seventh.functionDispatchedAt,
      functionAdoptionSha256, postcheckStage: checkpoint.stage, postcheckIntentId: checkpoint.intentId, postcheckFence: checkpoint.fence,
      postcheckExpectedPostStateSha256: checkpoint.expectedPostStateSha256, postcheckDispatchedAt: checkpoint.dispatchedAt });
  }
  function runtimeBaselineProviderRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
    fourthCapability, fifthCapability, sixthCapability, seventhCapability, eighthCapability, ninthCapability,
    evidence, functionAdoptionSha256) {
    const eighth = row.runtimePostcheckRpcRepair;
    if (!eighth || functionAdoptionSha256 !== B2_AI_HANDOFF_V42_ADOPTION_SHA256
      || eighth.functionAdoptionSha256 !== functionAdoptionSha256
      || canonicalJson(runtimePostcheckRpcRepairFor(row, oldCapability, firstCapability, secondCapability, thirdCapability,
        fourthCapability, fifthCapability, sixthCapability, seventhCapability, eighthCapability,
        Buffer.from(eighth.approvalReference.evidence, 'base64'), functionAdoptionSha256)) !== canonicalJson(eighth)) reject();
    const next = runtimeCorrectionFor(row, oldCapability, ninthCapability, evidence);
    const eighthDecision = capabilityState(persistentDecisionCapabilities, eighthCapability).decision;
    const ninthDecision = capabilityState(persistentDecisionCapabilities, ninthCapability).decision;
    const checkpoint = row.checkpoints.find(entry => entry.stage === 'postcheck');
    if (!checkpoint || checkpoint.status !== 'VERIFIED' || checkpoint.dispatchedAt === null
      || ninthDecision.recordedAt <= checkpoint.verifiedAt || ninthDecision.recordedAt <= eighthDecision.recordedAt
      || [row.runtimeCorrection, row.runtimeSuccessor, row.runtimeReadbackSuccessor, row.runtimeReadbackRepair,
        row.runtimeArchiveTransportRepair, row.runtimeArchiveEncodingRepair, row.runtimeProviderArchiveProof, eighth]
        .some(previous => runtimeReferencesOverlap(next, previous))) reject();
    return Object.freeze({ ...next, predecessorMaterialSha256: eighth.materialSha256,
      predecessorReviewedSourceSha: eighth.reviewedSourceSha, migrationVerifiedAt: eighth.migrationVerifiedAt,
      functionStage: eighth.functionStage, functionIntentId: eighth.functionIntentId, functionFence: eighth.functionFence,
      functionExpectedPostStateSha256: eighth.functionExpectedPostStateSha256, functionDispatchedAt: eighth.functionDispatchedAt,
      functionAdoptionSha256, postcheckStage: checkpoint.stage, postcheckIntentId: checkpoint.intentId, postcheckFence: checkpoint.fence,
      postcheckExpectedPostStateSha256: checkpoint.expectedPostStateSha256, postcheckDispatchedAt: checkpoint.dispatchedAt,
      postcheckVerifiedAt: checkpoint.verifiedAt, postcheckProviderReceiptSha256: checkpoint.providerReceiptSha256 });
  }
  async function readReference(materialInput, predicate) {
    const { releaseId } = computeB2ReleaseMaterialScope(materialInput);
    const state = consentHeadState(await readHead());
    const row = state.consents.find(item => item.releaseId === releaseId && predicate(item));
    if (!row?.approvalReference) reject();
    return Object.freeze({ ...row.approvalReference, decision: 'approve' });
  }
  async function discardUndispatched(capability, intentId, originalEtag) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const latest = await readApproval(capability, ['OPEN', 'REVOKED']);
      const pending = latest.row.checkpoints.at(-1);
      const ours = pending?.intentId === intentId && pending.status === 'PENDING';
      if (ours && pending.dispatchedAt !== null) return;
      if (!ours && latest.current.etag !== originalEtag) return;
      // Either retire our positive readback or invalidate the original PUT's
      // precondition before a delayed provider commit can reserve the stage.
      const row = ours ? { ...latest.row, checkpoints: latest.row.checkpoints.slice(0, -1) } : latest.row;
      try {
        await writeRow(latest.current, latest.state, row);
        return;
      } catch (error) {
        if (attempt === 1) throw error;
      }
    }
  }
  async function verifyLivePermit(records, permit, renewal, minimumValidityMs) {
    const admission = records.get(permit);
    if (!admission || typeof renewal?.current !== 'function') reject();
    const minimum = minimumValidityMs ?? admission.window.minimumValidityMs;
    if (!Number.isSafeInteger(minimum) || minimum < admission.window.minimumValidityMs) reject();
    function checkedTime() {
      const current = now();
      if (githubTime(current) !== current || current < admission.checkedAt) reject();
      admission.checkedAt = current;
      return current;
    }
    checkedTime();
    const evidence = await renewal.current(minimum);
    const { row } = await readApproval(admission.capability, ['OPEN']);
    const pending = row.checkpoints.at(-1);
    if (records.get(permit) !== admission || pending?.status !== 'PENDING'
      || pending.intentId !== permit.intentId || pending.fence !== permit.fence
      || pending.stage !== permit.stage || pending.dispatchedAt !== admission.dispatchedAt
      || pending.expectedPostStateSha256 !== permit.expectedPostStateSha256) reject();
    if (admission.recoveryRunId && (!row.runtimeSuccessor
      || (admission.webRecovery ? canonicalJson(pending.webRecovery) !== canonicalJson(admission.webRecovery)
        : pending.webRecovery !== undefined))) reject();
    verifyFreshB2ReleaseEvidence(evidence, { ...admission.window, minimumValidityMs: minimum, requestedAt: checkedTime() });
    admission.evidence = evidence;
    admission.minimumValidityMs = Math.max(admission.minimumValidityMs ?? admission.window.minimumValidityMs, minimum);
  }
  function verifiedEffect(intent, observed) {
    if (!requiresB2ProviderReceipt(intent.stage)) {
      if (observed !== intent.expectedPostStateSha256) reject();
      return {};
    }
    exact(observed, ['postStateSha256', 'providerReceiptSha256']);
    if (observed.postStateSha256 !== intent.expectedPostStateSha256
      || typeof observed.providerReceiptSha256 !== 'string' || !HEX64.test(observed.providerReceiptSha256)
      || (intent.status === 'VERIFIED' && observed.providerReceiptSha256 !== intent.providerReceiptSha256)) reject();
    return { providerReceiptSha256: observed.providerReceiptSha256 };
  }
  async function executeStage(capability, input, renewal, { effect, prepareReadinessReceipt, prepareProvider, providerStage }) {
    exact(input, ['stage', 'runId', 'runAttempt', 'minimumValidityMs', 'expectedPostStateSha256']);
    const executor = prepareProvider ?? effect;
    if (!verifyEffect || typeof renewal?.current !== 'function' || typeof executor !== 'function'
      || types.isProxy(executor)
      || typeof input.stage !== 'string'
      || (providerStage === 'migrations' && input.stage !== 'migrations' && !input.stage.startsWith('migration:'))
      || (providerStage === 'web' && !input.stage.startsWith('web:'))
      || (providerStage === 'functions' && !input.stage.startsWith('function:'))
      || (prepareReadinessReceipt !== undefined && (!B2_READINESS_STAGES.includes(input.stage)
        || typeof prepareReadinessReceipt !== 'function' || types.isProxy(prepareReadinessReceipt)))) reject();
    const { row, scope } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
    if (row.profile === CREATOR_STUDIO_PROFILE && !B2_READINESS_STAGES.includes(input.stage)
      && !B2_CLOSURE_STAGES.includes(input.stage) && !prepareProvider) reject();
    const checkpoint = row.checkpoints.find(item => item.stage === input.stage);
    let recoveringUpload = false;
    if (checkpoint) {
      if (checkpoint.expectedPostStateSha256 !== input.expectedPostStateSha256) reject();
      if (checkpoint.status === 'VERIFIED') {
        const verified = Object.freeze({ releaseId: row.releaseId, ...checkpoint });
        verifiedEffect(verified, await verifyEffect(verified, scope));
        return verified;
      }
      if (checkpoint.dispatchedAt !== null) {
        const observed = await control.reconcile(capability, checkpoint);
        // Only a separately reviewed successor may recover a failed upload after the
        // provider has proved the complete original inventory is still in place.
        if (observed.status !== 'PENDING' || row.profile !== CREATOR_STUDIO_PROFILE
          || providerStage !== 'web' || input.stage !== 'web:upload' || !row.runtimeSuccessor
          || checkpoint.webRecovery || observed.webRecovery) return observed;
        recoveringUpload = true;
      } else if (!await control.releaseReservation(capability, checkpoint)) reject();
    }
    if (row.status !== 'OPEN') reject();
    const evidence = await renewal.current(input.minimumValidityMs);
    let permit;
    if (recoveringUpload) {
      if (positiveIntegerString(input.runId) !== input.runId || input.runId === checkpoint.runId || input.runAttempt !== 1) reject();
      const window = { releaseId: row.releaseId, approvedSha: scope.reviewedSourceSha,
        approvedTreeSha: scope.reviewedSourceTreeSha, minimumValidityMs: input.minimumValidityMs };
      const checkedAt = now();
      verifyFreshB2ReleaseEvidence(evidence, { ...window, requestedAt: checkedAt });
      permit = Object.freeze({ releaseId: row.releaseId, ...checkpoint });
      permits.set(permit, { capability, evidence, window, checkedAt, dispatchedAt: checkpoint.dispatchedAt,
        recoveryRunId: input.runId });
    } else permit = await control.admit(capability, { ...input, evidence });
    if (prepareReadinessReceipt) await prepareReadinessReceipt(permit);
    if (prepareProvider) {
      let dispatch;
      let preparationEnded = false;
      try {
        await prepareProvider(permit, prepareLaunch => {
          if (preparationEnded || dispatch) reject();
          dispatch = (async () => {
            let launch;
            try {
              launch = await prepareLaunch();
              if (typeof launch !== 'function' || types.isProxy(launch)) reject();
            } catch (error) {
              permits.delete(permit);
              if (!recoveringUpload) await discardUndispatched(capability, permit.intentId);
              throw error;
            }
            return control.dispatch(permit, launch);
          })();
          return dispatch;
        });
      } finally {
        preparationEnded = true;
        if (dispatch) await dispatch;
      }
      if (!dispatch) reject();
    } else {
      await control.dispatch(permit, effect);
    }
    return control.reconcile(capability, permit);
  }
  const control = Object.freeze({
    readApprovalReference(materialInput) {
      return readReference(materialInput, row => row.status === 'OPEN');
    },
    readReconciliationReference(materialInput) {
      return readReference(materialInput, row => row.checkpoints.at(-1)?.status === 'PENDING');
    },
    readObservationReference(materialInput) {
      return readReference(materialInput, () => true);
    },
    async readActive(capability) {
      const { row } = await readApproval(capability, ['OPEN']);
      return Object.freeze(row);
    },
    async readReleaseProgress(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return Object.freeze(row);
    },
    async readRuntimeCorrectionReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeCorrection ? Object.freeze(row.runtimeCorrection) : null;
    },
    async verifyRuntimeCorrection(oldApproval, correctedApproval) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const correction = row.runtimeCorrection;
      if (!correction || canonicalJson(runtimeCorrectionFor(row, oldApproval, correctedApproval,
        Buffer.from(correction.approvalReference.evidence, 'base64'))) !== canonicalJson(correction)) reject();
      return Object.freeze(correction);
    },
    async recordRuntimeCorrection(oldApproval, correctedApproval, evidence) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const correction = runtimeCorrectionFor(row, oldApproval, correctedApproval, evidence);
      if (row.runtimeCorrection) {
        if (canonicalJson(row.runtimeCorrection) !== canonicalJson(correction)) reject();
        return Object.freeze(row.runtimeCorrection);
      }
      const pending = row.checkpoints.at(-1);
      if (pending?.stage !== runtimeCorrectionStage(row) || pending.status !== 'PENDING' || pending.dispatchedAt === null
        || state.consents.some(item => item.materialSha256 === correction.materialSha256
          || item.runtimeCorrection?.materialSha256 === correction.materialSha256
          || item.runtimeSuccessor?.materialSha256 === correction.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === correction.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === correction.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === correction.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === correction.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === correction.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === correction.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === correction.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeCorrection: correction });
      return correction;
    },
    async readRuntimeSuccessorReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeSuccessor ? Object.freeze(row.runtimeSuccessor) : null;
    },
    async verifyRuntimeSuccessor(oldApproval, firstCorrectedApproval, nextCorrectedApproval) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const successor = row.runtimeSuccessor;
      if (!successor || canonicalJson(runtimeSuccessorFor(row, oldApproval, firstCorrectedApproval,
        nextCorrectedApproval, Buffer.from(successor.approvalReference.evidence, 'base64'))) !== canonicalJson(successor)) reject();
      return Object.freeze(successor);
    },
    async recordRuntimeSuccessor(oldApproval, firstCorrectedApproval, nextCorrectedApproval, evidence) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const successor = runtimeSuccessorFor(row, oldApproval, firstCorrectedApproval, nextCorrectedApproval, evidence);
      if (row.runtimeSuccessor) {
        if (canonicalJson(row.runtimeSuccessor) !== canonicalJson(successor)) reject();
        return Object.freeze(row.runtimeSuccessor);
      }
      if (!canRegisterRuntimeSuccessor(row)
        || state.consents.some(item => item.materialSha256 === successor.materialSha256
          || item.runtimeCorrection?.materialSha256 === successor.materialSha256
          || item.runtimeSuccessor?.materialSha256 === successor.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === successor.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === successor.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === successor.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === successor.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === successor.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === successor.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === successor.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeSuccessor: successor });
      return successor;
    },
    async readRuntimeReadbackSuccessorReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeReadbackSuccessor ? Object.freeze(row.runtimeReadbackSuccessor) : null;
    },
    async verifyRuntimeReadbackSuccessor(oldApproval, firstApproval, secondApproval, thirdApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const successor = row.runtimeReadbackSuccessor;
      if (!successor || canonicalJson(runtimeReadbackSuccessorFor(row, oldApproval, firstApproval, secondApproval,
        thirdApproval, Buffer.from(successor.approvalReference.evidence, 'base64'), functionAdoptionSha256)) !== canonicalJson(successor)) reject();
      return Object.freeze(successor);
    },
    async recordRuntimeReadbackSuccessor(oldApproval, firstApproval, secondApproval, thirdApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const successor = runtimeReadbackSuccessorFor(row, oldApproval, firstApproval, secondApproval, thirdApproval, evidence, functionAdoptionSha256);
      if (row.runtimeReadbackSuccessor) {
        if (canonicalJson(row.runtimeReadbackSuccessor) !== canonicalJson(successor)) reject();
        return Object.freeze(row.runtimeReadbackSuccessor);
      }
      const checkpoint = row.checkpoints.at(-1);
      if (checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING'
        || checkpoint.dispatchedAt === null
        || state.consents.some(item => item.materialSha256 === successor.materialSha256
          || item.runtimeCorrection?.materialSha256 === successor.materialSha256
          || item.runtimeSuccessor?.materialSha256 === successor.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === successor.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === successor.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === successor.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === successor.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === successor.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === successor.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === successor.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeReadbackSuccessor: successor });
      return successor;
    },
    async readRuntimeReadbackRepairReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeReadbackRepair ? Object.freeze(row.runtimeReadbackRepair) : null;
    },
    async verifyRuntimeReadbackRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const repair = row.runtimeReadbackRepair;
      if (!repair || canonicalJson(runtimeReadbackRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, Buffer.from(repair.approvalReference.evidence, 'base64'), functionAdoptionSha256)) !== canonicalJson(repair)) reject();
      return Object.freeze(repair);
    },
    async recordRuntimeReadbackRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const repair = runtimeReadbackRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, evidence, functionAdoptionSha256);
      if (row.runtimeReadbackRepair) {
        if (canonicalJson(row.runtimeReadbackRepair) !== canonicalJson(repair)) reject();
        return Object.freeze(row.runtimeReadbackRepair);
      }
      const checkpoint = row.checkpoints.at(-1);
      if (checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING' || checkpoint.dispatchedAt === null
        || state.consents.some(item => item.materialSha256 === repair.materialSha256
          || item.runtimeCorrection?.materialSha256 === repair.materialSha256
          || item.runtimeSuccessor?.materialSha256 === repair.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === repair.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === repair.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === repair.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === repair.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === repair.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === repair.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === repair.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeReadbackRepair: repair });
      return repair;
    },
    async readRuntimeArchiveTransportRepairReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeArchiveTransportRepair ? Object.freeze(row.runtimeArchiveTransportRepair) : null;
    },
    async verifyRuntimeArchiveTransportRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const repair = row.runtimeArchiveTransportRepair;
      if (!repair || canonicalJson(runtimeArchiveTransportRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, Buffer.from(repair.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(repair)) reject();
      return Object.freeze(repair);
    },
    async recordRuntimeArchiveTransportRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const repair = runtimeArchiveTransportRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, evidence, functionAdoptionSha256);
      if (row.runtimeArchiveTransportRepair) {
        if (canonicalJson(row.runtimeArchiveTransportRepair) !== canonicalJson(repair)) reject();
        return Object.freeze(row.runtimeArchiveTransportRepair);
      }
      const checkpoint = row.checkpoints.at(-1);
      if (checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING' || checkpoint.dispatchedAt === null
        || state.consents.some(item => item.materialSha256 === repair.materialSha256
          || item.runtimeCorrection?.materialSha256 === repair.materialSha256
          || item.runtimeSuccessor?.materialSha256 === repair.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === repair.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === repair.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === repair.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === repair.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === repair.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === repair.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === repair.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeArchiveTransportRepair: repair });
      return repair;
    },
    async readRuntimeArchiveEncodingRepairReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeArchiveEncodingRepair ? Object.freeze(row.runtimeArchiveEncodingRepair) : null;
    },
    async verifyRuntimeArchiveEncodingRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const repair = row.runtimeArchiveEncodingRepair;
      if (!repair || canonicalJson(runtimeArchiveEncodingRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, Buffer.from(repair.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(repair)) reject();
      return Object.freeze(repair);
    },
    async recordRuntimeArchiveEncodingRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const repair = runtimeArchiveEncodingRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, evidence, functionAdoptionSha256);
      if (row.runtimeArchiveEncodingRepair) {
        if (canonicalJson(row.runtimeArchiveEncodingRepair) !== canonicalJson(repair)) reject();
        return Object.freeze(row.runtimeArchiveEncodingRepair);
      }
      const checkpoint = row.checkpoints.at(-1);
      if (checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING' || checkpoint.dispatchedAt === null
        || state.consents.some(item => item.materialSha256 === repair.materialSha256
          || item.runtimeCorrection?.materialSha256 === repair.materialSha256
          || item.runtimeSuccessor?.materialSha256 === repair.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === repair.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === repair.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === repair.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === repair.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === repair.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === repair.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === repair.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeArchiveEncodingRepair: repair });
      return repair;
    },
    async readRuntimeProviderArchiveProofReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeProviderArchiveProof ? Object.freeze(row.runtimeProviderArchiveProof) : null;
    },
    async verifyRuntimeProviderArchiveProof(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, seventhApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const proof = row.runtimeProviderArchiveProof;
      if (!proof || canonicalJson(runtimeProviderArchiveProofFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, seventhApproval, Buffer.from(proof.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(proof)) reject();
      return Object.freeze(proof);
    },
    async recordRuntimeProviderArchiveProof(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, seventhApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const proof = runtimeProviderArchiveProofFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, seventhApproval, evidence, functionAdoptionSha256);
      if (row.runtimeProviderArchiveProof) {
        if (canonicalJson(row.runtimeProviderArchiveProof) !== canonicalJson(proof)) reject();
        return Object.freeze(row.runtimeProviderArchiveProof);
      }
      const checkpoint = row.checkpoints.at(-1);
      if (checkpoint?.stage !== B2_READBACK_SUCCESSOR_STAGE || checkpoint.status !== 'PENDING' || checkpoint.dispatchedAt === null
        || state.consents.some(item => item.materialSha256 === proof.materialSha256
          || item.runtimeCorrection?.materialSha256 === proof.materialSha256
          || item.runtimeSuccessor?.materialSha256 === proof.materialSha256
          || item.runtimeReadbackSuccessor?.materialSha256 === proof.materialSha256
          || item.runtimeReadbackRepair?.materialSha256 === proof.materialSha256
          || item.runtimeArchiveTransportRepair?.materialSha256 === proof.materialSha256
          || item.runtimeArchiveEncodingRepair?.materialSha256 === proof.materialSha256
          || item.runtimeProviderArchiveProof?.materialSha256 === proof.materialSha256
          || item.runtimePostcheckRpcRepair?.materialSha256 === proof.materialSha256
          || item.runtimeBaselineProviderRepair?.materialSha256 === proof.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeProviderArchiveProof: proof });
      return proof;
    },
    async readRuntimePostcheckRpcRepairReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimePostcheckRpcRepair ? Object.freeze(row.runtimePostcheckRpcRepair) : null;
    },
    async verifyRuntimePostcheckRpcRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, seventhApproval, eighthApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const repair = row.runtimePostcheckRpcRepair;
      if (!repair || canonicalJson(runtimePostcheckRpcRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, seventhApproval, eighthApproval, Buffer.from(repair.approvalReference.evidence, 'base64'),
        functionAdoptionSha256)) !== canonicalJson(repair)) reject();
      return Object.freeze(repair);
    },
    async recordRuntimePostcheckRpcRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, seventhApproval, eighthApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const repair = runtimePostcheckRpcRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, seventhApproval, eighthApproval, evidence, functionAdoptionSha256);
      if (row.runtimePostcheckRpcRepair) {
        if (canonicalJson(row.runtimePostcheckRpcRepair) !== canonicalJson(repair)) reject();
        return Object.freeze(row.runtimePostcheckRpcRepair);
      }
      if (!pendingB2Postcheck(row) || state.consents.some(item => item.materialSha256 === repair.materialSha256
        || item.runtimeCorrection?.materialSha256 === repair.materialSha256
        || item.runtimeSuccessor?.materialSha256 === repair.materialSha256
        || item.runtimeReadbackSuccessor?.materialSha256 === repair.materialSha256
        || item.runtimeReadbackRepair?.materialSha256 === repair.materialSha256
        || item.runtimeArchiveTransportRepair?.materialSha256 === repair.materialSha256
        || item.runtimeArchiveEncodingRepair?.materialSha256 === repair.materialSha256
        || item.runtimeProviderArchiveProof?.materialSha256 === repair.materialSha256
        || item.runtimePostcheckRpcRepair?.materialSha256 === repair.materialSha256
        || item.runtimeBaselineProviderRepair?.materialSha256 === repair.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimePostcheckRpcRepair: repair });
      return repair;
    },
    async readRuntimeBaselineProviderRepairReference(capability) {
      const { row } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      return row.runtimeBaselineProviderRepair ? Object.freeze(row.runtimeBaselineProviderRepair) : null;
    },
    async verifyRuntimeBaselineProviderRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, seventhApproval, eighthApproval, ninthApproval, functionAdoptionSha256) {
      const { row } = await readApproval(oldApproval, ['OPEN', 'REVOKED', 'COMPLETED']);
      const repair = row.runtimeBaselineProviderRepair;
      if (!repair || canonicalJson(runtimeBaselineProviderRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, seventhApproval, eighthApproval, ninthApproval,
        Buffer.from(repair.approvalReference.evidence, 'base64'), functionAdoptionSha256)) !== canonicalJson(repair)) reject();
      return Object.freeze(repair);
    },
    async recordRuntimeBaselineProviderRepair(oldApproval, firstApproval, secondApproval, thirdApproval, fourthApproval,
      fifthApproval, sixthApproval, seventhApproval, eighthApproval, ninthApproval, evidence, functionAdoptionSha256) {
      const { current, state, row } = await readApproval(oldApproval, ['OPEN']);
      const repair = runtimeBaselineProviderRepairFor(row, oldApproval, firstApproval, secondApproval, thirdApproval,
        fourthApproval, fifthApproval, sixthApproval, seventhApproval, eighthApproval, ninthApproval, evidence, functionAdoptionSha256);
      if (row.runtimeBaselineProviderRepair) {
        if (canonicalJson(row.runtimeBaselineProviderRepair) !== canonicalJson(repair)) reject();
        return Object.freeze(row.runtimeBaselineProviderRepair);
      }
      if (!readyB2BaselineProviderRepair(row) || state.consents.some(item => item.materialSha256 === repair.materialSha256
        || item.runtimeCorrection?.materialSha256 === repair.materialSha256
        || item.runtimeSuccessor?.materialSha256 === repair.materialSha256
        || item.runtimeReadbackSuccessor?.materialSha256 === repair.materialSha256
        || item.runtimeReadbackRepair?.materialSha256 === repair.materialSha256
        || item.runtimeArchiveTransportRepair?.materialSha256 === repair.materialSha256
        || item.runtimeArchiveEncodingRepair?.materialSha256 === repair.materialSha256
        || item.runtimeProviderArchiveProof?.materialSha256 === repair.materialSha256
        || item.runtimePostcheckRpcRepair?.materialSha256 === repair.materialSha256
        || item.runtimeBaselineProviderRepair?.materialSha256 === repair.materialSha256)) reject();
      await writeRow(current, state, { ...row, runtimeBaselineProviderRepair: repair });
      return repair;
    },
    async admit(capability, input) {
      exact(input, ['stage', 'runId', 'runAttempt', 'minimumValidityMs', 'expectedPostStateSha256', 'evidence']);
      const { stage, runId, runAttempt, minimumValidityMs, expectedPostStateSha256, evidence } = input;
      if (!verifyEffect || positiveIntegerString(runId) !== runId || runAttempt !== 1
        || typeof expectedPostStateSha256 !== 'string' || !HEX64.test(expectedPostStateSha256)) reject();
      const { current, state, row, scope } = await readApproval(capability, ['OPEN']);
      if (state.consents.some(item => item.checkpoints.at(-1)?.status === 'PENDING')
        || stage !== releaseStages(row)[row.checkpoints.length]) reject();
      const enteredAt = now();
      const window = { releaseId: row.releaseId, approvedSha: scope.reviewedSourceSha,
        approvedTreeSha: scope.reviewedSourceTreeSha, minimumValidityMs };
      verifyFreshB2ReleaseEvidence(evidence, { ...window, requestedAt: enteredAt });
      if (enteredAt < (row.checkpoints.at(-1)?.verifiedAt ?? enteredAt)) reject();
      const intentId = randomBytes(32).toString('hex');
      const entry = { stage, fence: state.revision + 1, status: 'PENDING', runId, runAttempt, enteredAt, intentId,
        dispatchedAt: null, verifiedAt: null, evidenceSha256: evidence.evidenceSha256, expectedPostStateSha256 };
      try {
        await writeRow(current, state, { ...row, checkpoints: [...row.checkpoints, entry] });
        verifyFreshB2ReleaseEvidence(evidence, { ...window, requestedAt: now() });
      } catch (error) {
        // Only this pre-return path proves no caller could have dispatched the intent.
        await discardUndispatched(capability, intentId, current.etag);
        throw error;
      }
      const permit = Object.freeze({ releaseId: row.releaseId, ...entry });
      permits.set(permit, { capability, evidence, window, checkedAt: enteredAt, dispatchedAt: null });
      return permit;
    },
    verifyActiveReservation(permit, renewal, minimumValidityMs) {
      return verifyLivePermit(permits, permit, renewal, minimumValidityMs);
    },
    verifyActiveDispatch(permit, renewal, minimumValidityMs) {
      return verifyLivePermit(activeDispatches, permit, renewal, minimumValidityMs);
    },
    async dispatch(permit, effect) {
      const admission = permits.get(permit);
      if (!admission || typeof effect !== 'function' || types.isProxy(effect)) reject();
      permits.delete(permit);
      const { capability, evidence, window } = admission;
      const minimumValidityMs = admission.minimumValidityMs ?? window.minimumValidityMs;
      const { current, state, row } = await readApproval(capability, ['OPEN']);
      const pending = row.checkpoints.at(-1);
      if (pending?.intentId !== permit.intentId || pending.fence !== permit.fence
        || pending.dispatchedAt !== admission.dispatchedAt || pending.status !== 'PENDING'
        || pending.expectedPostStateSha256 !== permit.expectedPostStateSha256 || pending.webRecovery) reject();
      if (admission.recoveryRunId && (!row.runtimeSuccessor || pending.stage !== 'web:upload'
        || row.runtimeSuccessor.webIntentId !== pending.intentId)) reject();
      const dispatchedAt = now();
      if (dispatchedAt < admission.checkedAt || dispatchedAt < pending.enteredAt) reject();
      verifyFreshB2ReleaseEvidence(evidence, { ...window, minimumValidityMs, requestedAt: dispatchedAt });
      // Once this claim might have persisted, only provider reconciliation may advance the intent.
      const webRecovery = admission.recoveryRunId ? { runId: admission.recoveryRunId,
        fence: state.revision + 1, dispatchedAt, evidenceSha256: evidence.evidenceSha256 } : null;
      const stamped = webRecovery ? { ...pending, webRecovery } : { ...pending, dispatchedAt, evidenceSha256: evidence.evidenceSha256 };
      await writeRow(current, state, { ...row, checkpoints: [...row.checkpoints.slice(0, -1), stamped] });
      activeDispatches.set(permit, { ...admission, dispatchedAt: stamped.dispatchedAt, webRecovery, checkedAt: dispatchedAt });
      try {
        await verifyLivePermit(activeDispatches, permit, { current: () => evidence }, minimumValidityMs);
        return await effect(permit);
      } finally {
        activeDispatches.delete(permit);
      }
    },
    async releaseReservation(capability, checkpoint) {
      const { current, state, row } = await readApproval(capability, ['OPEN', 'REVOKED']);
      const pending = row.checkpoints.at(-1);
      if (pending?.status !== 'PENDING' || pending.dispatchedAt !== null
        || pending.stage !== checkpoint.stage || pending.intentId !== checkpoint.intentId
        || pending.fence !== checkpoint.fence) return false;
      await writeRow(current, state, { ...row, checkpoints: row.checkpoints.slice(0, -1) });
      return true;
    },
    executeStage(capability, input, renewal, effect, prepareReadinessReceipt) {
      return executeStage(capability, input, renewal, { effect, prepareReadinessReceipt });
    },
    executeMigrationStage(capability, input, renewal, prepareMigration) {
      return executeStage(capability, input, renewal, { prepareProvider: prepareMigration, providerStage: 'migrations' });
    },
    executeWebStage(capability, input, renewal, prepareWeb) {
      return executeStage(capability, input, renewal, { prepareProvider: prepareWeb, providerStage: 'web' });
    },
    executeFunctionStage(capability, input, renewal, prepareFunction) {
      return executeStage(capability, input, renewal, { prepareProvider: prepareFunction, providerStage: 'functions' });
    },
    async reconcile(capability, expected = null) {
      if (!verifyEffect) reject();
      const { current, state, row, scope } = await readApproval(capability, ['OPEN', 'REVOKED', 'COMPLETED']);
      const last = expected === null ? row.checkpoints.at(-1)
        : row.checkpoints.find(entry => entry.stage === expected.stage && entry.intentId === expected.intentId
          && entry.fence === expected.fence && entry.expectedPostStateSha256 === expected.expectedPostStateSha256);
      if (!last && expected !== null) reject();
      if (!last) return null;
      const entry = Object.freeze({ releaseId: row.releaseId, ...last });
      if (last.status === 'VERIFIED') {
        if (expected !== null) verifiedEffect(entry, await verifyEffect(entry, scope));
        return entry;
      }
      if (last.dispatchedAt === null) return entry;
      const observed = await verifyEffect(entry, scope);
      if (observed === null) return entry;
      const receipt = verifiedEffect(entry, observed);
      const verifiedAt = now();
      if (githubTime(verifiedAt) !== verifiedAt || verifiedAt < last.dispatchedAt) reject();
      const verified = { ...last, ...receipt, status: 'VERIFIED', verifiedAt };
      const status = row.status === 'OPEN' && last.stage === releaseStages(row).at(-1) ? 'COMPLETED' : row.status;
      await writeRow(current, state, { ...row, status, checkpoints: [...row.checkpoints.slice(0, -1), verified] });
      return Object.freeze({ releaseId: row.releaseId, ...verified });
    },
    async record(capability, evidence) {
      const decision = readTrustedB2PersistentOwnerDecision(capability);
      const { scope } = capabilityState(persistentDecisionCapabilities, capability);
      const reference = ownerDecisionReference(decision, evidence);
      const current = await readHead();
      const state = consentHeadState(current);
      const previous = state.consents.find(row => row.releaseId === decision.releaseId);
      const decisionSha256 = digest(Buffer.from(canonicalJson(decision), 'utf8'));
      const approval = decision.decision === 'approve';
      if (previous && (previous.reviewerId !== decision.reviewer.id || previous.profile !== scope.profile)) reject();
      if (approval && previous?.status === 'OPEN' && previous.approvalSha256 === decisionSha256) {
        if (canonicalJson(previous.approvalReference) !== canonicalJson(reference)) reject();
        return Object.freeze(previous);
      }
      if (!approval && previous?.status === 'COMPLETED') return Object.freeze(previous);
      if (!approval && previous?.status === 'REVOKED') {
        if (previous.revocationSha256 !== decisionSha256
          || canonicalJson(previous.revocationReference) !== canonicalJson(reference)) return Object.freeze(previous);
        return retireRevokedReadiness(current, state, previous);
      }
      if (approval && (previous || state.consents.some(row => row.status === 'OPEN'
        || row.checkpoints.at(-1)?.status === 'PENDING'
        || row.runtimeCorrection?.materialSha256 === decision.materialSha256
        || row.runtimeSuccessor?.materialSha256 === decision.materialSha256
        || row.runtimeReadbackSuccessor?.materialSha256 === decision.materialSha256
        || row.runtimeReadbackRepair?.materialSha256 === decision.materialSha256
        || row.runtimeArchiveTransportRepair?.materialSha256 === decision.materialSha256
        || row.runtimeArchiveEncodingRepair?.materialSha256 === decision.materialSha256
        || row.runtimeProviderArchiveProof?.materialSha256 === decision.materialSha256
        || row.runtimePostcheckRpcRepair?.materialSha256 === decision.materialSha256
        || row.runtimeBaselineProviderRepair?.materialSha256 === decision.materialSha256))) reject();
      const row = { releaseId: decision.releaseId, materialSha256: decision.materialSha256,
        ...(scope.profile ? { profile: scope.profile } : {}),
        status: approval ? 'OPEN' : 'REVOKED', reviewerId: decision.reviewer.id,
        approvalSha256: approval ? decisionSha256 : previous?.approvalSha256 ?? null,
        approvalReference: approval ? reference : previous?.approvalReference ?? null,
        revocationSha256: approval ? null : decisionSha256,
        revocationReference: approval ? null : reference, checkpoints: previous?.checkpoints ?? [],
        ...(previous?.runtimeCorrection ? { runtimeCorrection: previous.runtimeCorrection } : {}),
        ...(previous?.runtimeSuccessor ? { runtimeSuccessor: previous.runtimeSuccessor } : {}),
        ...(previous?.runtimeReadbackSuccessor ? { runtimeReadbackSuccessor: previous.runtimeReadbackSuccessor } : {}),
        ...(previous?.runtimeReadbackRepair ? { runtimeReadbackRepair: previous.runtimeReadbackRepair } : {}),
        ...(previous?.runtimeArchiveTransportRepair ? { runtimeArchiveTransportRepair: previous.runtimeArchiveTransportRepair } : {}),
        ...(previous?.runtimeArchiveEncodingRepair ? { runtimeArchiveEncodingRepair: previous.runtimeArchiveEncodingRepair } : {}),
        ...(previous?.runtimeProviderArchiveProof ? { runtimeProviderArchiveProof: previous.runtimeProviderArchiveProof } : {}),
        ...(previous?.runtimePostcheckRpcRepair ? { runtimePostcheckRpcRepair: previous.runtimePostcheckRpcRepair } : {}),
        ...(previous?.runtimeBaselineProviderRepair ? { runtimeBaselineProviderRepair: previous.runtimeBaselineProviderRepair } : {}) };
      const recorded = await writeRow(current, state, row);
      if (approval || !hasUnstampedReadiness(recorded)) return recorded;

      // Revocation and reservation retirement are distinct immutable revisions.
      // Reread the revoked decision before releasing any unstamped readiness.
      const revokedHead = await readHead();
      const revokedState = consentHeadState(revokedHead);
      const revoked = revokedState.consents.find(item => item.releaseId === decision.releaseId);
      if (revoked?.status !== 'REVOKED' || revoked.reviewerId !== decision.reviewer.id
        || revoked.revocationSha256 !== decisionSha256
        || canonicalJson(revoked.revocationReference) !== canonicalJson(reference)) reject();
      return retireRevokedReadiness(revokedHead, revokedState, revoked);
    },
  });
  return control;
}

export function readTrustedB2AuthorityObservation(capability) {
  const state = capabilityState(observationCapabilities, capability);
  return Object.freeze({ observation: state.observation, runId: state.runId, runAttempt: state.runAttempt,
    jobId: state.jobId, runCreatedAt: state.runCreatedAt, actor: state.actor,
    triggeringActor: state.triggeringActor, artifact: state.artifact });
}

export function readTrustedB2AuthorityApproval(capability, observationCapability) {
  const state = capabilityState(approvalCapabilities, capability);
  if (state.observationCapability !== observationCapability
    || !observationCapabilities.has(observationCapability)) reject();
  return Object.freeze({ approval: state.approval, actor: state.actor,
    triggeringActor: state.triggeringActor, runId: state.runId, runAttempt: state.runAttempt,
    jobId: state.jobId, releaseId: state.releaseId, preissuanceSha256: state.preissuanceSha256 });
}

function git(root, args, maximum = 64 * 1024 * 1024) {
  try {
    return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=NUL', '-C', root, ...args], {
      encoding: null,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: maximum,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
    });
  } catch { reject(); }
}

function gitText(root, args) {
  const bytes = git(root, args);
  let value;
  try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { reject(); }
  if (!Buffer.from(value, 'utf8').equals(bytes)) reject();
  return value;
}

function gitBlob(root, sha, path) {
  if (!SHA40.test(sha) || typeof path !== 'string' || !/^[A-Za-z0-9_./-]+$/u.test(path)
    || path.startsWith('/') || path.includes('..') || path.includes('\\')) reject();
  const bytes = git(root, ['show', `${sha}:${path}`]);
  if (bytes.includes(13)) reject();
  return bytes;
}

function reviewedFunctionFiles(root, sha) {
  const listing = git(root, ['ls-tree', '-r', '-z', '--name-only', sha, '--', 'supabase/functions']);
  const paths = listing.toString('utf8').split('\0').filter(Boolean);
  if (paths.length < 1 || new Set(paths).size !== paths.length
    || paths.some(path => !path.startsWith('supabase/functions/'))) reject();
  const files = {};
  for (const path of paths.sort()) {
    if (!/\.(?:ts|tsx|js|jsx|mjs|json)$/u.test(path) || /\/(?:deno\.jsonc?)$/u.test(path)) continue;
    const bytes = gitBlob(root, sha, path);
    let source;
    try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { reject(); }
    if (!Buffer.from(source, 'utf8').equals(bytes)) reject();
    files[path] = source;
  }
  return files;
}

function exactReviewedChange(root, sha, value) {
  exact(value, ['path', 'status', 'blob', 'sha256', 'byte_length']);
  if (!['A', 'M'].includes(value.status) || !SHA40.test(value.blob) || !HEX64.test(value.sha256)
    || !Number.isSafeInteger(value.byte_length) || value.byte_length < 1) reject();
  const bytes = gitBlob(root, sha, value.path);
  const blob = gitText(root, ['rev-parse', `${sha}:${value.path}`]).trim();
  if (blob !== value.blob || digest(bytes) !== value.sha256 || bytes.length !== value.byte_length) reject();
  return { ...value };
}

function advisorOrigin(contract, catalogVersion = 1) {
  const migration = contract.productive_changes.find(item =>
    item.path === 'supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql');
  if (!migration) reject();
  return {
    repository: REPOSITORY,
    transitionId: contract.id,
    reviewedSourceSha: contract.reviewed_source_sha,
    reviewedSourceTreeSha: contract.reviewed_source_tree_sha,
    integrationBaseSha: contract.integration_base_sha,
    migration: { path: migration.path, blob: migration.blob, sha256: migration.sha256,
      byteLength: migration.byte_length },
    changedObjectIdentities: [...(catalogVersion === 2
      ? B2_ADVISOR_CHANGED_OBJECT_IDENTITIES_V2 : B2_ADVISOR_CHANGED_OBJECT_IDENTITIES)],
    contractSha256: contract.advisor_authorization_contract_sha256,
    verifierSha256: contract.advisor_authorization_verifier_sha256,
    testsSha256: contract.advisor_authorization_tests_sha256,
  };
}

/** Classify the exact public descriptor without granting authority. Initial
 * issuance starts from a candidate; renewal starts from an already approved
 * descriptor and preserves its reviewed-source identity. */
export function classifyB2AuthorityIssuanceDescriptor(input) {
  exact(input, ['descriptorBytes', 'descriptorSha256', 'currentSha', 'currentTreeSha', 'integrationBaseSha']);
  if (!Buffer.isBuffer(input.descriptorBytes) || !HEX64.test(input.descriptorSha256)
    || !SHA40.test(input.currentSha) || !SHA40.test(input.currentTreeSha)
    || !SHA40.test(input.integrationBaseSha)) reject();
  const descriptor = parseB2ReleaseDescriptor(input.descriptorBytes, input.descriptorSha256);
  if (descriptor.contract.state === 'candidate') {
    return Object.freeze({ schemaVersion: 1, mode: 'initial', descriptor,
      reviewedSourceSha: input.currentSha, reviewedSourceTreeSha: input.currentTreeSha });
  }
  if (descriptor.contract.state !== 'approved'
    || descriptor.contract.integration_base_sha !== input.integrationBaseSha) reject();
  return Object.freeze({ schemaVersion: 1, mode: 'renewal', descriptor,
    reviewedSourceSha: descriptor.contract.reviewed_source_sha,
    reviewedSourceTreeSha: descriptor.contract.reviewed_source_tree_sha });
}

/** An approved descriptor may be renewed only while the current branch differs
 * from its reviewed source by that descriptor itself. This prevents metadata
 * renewal from silently approving new source or release logic. */
export function verifyB2ApprovedDescriptorRenewalBoundary(input) {
  exact(input, ['repositoryRoot', 'currentSha', 'reviewedSourceSha', 'reviewedSourceTreeSha']);
  if (typeof input.repositoryRoot !== 'string' || !SHA40.test(input.currentSha)
    || !SHA40.test(input.reviewedSourceSha) || !SHA40.test(input.reviewedSourceTreeSha)) reject();
  let root;
  try { root = realpathSync(input.repositoryRoot); } catch { reject(); }
  if (gitText(root, ['rev-parse', 'HEAD']).trim() !== input.currentSha
    || gitText(root, ['rev-parse', `${input.reviewedSourceSha}^{tree}`]).trim() !== input.reviewedSourceTreeSha
    || gitText(root, ['merge-base', input.reviewedSourceSha, input.currentSha]).trim() !== input.reviewedSourceSha) {
    reject();
  }
  const changed = gitText(root, ['diff', '--name-only', '-z', input.reviewedSourceSha, input.currentSha, '--'])
    .split('\0').filter(Boolean);
  if (changed.length !== 1 || changed[0] !== DESCRIPTOR_PATH) reject();
  return Object.freeze({ schemaVersion: 1, result: 'B2_AUTHORITY_RENEWAL_BOUNDARY_VERIFIED' });
}

/** Resolve the reviewed contract and provider resource identities from Git. */
const scheduledPublicationsCron = Object.freeze({ name: 'process-scheduled-publications-b2', schedule: '* * * * *',
  command: 'select public.wake_scheduled_publications_b2_v1()' });

function buildB2AuthorityMaterial(input, functionCount, allowHistorical = false) {
  exact(input, ['repositoryRoot', 'approvedSha', 'approvedTreeSha', 'integrationBaseSha']);
  if (!SHA40.test(input.approvedSha) || !SHA40.test(input.approvedTreeSha)
    || input.integrationBaseSha !== B2_AUTHORITY_INTEGRATION_BASE_SHA
    || !Number.isSafeInteger(functionCount) || functionCount < 1 || functionCount >= Number.MAX_SAFE_INTEGER) reject();
  let root;
  try { root = realpathSync(input.repositoryRoot); } catch { reject(); }
  const head = gitText(root, ['rev-parse', 'HEAD']).trim();
  const historical = head !== input.approvedSha;
  if ((historical && (!allowHistorical || gitText(root, ['merge-base', input.approvedSha, head]).trim() !== input.approvedSha))
    || gitText(root, ['rev-parse', `${input.approvedSha}^{tree}`]).trim() !== input.approvedTreeSha
    || gitText(root, ['merge-base', input.integrationBaseSha, input.approvedSha]).trim() !== input.integrationBaseSha) reject();

  const descriptorBytes = gitBlob(root, input.approvedSha, DESCRIPTOR_PATH);
  const classified = classifyB2AuthorityIssuanceDescriptor({ descriptorBytes,
    descriptorSha256: digest(descriptorBytes), currentSha: input.approvedSha,
    currentTreeSha: input.approvedTreeSha, integrationBaseSha: input.integrationBaseSha });
  if (historical && classified.mode !== 'initial') reject();
  const candidate = classified.descriptor;
  const originalContract = structuredClone(candidate.contract);
  const contract = structuredClone(candidate.contract);
  const reviewedSourceSha = classified.reviewedSourceSha;
  if (classified.mode === 'renewal') {
    verifyB2ApprovedDescriptorRenewalBoundary({ repositoryRoot: root, currentSha: input.approvedSha,
      reviewedSourceSha, reviewedSourceTreeSha: classified.reviewedSourceTreeSha });
  }
  contract.productive_changes = contract.productive_changes.map(value =>
    exactReviewedChange(root, reviewedSourceSha, value));
  if (classified.mode === 'initial') {
    contract.state = 'approved';
    contract.release_ready = true;
    contract.reviewed_source_sha = input.approvedSha;
    contract.reviewed_source_tree_sha = input.approvedTreeSha;
    contract.integration_base_sha = input.integrationBaseSha;
  }
  contract.advisor_authorization_contract_sha256 = B2_ADVISOR_AUTHORIZATION_CONTRACT_SHA256;
  contract.advisor_authorization_verifier_sha256 = digest(gitBlob(root, reviewedSourceSha,
    'scripts/nelyon-b2-authority-preparation.mjs'));
  contract.advisor_authorization_tests_sha256 = digest(gitBlob(root, reviewedSourceSha,
    'tests/nelyonB2AuthorityPreparation.test.mjs'));
  contract.function_inventory = { before: functionCount, after: functionCount + 1 };
  const configAfter = parseFunctionConfig(gitBlob(root, reviewedSourceSha, 'supabase/config.toml').toString('utf8'));
  const configBefore = parseFunctionConfig(gitBlob(root, contract.baseline_sha, 'supabase/config.toml').toString('utf8'));
  const graph = buildFunctionGraph(reviewedFunctionFiles(root, reviewedSourceSha));
  const affected = contract.functions.map(item => item.name);
  if (canonicalJson(affected) !== canonicalJson(B2_AUTHORITY_EDGE_FUNCTION_SCOPE.map(item => item.name))) reject();
  const functionContracts = buildFunctionContracts({ affectedFunctions: affected, graph, configBefore, configAfter,
    changes: contract.productive_changes });
  for (const row of contract.functions) {
    const reviewed = functionContracts.find(item => item.name === row.name);
    const scope = B2_AUTHORITY_EDGE_FUNCTION_SCOPE.find(item => item.name === row.name);
    if (!reviewed || !scope || row.verify_jwt !== scope.verifyJwt || configAfter[row.name]?.verify_jwt !== scope.verifyJwt) reject();
    row.source_sha256 = reviewed.source_sha256;
    row.config_sha256 = digest(Buffer.from(canonicalJson(configAfter[row.name]), 'utf8'));
  }
  const publicContractSha256 = digest(Buffer.from(canonicalJson(contract), 'utf8'));
  if (classified.mode === 'renewal'
    && (canonicalJson(contract) !== canonicalJson(originalContract)
      || publicContractSha256 !== candidate.public_contract_sha256)) reject();
  const functionInventory = contract.functions.map(row => ({ identity: row.name, verifyJwt: row.verify_jwt,
    sourceSha256: row.source_sha256, configSha256: row.config_sha256 }));
  const closure = reviewedRuntimeClosure(root, input.approvedSha);
  const policySha256 = digest(gitBlob(root, input.approvedSha, '.github/nelyon-production-release-policy.json'));
  const resourceManifest = {
    schemaVersion: 1,
    migration: contract.productive_changes.find(item => item.path.startsWith('supabase/migrations/')),
    functions: contract.functions,
    cron: scheduledPublicationsCron,
  };
  const manifestSha256 = digest(Buffer.from(canonicalJson(resourceManifest), 'utf8'));
  return Object.freeze({ descriptor: { ...candidate, contract, public_contract_sha256: publicContractSha256 },
    descriptorInputSha256: digest(descriptorBytes), descriptorInputState: candidate.contract.state,
    contract, publicContractSha256, functionInventory, functionContracts, resourceManifest,
    manifestSha256, policySha256, runtimeClosureSha256: closure.closure_sha256 });
}

/** Build the legacy issuance identity from independently authenticated evidence. */
function buildB2AuthorityPublicPreparation(input, observation) {
  if (observation.approvedSha !== input.approvedSha || observation.approvedTreeSha !== input.approvedTreeSha) reject();
  const material = buildB2AuthorityMaterial(input, observation.functionInventory.count);
  const preissuance = computeB2AuthorityPreissuance({ repository: REPOSITORY, workflowPath: WORKFLOW,
    approvedSha: input.approvedSha, approvedTreeSha: input.approvedTreeSha,
    publicContractSha256: material.publicContractSha256, manifestSha256: material.manifestSha256,
    policySha256: material.policySha256, baselineSha: material.contract.baseline_sha,
    runtimeClosureSha256: material.runtimeClosureSha256,
    observationSha256: observation.observationSha256 });
  const releaseId = `b2-authority-${preissuance.preissuanceSha256}`;
  return Object.freeze({ ...material, preissuance, releaseId });
}

function reviewedRuntimeClosure(root, approvedSha) {
  const files = privateRuntimeClosureMemberPaths().map(path => ({ path, bytes: gitBlob(root, approvedSha, path) }));
  return buildPrivateRuntimeClosureFromExactBytes({ files });
}

function buildCreatorStudioMaterial(input, policy) {
  const { approvedSha, approvedTreeSha, integrationBaseSha, profile, webArtifactSha256 } = input;
  if (profile !== CREATOR_STUDIO_PROFILE || typeof webArtifactSha256 !== 'string' || !HEX64.test(webArtifactSha256)
    || typeof integrationBaseSha !== 'string' || !SHA40.test(integrationBaseSha)) reject();
  const root = realpathSync(input.repositoryRoot);
  if (gitText(root, ['rev-parse', approvedSha + '^{tree}']).trim() !== approvedTreeSha
    || gitText(root, ['merge-base', integrationBaseSha, approvedSha]).trim() !== integrationBaseSha
    || gitText(root, ['merge-base', policy.baseline.sha, integrationBaseSha]).trim() !== policy.baseline.sha) reject();
  const resources = compileCreatorStudioResources({ repositoryRoot: root, approvedSha, policy });
  const functions = resources.functionContracts.map(({ name, source_sha256, verify_jwt }) => ({
    name, source_sha256, verify_jwt,
    config_sha256: digest(Buffer.from(canonicalJson(resources.config.functions[name]))),
  }));
  const resourceManifest = {
    schemaVersion: 2, profile, migrations: resources.migrations, functions, cron: scheduledPublicationsCron,
    web: { worker: resources.web.worker, route: resources.web.route, sourceSha256: resources.web.sourceSha256,
      artifactSha256: webArtifactSha256 },
  };
  const contract = {
    reviewed_source_sha: approvedSha, reviewed_source_tree_sha: approvedTreeSha, baseline_sha: policy.baseline.sha,
    integration_base_sha: integrationBaseSha, productive_changes: resources.productiveChanges,
    function_inventory: { before: policy.supabase.expected_remote_function_count,
      after: policy.supabase.expected_remote_function_count + 1 }, resources: resourceManifest,
  };
  return { contract, resourceManifest, functionContracts: resources.functionContracts,
    publicContractSha256: digest(Buffer.from(canonicalJson(contract))),
    manifestSha256: digest(Buffer.from(canonicalJson(resourceManifest))),
    policySha256: digest(gitBlob(root, approvedSha, BASELINE_POLICY_PATH)),
    runtimeClosureSha256: reviewedRuntimeClosure(root, approvedSha).closure_sha256 };
}

/** Re-derive the protected material from the reviewed tree at all three
 * boundaries (review, registration and execution). A Creator candidate must
 * include the byte identity from its own build, never fall back to B2.
 */
export function prepareProtectedB2ReleaseMaterial({ repositoryRoot, approvedSha, webArtifactSha256 }) {
  if (!SHA40.test(approvedSha ?? '')) reject();
  const root = realpathSync(repositoryRoot);
  const approvedTreeSha = gitText(root, ['rev-parse', approvedSha + '^{tree}']).trim();
  const policy = parseJson(gitBlob(root, approvedSha, BASELINE_POLICY_PATH));
  validatePolicy(policy);
  const candidate = gitText(root, ['ls-tree', '--name-only', approvedSha, '--',
    'supabase/migrations/' + CREATOR_STUDIO_MIGRATION_NAMES.at(-1) + '.sql']).trim();
  if (candidate) {
    if (typeof webArtifactSha256 !== 'string' || !HEX64.test(webArtifactSha256)) reject();
    return prepareB2ReleaseMaterialScope({ repositoryRoot: root, approvedSha, approvedTreeSha,
      integrationBaseSha: policy.baseline.sha, profile: CREATOR_STUDIO_PROFILE, webArtifactSha256 });
  }
  if (webArtifactSha256 !== undefined && webArtifactSha256 !== '') reject();
  return prepareB2ReleaseMaterialScope({ repositoryRoot: root, approvedSha, approvedTreeSha,
    integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA });
}

/** Prepare the public owner-review document without contacting providers. */
export function prepareB2ReleaseMaterialScope(input) {
  const creator = Object.hasOwn(plain(input), 'profile');
  exact(input, ['repositoryRoot', 'approvedSha', 'approvedTreeSha', 'integrationBaseSha',
    ...(creator ? ['profile', 'webArtifactSha256'] : [])]);
  if (typeof input.repositoryRoot !== 'string' || typeof input.approvedSha !== 'string'
    || !SHA40.test(input.approvedSha)) reject();
  const policy = parseJson(gitBlob(input.repositoryRoot, input.approvedSha, '.github/nelyon-production-release-policy.json'));
  validatePolicy(policy);
  if (policy.owner !== OWNER || policy.repository !== REPOSITORY || policy.supabase.project_ref !== B2_PROJECT) reject();
  const material = creator ? buildCreatorStudioMaterial(input, policy)
    : buildB2AuthorityMaterial(input, policy.supabase.expected_remote_function_count, true);
  const { contract, publicContractSha256, manifestSha256, policySha256, runtimeClosureSha256 } = material;
  const identity = computeB2ReleaseMaterialScope({ repository: REPOSITORY, workflowPath: WORKFLOW,
    environment: 'production', projectRef: B2_PROJECT, reviewedSourceSha: contract.reviewed_source_sha,
    reviewedSourceTreeSha: contract.reviewed_source_tree_sha, integrationBaseSha: input.integrationBaseSha,
    baselineSha: contract.baseline_sha, publicContractSha256, manifestSha256, policySha256, runtimeClosureSha256,
    ...(creator ? { profile: input.profile } : {}) });
  const manifest = material.resourceManifest;
  if (creator) {
    manifest.migrations.forEach(Object.freeze);
    Object.freeze(manifest.migrations);
    Object.freeze(manifest.web);
  } else Object.freeze(manifest.migration);
  manifest.functions.forEach(Object.freeze);
  Object.freeze(manifest.functions);
  Object.freeze(manifest.cron);
  const prepared = Object.freeze({ ...identity, manifest: Object.freeze(manifest) });
  reviewedB2FunctionManifests.set(prepared, {
    baseline: { sha: contract.baseline_sha }, delta: { files: contract.productive_changes },
    resources: { functions: manifest.functions.map(row => row.name), function_contracts: material.functionContracts },
  });
  return prepared;
}

/** The public approval stays concise; the executor uses the Git-built contract. */
export function readReviewedB2FunctionManifest(material) {
  return structuredClone(capabilityState(reviewedB2FunctionManifests, material));
}

function reviewedSecurityEvidence(prepared, observedAdvisor, proofs, catalogVersion = 1) {
  const origin = advisorOrigin(prepared.contract, catalogVersion);
  const successorCatalog = normalizeB2SuccessorCatalogFromDisposableEvidence({
    ...proofs, functionInventory: prepared.functionInventory, expectedMigrationSha256: origin.migration.sha256 });
  if (successorCatalog.schemaVersion !== catalogVersion
    || successorCatalog.records.length !== (catalogVersion === 2 ? B2_AUTHORITY_CATALOG_RECORD_COUNT_V2 : 113)) reject();
  const securityAdvisor = computeB2AdvisorAuthorizations({
    baselineItems: observedAdvisor.baselineItems, findings: observedAdvisor.findings, successorCatalog, origin,
  });
  if (!verifyB2AdvisorAuthorizationClaims({ securityAdvisor, successorCatalog, origin })) reject();
  return { successorCatalog, securityAdvisor };
}

/** Prepare the review-bound catalog using the same independent Docker proofs
 * as V1. Renewable backup and parity evidence are enforced at journal admission. */
export function createB2PersistentAuthorityPreparation({ input, material, approval }) {
  const approved = capabilityState(persistentDecisionCapabilities, approval);
  if (approved.decision.decision !== 'approve' || approved.decision.releaseId !== material.releaseId
    || approved.decision.materialSha256 !== material.sha256
    || canonicalJson(approved.scope) !== canonicalJson(material.scope)
    || input.approvedSha !== approved.scope.reviewedSourceSha
    || input.approvedTreeSha !== approved.scope.reviewedSourceTreeSha) reject();
  if (approved.scope.profile === CREATOR_STUDIO_PROFILE) {
    // A caller cannot pass an inventory or a digest in place of the Git-derived capability.
    capabilityState(reviewedB2FunctionManifests, material);
    const { repositoryRoot, approvedSha, approvedTreeSha, integrationBaseSha } = input;
    const reviewed = prepareB2ReleaseMaterialScope({ repositoryRoot, approvedSha, approvedTreeSha, integrationBaseSha,
      profile: CREATOR_STUDIO_PROFILE, webArtifactSha256: material.manifest.web.artifactSha256 });
    if (canonicalJson(reviewed) !== canonicalJson(material)) reject();
    const catalog = prepareCreatorStudioCatalog({ repositoryRoot, approvedSha, migrations: reviewed.manifest.migrations });
    let successorCatalog;
    return async observation => {
      const observed = verifyB2AuthorityObservation(observation, approved.scope.profile);
      if (observed.approvedSha !== approvedSha || observed.approvedTreeSha !== approvedTreeSha) reject();
      if (!successorCatalog) {
        const { runCreatorStudioDisposableCatalogProof } = await import('./prove-web-control-centers-signed-reel-candidate-disposable.mjs');
        const proof = await runCreatorStudioDisposableCatalogProof({ catalog });
        successorCatalog = prepareCreatorStudioCatalogEvidence({ catalog, states: proof.states });
      }
      return { approvedSha, publicContractSha256: reviewed.scope.publicContractSha256, successorCatalog,
        functionPrestate: observed.functionInventory, securityAdvisor: observed.securityAdvisor };
    };
  }
  if (approved.scope.profile !== undefined) reject();
  let prepared;
  let proofs;
  return observation => {
    const observed = verifyB2AuthorityObservation(observation);
    if (observed.approvedSha !== input.approvedSha || observed.approvedTreeSha !== input.approvedTreeSha) reject();
    prepared ??= buildB2AuthorityMaterial(input, observed.functionInventory.count);
    if (prepared.contract.function_inventory.before !== observed.functionInventory.count
      || prepared.publicContractSha256 !== approved.scope.publicContractSha256
      || prepared.manifestSha256 !== approved.scope.manifestSha256
      || prepared.policySha256 !== approved.scope.policySha256
      || prepared.runtimeClosureSha256 !== approved.scope.runtimeClosureSha256) reject();
    proofs ??= runB2ReviewedAuthorityEvidenceProofs({ catalogVersion: 2 });
    return {
      approvedSha: prepared.contract.reviewed_source_sha,
      publicContractSha256: prepared.publicContractSha256,
      functionPrestate: observed.functionInventory,
      ...reviewedSecurityEvidence(prepared, observed.securityAdvisor, proofs, 2),
    };
  };
}

/** Build the complete approved public contract and private inputs from exact
 * Git blobs plus branded provider/proof capabilities. Nothing is written. */
export function prepareB2AuthorityIssuance(input) {
  exact(input, ['repositoryRoot', 'approvedSha', 'approvedTreeSha', 'integrationBaseSha', 'observation']);
  const observationState = capabilityState(observationCapabilities, input.observation);
  const publicState = buildB2AuthorityPublicPreparation({ repositoryRoot: input.repositoryRoot,
    approvedSha: input.approvedSha, approvedTreeSha: input.approvedTreeSha,
    integrationBaseSha: input.integrationBaseSha }, observationState.observation);
  if (advisorOrigin(publicState.contract).migration.sha256 !== B2_V1_MIGRATION_SHA256) reject();
  const security = reviewedSecurityEvidence(publicState, observationState.observation.securityAdvisor,
    runB2ReviewedAuthorityEvidenceProofs());
  const capability = Object.freeze({ schemaVersion: 1, result: 'B2_AUTHORITY_PREPARED' });
  preparationCapabilities.set(capability, Object.freeze({ observationCapability: input.observation,
    ...publicState, ...security }));
  return capability;
}

export function readB2AuthorityPreparationSummary(capability) {
  const state = capabilityState(preparationCapabilities, capability);
  return Object.freeze({ releaseId: state.releaseId, preissuanceSha256: state.preissuance.preissuanceSha256,
    publicContractSha256: state.publicContractSha256, manifestSha256: state.manifestSha256,
    policySha256: state.policySha256, runtimeClosureSha256: state.runtimeClosureSha256,
    functionInventory: Object.freeze({ before: state.contract.function_inventory.before,
      after: state.contract.function_inventory.after }), successorCatalogCount: state.successorCatalog.records.length });
}

/** Compute the public pre-issuance identity during the protected observation
 * job. The verified observation is never promoted to an issuance capability;
 * authority_issue must independently authenticate its completed artifact and
 * recompute the same identity before accepting owner approval. */
export function prepareB2AuthorityPreissuanceFromVerifiedObservation(input) {
  exact(input, ['repositoryRoot', 'approvedSha', 'approvedTreeSha', 'integrationBaseSha', 'observation']);
  const observation = verifyB2AuthorityObservation(input.observation);
  if (observation.approvedSha !== input.approvedSha
    || observation.approvedTreeSha !== input.approvedTreeSha) reject();
  const prepared = buildB2AuthorityPublicPreparation({ repositoryRoot: input.repositoryRoot,
    approvedSha: input.approvedSha, approvedTreeSha: input.approvedTreeSha,
    integrationBaseSha: input.integrationBaseSha }, observation);
  const expiresAt = new Date(Math.min(Date.parse(observation.backup.expiresAt),
    Date.parse(observation.vaultEdgeParity.expiresAt))).toISOString();
  return Object.freeze({ schemaVersion: 1, kind: 'nelyon-b2-authority-preissuance-summary-v1',
    source: Object.freeze({ sha: input.approvedSha, tree: input.approvedTreeSha }),
    integrationBaseSha: input.integrationBaseSha,
    observation: Object.freeze({ sha256: observation.observationSha256,
      completedObservedAt: observation.completedObservedAt, expiresAt }),
    descriptor: Object.freeze({ path: DESCRIPTOR_PATH, state: prepared.descriptorInputState,
      sha256: prepared.descriptorInputSha256 }),
    releaseId: prepared.releaseId, preissuance: prepared.preissuance,
    functionInventory: Object.freeze({ before: prepared.contract.function_inventory.before,
      after: prepared.contract.function_inventory.after }) });
}

/** Return the exact public descriptor generated by an authentic issuance in
 * this process. A plain or reconstructed receipt cannot mint these bytes. */
export function readB2ApprovedDescriptorMaterialization(receipt) {
  const state = capabilityState(issuanceCapabilities, receipt);
  return Object.freeze({ schemaVersion: 1, kind: 'nelyon-b2-approved-descriptor-materialization-v1',
    path: state.path, sha256: state.sha256, byteLength: state.byteLength,
    descriptorJson: state.descriptorJson });
}

/** Assemble, validate and publish the exact strict private envelope. The only
 * returned value is a sanitized receipt; private bytes remain in this frame. */
export async function issueB2PrivateAuthority(input) {
  exact(input, ['preparation', 'observation', 'approval', 'publisher', 'issuedAt']);
  const prepared = capabilityState(preparationCapabilities, input.preparation);
  const observed = capabilityState(observationCapabilities, input.observation);
  const approved = capabilityState(approvalCapabilities, input.approval);
  if (prepared.observationCapability !== input.observation
    || approved.observationCapability !== input.observation
    || approved.preissuanceSha256 !== prepared.preissuance.preissuanceSha256
    || approved.releaseId !== prepared.releaseId
    || !input.publisher || typeof input.publisher.publishBySha256 !== 'function'
    || typeof input.issuedAt !== 'string' || new Date(input.issuedAt).toISOString() !== input.issuedAt
    || Date.parse(input.issuedAt) < Date.parse(approved.approval.approvedAt)
    || Date.parse(input.issuedAt) >= Date.parse(approved.approval.expiresAt)) reject();
  const authority = {
    schemaVersion: 1,
    authorityId: 'web-control-centers-b2-release-authority-v1',
    publicContractSha256: prepared.publicContractSha256,
    phase: 'web-control-centers-b2',
    issuedFor: { baselineSha: prepared.contract.baseline_sha, reviewedSourceSha: prepared.contract.reviewed_source_sha,
      integrationBaseSha: prepared.contract.integration_base_sha },
    successorCatalog: prepared.successorCatalog,
    securityAdvisor: prepared.securityAdvisor,
    backup: {
      schemaVersion: observed.observation.backup.schemaVersion,
      provider: observed.observation.backup.provider,
      kind: observed.observation.backup.kind,
      projectRefSha256: observed.observation.backup.projectRefSha256,
      evidenceSha256: observed.observation.backup.evidenceSha256,
      status: observed.observation.backup.status,
      insertedAt: observed.observation.backup.insertedAt,
      completedObservedAt: observed.observation.backup.completedObservedAt,
      expiresAt: observed.observation.backup.expiresAt,
    },
    vaultEdgeParity: {
      schemaVersion: observed.observation.vaultEdgeParity.schemaVersion,
      projectRef: observed.observation.vaultEdgeParity.projectRef,
      functionName: observed.observation.vaultEdgeParity.functionName,
      mechanism: observed.observation.vaultEdgeParity.mechanism,
      result: observed.observation.vaultEdgeParity.result,
      observationId: observed.observation.vaultEdgeParity.observationId,
      vault: { secretName: observed.observation.vaultEdgeParity.vault.secretName },
      edge: { secretName: observed.observation.vaultEdgeParity.edge.secretName },
      observedAt: observed.observation.vaultEdgeParity.observedAt,
      expiresAt: observed.observation.vaultEdgeParity.expiresAt,
    },
    approval: approved.approval,
  };
  const authorityBytes = Buffer.from(JSON.stringify(authority), 'utf8');
  const authoritySha256 = digest(authorityBytes);
  parseB2PrivateAuthority(authorityBytes.toString('utf8'), authoritySha256, input.issuedAt);
  const approvedDescriptor = structuredClone(prepared.descriptor);
  approvedDescriptor.private_authority = { ...approvedDescriptor.private_authority, sha256: authoritySha256 };
  const descriptorJson = `${JSON.stringify(approvedDescriptor, null, 2)}\n`;
  const descriptorBytes = Buffer.from(descriptorJson, 'utf8');
  const descriptorSha256 = digest(descriptorBytes);
  const parsedDescriptor = parseB2ReleaseDescriptor(descriptorBytes, descriptorSha256);
  if (descriptorBytes.length > 128 * 1024 || parsedDescriptor.contract.state !== 'approved'
    || parsedDescriptor.contract.release_ready !== true
    || parsedDescriptor.contract.reviewed_source_sha !== prepared.contract.reviewed_source_sha
    || parsedDescriptor.contract.reviewed_source_tree_sha !== prepared.contract.reviewed_source_tree_sha
    || parsedDescriptor.public_contract_sha256 !== prepared.publicContractSha256
    || parsedDescriptor.private_authority.sha256 !== authoritySha256) reject();
  let publication;
  try { publication = await input.publisher.publishBySha256(authoritySha256, authorityBytes); }
  catch (error) { reject('R2_WRITE_READBACK', readR2PrivateAuthorityPublisherDiagnostic(error)); }
  exact(publication, ['schemaVersion', 'result', 'sha256', 'byteLength', 'key', 'etag', 'readback']);
  if (publication.schemaVersion !== 1 || publication.sha256 !== authoritySha256
    || publication.byteLength !== authorityBytes.length
    || !['CREATED', 'ALREADY_EXISTS', 'UNCERTAIN_WRITE_VERIFIED'].includes(publication.result)
    || publication.readback !== 'HEAD_GET_EXACT') reject();
  const key = publication.key;
  const etag = publication.etag;
  if (key !== `internal/release-authority/v1/sha256/${authoritySha256}.json`
    || typeof etag !== 'string' || !/^"[0-9a-f]{32}"$/u.test(etag)) reject();
  const receipt = Object.freeze({
    schemaVersion: 2,
    kind: 'nelyon-b2-private-authority-issuance-receipt-v2',
    repository: REPOSITORY,
    workflowPath: WORKFLOW,
    source: Object.freeze({ sha: prepared.contract.reviewed_source_sha,
      tree: prepared.contract.reviewed_source_tree_sha }),
    integratedSource: Object.freeze({ sha: observed.observation.approvedSha,
      tree: observed.observation.approvedTreeSha }),
    observation: Object.freeze({ runId: observed.runId, runAttempt: observed.runAttempt, jobId: observed.jobId,
      artifactId: observed.artifact.id, artifactDigest: observed.artifact.digest,
      artifactBytes: observed.artifact.bytes, observationSha256: observed.observation.observationSha256,
      actor: observed.actor, triggeringActor: observed.triggeringActor }),
    approval: Object.freeze({ runId: approved.runId, runAttempt: approved.runAttempt, jobId: approved.jobId,
      actor: approved.actor, triggeringActor: approved.triggeringActor,
      authorizationSha256: approved.approval.authorizationSha256 }),
    preissuanceSha256: prepared.preissuance.preissuanceSha256,
    publicContractSha256: prepared.publicContractSha256,
    authoritySha256,
    descriptor: Object.freeze({ schemaVersion: 1, path: DESCRIPTOR_PATH,
      serialization: 'json-pretty-2-lf-v1', sha256: descriptorSha256, byteLength: descriptorBytes.length }),
    r2: Object.freeze({ key, etag, readback: publication.readback, disposition: publication.result }),
    issuedAt: input.issuedAt,
    expiresAt: approved.approval.expiresAt,
  });
  issuanceCapabilities.set(receipt, Object.freeze({ descriptorJson, path: DESCRIPTOR_PATH,
    sha256: descriptorSha256, byteLength: descriptorBytes.length }));
  return receipt;
}
