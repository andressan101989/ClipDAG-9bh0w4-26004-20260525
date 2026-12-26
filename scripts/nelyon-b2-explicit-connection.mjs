import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { isIPv4 } from 'node:net';
import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { types } from 'node:util';
import { B2_AUTHORITY_EDGE_FUNCTION_SCOPE } from './nelyon-b2-authority-preparation.mjs';
import { verifyHermeticMigrationWorkspace, verifyHermeticMigrationManifest, verifyHermeticGitSource } from './nelyon-b2-hermetic-workspace.mjs';
import { CREATOR_STUDIO_PROFILE, CREATOR_STUDIO_FUNCTION_SCOPE, canonicalJson, canonicalB2MigrationConnectionDiagnostic, sha256Hex, verifyMigrationDryRun, executeB2ProtectedMutation, verifyB2ProtectedReleaseMutation } from './nelyon-production-release.mjs';
import {
  beginB2FunctionDeploymentAttempt,
  B2_AI_HANDOFF_V42_ADOPTION_SHA256,
  b2FunctionManifestSha256,
  createB2FunctionDeploymentNotStarted,
  markB2FunctionDeploymentIntent,
  matchesB2AiHandoffV42Entrypoint,
  reconcileB2FunctionDeploymentTransition,
  resumeB2FunctionDeploymentAttempt,
  verifyB2AiHandoffV42Adoption,
  verifyB2FunctionDeploymentAttempt,
  verifyB2FunctionDeploymentProof,
} from './nelyon-b2-function-deployment-proof.mjs';

// Integration candidate only. Intentionally has no default network/process adapters
// and no command-line entry point. Must NOT be wired into a workflow until the
// protected caller implements and independently verifies every context gate.
const PROJECT = 'aewwdlvbwpczqyvkwvvj';
const DIRECT_HOST = `db.${PROJECT}.supabase.co`;
const POOLER_CONFIG_URL = `https://api.supabase.com/v1/projects/${PROJECT}/config/database/pooler`;
const LOGIN_ROLE_URL = `https://api.supabase.com/v1/projects/${PROJECT}/cli/login-role`;
const NETWORK_BANS_URL = `https://api.supabase.com/v1/projects/${PROJECT}/network-bans`;
const NETWORK_BANS_RETRIEVE_URL = `${NETWORK_BANS_URL}/retrieve`;
const SESSION_POOLER_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pooler\.supabase\.com$/;
const READINESS_SQL = "select session_user = 'cli_login_postgres' and current_user = 'postgres' and current_database() = 'postgres' as ok";
const READINESS_ATTEMPTS = 9;
const MAX_NETWORK_RECONCILIATIONS = 1;
const READINESS_TIMEOUT_MS = 15000;
const MIN_READINESS_TIMEOUT_MS = 10000;
const NETWORK_REQUEST_TIMEOUT_MS = 15000;
const NETWORK_RECONCILIATION_TIMEOUT_MS = NETWORK_REQUEST_TIMEOUT_MS * 3;
const PUSH_TIMEOUT_MS = 120000;
const ROLE_EXPIRY_SAFETY_MS = 5000;
// The hosted login role currently has a 150-second minimum TTL. Two ten-second
// probes, one three-second delay, a 120-second push and the five-second expiry
// safety consume 148 seconds. Treat the remaining two seconds as one dynamic
// transition budget: role minting, context checks and process handoffs all draw
// from the same allowance instead of each assuming a fixed latency slice.
const ROLE_TRANSITION_BUDGET_MS = 2000;
const fail = () => { throw new Error('B2_EXPLICIT_CONNECTION_FAILED'); };
const connectionDiagnostics = new WeakMap();
const networkReconciliationPermits = new WeakMap();
const successfulNetworkReconciliations = new WeakMap();
const CONNECTION_DIAGNOSTIC_BOUNDARIES = new Set([
  'POOLER_CONFIG', 'LOGIN_ROLE', 'READINESS', 'DRY_RUN', 'APPLY', 'HERMETIC_POSTCHECK',
]);
const CONNECTION_DIAGNOSTIC_KINDS = new Set([
  'TRANSPORT', 'SPAWN', 'TIMEOUT', 'EXIT_NONZERO', 'OUTPUT_INVALID',
  'WORKSPACE_DRIFT', 'CONTEXT_INVALID', 'EXPIRY_BUDGET', 'HTTP_REJECTED',
]);
const NETWORK_RECONCILIATION_OUTCOMES = new Set([
  'NOT_ATTEMPTED', 'SUCCESS', 'NO_MATCH', 'READBACK_MISMATCH',
  'HTTP_REJECTED', 'TRANSPORT', 'OUTPUT_INVALID', 'SKIPPED_BUDGET',
]);
const READINESS_FAILURE_CLASSES = new Set([
  'CONNECTION_REFUSED', 'NETWORK_RESTRICTION', 'AUTHENTICATION_REJECTED',
  'TENANT_OR_USER_NOT_FOUND', 'DNS_FAILURE', 'TLS_FAILURE', 'NETWORK_TIMEOUT', 'UNCLASSIFIED',
]);
const MAX_DIAGNOSTIC_ELAPSED_MS = 300000;
const MAX_DIAGNOSTIC_BYTES = 1048577;
const MAX_PROCESS_EXIT_CODE = 0xffffffff;

export function readB2ExplicitConnectionDiagnostic(error) {
  return connectionDiagnostics.get(error);
}

function boundedBytes(value) {
  if (typeof value !== 'string') return 0;
  return Math.min(Buffer.byteLength(value, 'utf8'), MAX_DIAGNOSTIC_BYTES);
}

function boundedElapsed(startedAt, completedAt) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt) || completedAt < startedAt) return 0;
  return Math.min(Math.max(Math.ceil(completedAt - startedAt), 0), MAX_DIAGNOSTIC_ELAPSED_MS);
}

function snapshotNetworkBanInventory(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail();
  let descriptors;
  try { descriptors = Object.getOwnPropertyDescriptors(value); } catch { fail(); }
  if (Object.keys(descriptors).join(',') !== 'bannedIpv4Addresses'
    || !Object.hasOwn(descriptors.bannedIpv4Addresses, 'value')
    || !Array.isArray(descriptors.bannedIpv4Addresses.value)
    || descriptors.bannedIpv4Addresses.value.length > 64) fail();
  const addresses = [];
  const seen = new Set();
  for (const address of descriptors.bannedIpv4Addresses.value) {
    if (typeof address !== 'string' || !isIPv4(address) || seen.has(address)) fail();
    seen.add(address);
    addresses.push(address);
  }
  addresses.sort();
  return Object.freeze(addresses);
}

function normalizeProviderNetworkBanInventory(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail();
  let descriptors;
  try { descriptors = Object.getOwnPropertyDescriptors(value); } catch { fail(); }
  if (Object.keys(descriptors).join(',') !== 'banned_ipv4_addresses'
    || !Object.hasOwn(descriptors.banned_ipv4_addresses, 'value')) fail();
  const result = { bannedIpv4Addresses: descriptors.banned_ipv4_addresses.value };
  return Object.freeze({ bannedIpv4Addresses: snapshotNetworkBanInventory(result) });
}

function assertUniqueJsonKeys(source) {
  const stack = [];
  for (const match of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],]/gu)) {
    const token = match[0];
    if (token === '{') stack.push({ keys: new Set(), keyNext: true });
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ',') {
      if (stack.at(-1)) stack.at(-1).keyNext = true;
    } else if (stack.at(-1)?.keyNext) {
      const object = stack.at(-1);
      const key = JSON.parse(token);
      if (object.keys.has(key)) fail();
      object.keys.add(key);
      object.keyNext = false;
    }
  }
  if (stack.length !== 0) fail();
}

function isRequesterNetworkBanDelete(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Object.keys(descriptors).join(',') !== 'ipv4_addresses,requester_ip'
      || !Object.hasOwn(descriptors.ipv4_addresses, 'value')
      || !Object.hasOwn(descriptors.requester_ip, 'value')
      || descriptors.requester_ip.value !== true
      || !Array.isArray(descriptors.ipv4_addresses.value)
      || descriptors.ipv4_addresses.value.length !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

function createNetworkReconciliationPermit(consumed = false) {
  if (typeof consumed !== 'boolean') fail();
  const permit = Object.freeze(Object.create(null));
  networkReconciliationPermits.set(permit, consumed);
  return permit;
}

function consumeNetworkReconciliationPermit(permit) {
  if (!networkReconciliationPermits.has(permit)) fail();
  if (networkReconciliationPermits.get(permit) === true) return false;
  networkReconciliationPermits.set(permit, true);
  return true;
}

function classifyReadinessStderr(stderr) {
  if (typeof stderr !== 'string' || Buffer.byteLength(stderr, 'utf8') > 65536) {
    return 'UNCLASSIFIED';
  }
  const text = stderr.toLowerCase();
  const matches = new Set();
  if (text.includes('network ban') || text.includes('network-banned')
    || text.includes('network restriction')) matches.add('NETWORK_RESTRICTION');
  if (text.includes('connection refused')) matches.add('CONNECTION_REFUSED');
  if (text.includes('password authentication failed')
    || text.includes('authentication failed')) matches.add('AUTHENTICATION_REJECTED');
  if (text.includes('tenant or user not found') || text.includes('user not found')
    || (text.includes('role ') && text.includes(' does not exist'))) {
    matches.add('TENANT_OR_USER_NOT_FOUND');
  }
  if (text.includes('no such host') || text.includes('getaddrinfo')
    || text.includes('name or service not known')
    || text.includes('temporary failure in name resolution')) matches.add('DNS_FAILURE');
  if (text.includes('x509') || text.includes('certificate') || text.includes('tls')
    || text.includes('ssl')) matches.add('TLS_FAILURE');
  if (text.includes('i/o timeout') || text.includes('context deadline exceeded')
    || text.includes('connection timed out') || text.includes('timeout')) matches.add('NETWORK_TIMEOUT');
  return matches.size === 1 ? [...matches][0] : 'UNCLASSIFIED';
}

function mayReconcileNetworkBan(failureClass) {
  return failureClass === 'CONNECTION_REFUSED' || failureClass === 'NETWORK_RESTRICTION';
}

function snapshotNetworkReconciliation(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail();
  let descriptors;
  try { descriptors = Object.getOwnPropertyDescriptors(value); } catch { fail(); }
  const keys = Object.keys(descriptors);
  const expected = ['attempted','succeeded','failed','skippedBudget','lastOutcome','lastHttpStatus','lastElapsedMs'];
  if (keys.length !== expected.length || expected.some(key => !Object.hasOwn(descriptors, key)
    || !Object.hasOwn(descriptors[key], 'value'))) fail();
  const result = Object.fromEntries(expected.map(key => [key, descriptors[key].value]));
  if (![result.attempted,result.succeeded,result.failed,result.skippedBudget].every(item =>
    Number.isSafeInteger(item) && item >= 0 && item <= MAX_NETWORK_RECONCILIATIONS)
    || result.attempted !== result.succeeded + result.failed
    || result.attempted + result.skippedBudget > MAX_NETWORK_RECONCILIATIONS
    || !NETWORK_RECONCILIATION_OUTCOMES.has(result.lastOutcome)
    || !(result.lastHttpStatus === null || (Number.isSafeInteger(result.lastHttpStatus)
      && result.lastHttpStatus >= 100 && result.lastHttpStatus <= 599))
    || !Number.isSafeInteger(result.lastElapsedMs) || result.lastElapsedMs < 0
    || result.lastElapsedMs > MAX_DIAGNOSTIC_ELAPSED_MS
    || (result.lastOutcome === 'NOT_ATTEMPTED'
      && (result.attempted !== 0 || result.skippedBudget !== 0 || result.lastHttpStatus !== null
        || result.lastElapsedMs !== 0))
    || (result.lastOutcome === 'SUCCESS'
      && (result.succeeded === 0 || result.lastHttpStatus !== 200))
    || (result.lastOutcome === 'HTTP_REJECTED'
      && (result.failed === 0 || result.lastHttpStatus === null || result.lastHttpStatus === 200))
    || (['TRANSPORT','OUTPUT_INVALID'].includes(result.lastOutcome)
      && (result.failed === 0 || result.lastHttpStatus !== null))
    || (result.lastOutcome === 'NO_MATCH'
      && (result.failed === 0 || result.lastHttpStatus !== null))
    || (result.lastOutcome === 'READBACK_MISMATCH'
      && (result.failed === 0 || result.lastHttpStatus !== 200))
    || (result.lastOutcome === 'SKIPPED_BUDGET'
      && (result.skippedBudget === 0 || result.attempted !== 0
        || result.lastHttpStatus !== null || result.lastElapsedMs !== 0))) fail();
  return Object.freeze(result);
}

function networkReconciliationEvidence({ phase, state, attempt, reconciliation }) {
  if (!['dry-run','apply'].includes(phase) || !['DELETE_INTENT','COMPLETE'].includes(state)
    || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > READINESS_ATTEMPTS) fail();
  return Object.freeze({
    schema_version:1,
    phase,
    state,
    readiness_attempt:attempt,
    ...(state === 'COMPLETE'
      ? {reconciliation:snapshotNetworkReconciliation(reconciliation)}
      : {}),
  });
}

async function persistNetworkReconciliationEvidence(record, evidence, attempt) {
  try { await record(evidence); }
  catch {
    throw connectionDiagnosticError({boundary:'READINESS',kind:'CONTEXT_INVALID',attempt});
  }
}

function connectionDiagnosticError({ boundary, kind, attempt = 0, elapsedMs = 0,
  exitCode = null, stdoutBytes = 0, stderrBytes = 0, httpStatus = null,
  readinessFailureClass, reconciliation, terminalBudgetExhausted }) {
  if (!CONNECTION_DIAGNOSTIC_BOUNDARIES.has(boundary) || !CONNECTION_DIAGNOSTIC_KINDS.has(kind)
    || !Number.isSafeInteger(attempt) || attempt < 0 || attempt > READINESS_ATTEMPTS
    || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || elapsedMs > MAX_DIAGNOSTIC_ELAPSED_MS
    || !(exitCode === null || (Number.isSafeInteger(exitCode) && exitCode >= 0 && exitCode <= MAX_PROCESS_EXIT_CODE))
    || !(httpStatus === null || (Number.isSafeInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599))
    || (kind === 'HTTP_REJECTED' ? httpStatus === null || httpStatus === 200 : httpStatus !== null)
    || ![stdoutBytes, stderrBytes].every(value => Number.isSafeInteger(value)
      && value >= 0 && value <= MAX_DIAGNOSTIC_BYTES)) fail();
  if (readinessFailureClass !== undefined
    && (boundary !== 'READINESS' || kind !== 'EXIT_NONZERO'
      || !READINESS_FAILURE_CLASSES.has(readinessFailureClass))) fail();
  const reconciliationSnapshot = reconciliation === undefined
    ? undefined : snapshotNetworkReconciliation(reconciliation);
  if ((reconciliationSnapshot && boundary !== 'READINESS')
    || (kind === 'HTTP_REJECTED' && boundary !== 'READINESS')
    || (terminalBudgetExhausted !== undefined
      && (typeof terminalBudgetExhausted !== 'boolean' || !reconciliationSnapshot
        || boundary !== 'READINESS'))) fail();
  const error = new Error('B2_EXPLICIT_CONNECTION_FAILED');
  Object.defineProperty(error, 'stack', { value: 'Error: B2_EXPLICIT_CONNECTION_FAILED' });
  connectionDiagnostics.set(error, Object.freeze({
    phase: 'B2_EXPLICIT_CONNECTION', boundary, kind, attempt, elapsedMs,
    exitCode, stdoutBytes, stderrBytes,
    ...(httpStatus === null ? {} : { httpStatus }),
    ...(readinessFailureClass === undefined ? {} : { readinessFailureClass }),
    ...(reconciliationSnapshot ? { reconciliation: reconciliationSnapshot } : {}),
    ...(terminalBudgetExhausted === undefined ? {} : { terminalBudgetExhausted }),
  }));
  return Object.freeze(error);
}

function snapshotExecutionResult(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return null;
  try {
    const prototype = Object.getPrototypeOf(result);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(result);
    const exitCode = descriptors.exitCode;
    const stdout = descriptors.stdout;
    const stderr = descriptors.stderr;
    if (!exitCode || !Object.hasOwn(exitCode, 'value')
      || (stdout && !Object.hasOwn(stdout, 'value'))
      || (stderr && !Object.hasOwn(stderr, 'value'))) return null;
    if (!Number.isSafeInteger(exitCode.value) || exitCode.value < 0
      || exitCode.value > MAX_PROCESS_EXIT_CODE) return null;
    return Object.freeze({
      exitCode: exitCode.value,
      stdout: stdout?.value,
      stderr: stderr?.value,
    });
  } catch {
    return null;
  }
}

function classifyChildProcessError(error) {
  if (error === null || typeof error !== 'object') return Object.freeze({kind:'SPAWN',exitCode:null});
  try {
    const descriptors = Object.getOwnPropertyDescriptors(error);
    const killed = descriptors.killed && Object.hasOwn(descriptors.killed, 'value')
      ? descriptors.killed.value : undefined;
    const code = descriptors.code && Object.hasOwn(descriptors.code, 'value')
      ? descriptors.code.value : undefined;
    if (killed === true) return Object.freeze({kind:'TIMEOUT',exitCode:null});
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return Object.freeze({kind:'OUTPUT_INVALID',exitCode:null});
    }
    if (Number.isSafeInteger(code) && code >= 0 && code <= MAX_PROCESS_EXIT_CODE) {
      return Object.freeze({kind:'EXIT_NONZERO',exitCode:code});
    }
  } catch {}
  return Object.freeze({kind:'SPAWN',exitCode:null});
}

function executionFailure({ boundary, attempt, elapsedMs, result, inherited,
  sensitiveValues = [], reconciliation, terminalBudgetExhausted }) {
  if (inherited) {
    return connectionDiagnosticError({ ...inherited,
      boundary: inherited.kind === 'WORKSPACE_DRIFT' ? 'HERMETIC_POSTCHECK' : boundary,
      attempt, elapsedMs, reconciliation, terminalBudgetExhausted });
  }
  const secretReflected = boundary === 'READINESS' && typeof result?.stderr === 'string'
    && sensitiveValues.some(value => typeof value === 'string' && value.length > 0
      && result.stderr.includes(value));
  const kind = secretReflected ? 'OUTPUT_INVALID' : result ? 'EXIT_NONZERO' : 'SPAWN';
  return connectionDiagnosticError({
    boundary,
    kind,
    attempt,
    elapsedMs,
    exitCode: Number.isSafeInteger(result?.exitCode) && result.exitCode >= 0 ? result.exitCode : null,
    stdoutBytes: boundedBytes(result?.stdout),
    stderrBytes: boundedBytes(result?.stderr),
    ...(kind === 'EXIT_NONZERO' && boundary === 'READINESS'
      ? { readinessFailureClass: classifyReadinessStderr(result?.stderr) } : {}),
    reconciliation, terminalBudgetExhausted,
  });
}

function isNetworkBanRemovalSuccess(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    return (prototype === Object.prototype || prototype === null)
      && Object.keys(descriptors).join(',') === 'networkBanRemoved'
      && Object.hasOwn(descriptors.networkBanRemoved, 'value')
      && descriptors.networkBanRemoved.value === true;
  } catch {
    return false;
  }
}

function decorateTerminalReadinessFailure(error, reconciliation, terminalBudgetExhausted) {
  const diagnostic = readB2ExplicitConnectionDiagnostic(error);
  if (!diagnostic) fail();
  if (diagnostic.boundary !== 'READINESS') return error;
  if (reconciliation.attempted === 0 && reconciliation.skippedBudget === 0) return error;
  return connectionDiagnosticError({ ...diagnostic, reconciliation, terminalBudgetExhausted });
}

function primarySessionPooler(configs) {
  if (!Array.isArray(configs) || configs.length === 0 || configs.length > 64) fail();
  const primary = configs.filter(config => config !== null && typeof config === 'object'
    && !Array.isArray(config) && config.database_type === 'PRIMARY');
  if (primary.length !== 1) fail();
  const config = primary[0];
  if (typeof config.connection_string !== 'string'
    || (Object.hasOwn(config, 'connectionString') && config.connection_string !== config.connectionString)
    || Buffer.byteLength(config.connection_string, 'utf8') > 4096
    || /[\r\n\0]/u.test(config.connection_string)) fail();
  let url;
  try { url = new URL(config.connection_string); } catch { fail(); }
  let user;
  let password;
  try {
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch { fail(); }
  const poolerHost = url.hostname;
  if (url.protocol !== 'postgresql:' || user !== `postgres.${PROJECT}`
    || password !== '[YOUR-PASSWORD]' || !SESSION_POOLER_HOST.test(poolerHost)
    || poolerHost !== poolerHost.toLowerCase() || !['5432', '6543'].includes(url.port)
    || url.pathname !== '/postgres' || url.search !== '' || url.hash !== ''
    || config.db_host !== poolerHost || config.db_port !== Number(url.port)
    || config.db_name !== 'postgres' || config.db_user !== `postgres.${PROJECT}`
    || !['session', 'transaction'].includes(config.pool_mode)) fail();
  return Object.freeze({ host: poolerHost });
}

export async function runB2ExplicitConnection({ phase, projectRef, host, token, cwd, manifest, verifyContext, request, execute,
  wait = sleep, clock = Date.now, monotonicClock = performance.now.bind(performance),
  networkReconciliationPermit, recordNetworkReconciliation = async () => {}, verifyMutation, dispatchApply }) {
  try {
    const guarded = verifyMutation !== undefined;
    if (guarded && typeof verifyMutation !== 'function') fail();
    if (dispatchApply !== undefined && (!guarded || phase !== 'apply' || typeof dispatchApply !== 'function')) fail();
    if (networkReconciliationPermit !== undefined && !networkReconciliationPermits.has(networkReconciliationPermit)) fail();
    // A migration dispatch authorizes role minting and the reviewed push.
    // It does not authorize changing the provider's network bans.
    const effectiveNetworkReconciliationPermit = guarded ? createNetworkReconciliationPermit(true)
      : networkReconciliationPermit ?? createNetworkReconciliationPermit(phase === 'apply');
    async function verifyMutationBoundary(boundary, minimumValidityMs) {
      try { await verifyMutation({ boundary, minimumValidityMs }); }
      catch { throw connectionDiagnosticError({ boundary, kind:'CONTEXT_INVALID', attempt:0 }); }
    }
    if (projectRef !== PROJECT || host !== DIRECT_HOST
      || !['dry-run','apply'].includes(phase) || typeof cwd !== 'string' || !cwd
      || typeof token !== 'string' || !token || /[\r\n\0]/.test(token)
      || ![verifyContext,request,execute,wait,clock,monotonicClock,recordNetworkReconciliation]
        .every(fn=>typeof fn === 'function')
      || !networkReconciliationPermits.has(effectiveNetworkReconciliationPermit)) fail();
    let lastClock = -1;
    const readClock = () => {
      const observed = clock();
      if (!Number.isSafeInteger(observed) || observed < 0 || observed < lastClock) fail();
      lastClock = observed;
      return observed;
    };
    // Caller must enforce existing authority, receipts, freshness, manifest bytes,
    // backup/snapshots, exact binary and equivalence of effective remotes config.
    // This callback contract is NOT itself a replacement for any of those gates.
    let context;
    try { context = await verifyContext({ phase, projectRef, cwd, manifest }); }
    catch {
      throw connectionDiagnosticError({ boundary:'POOLER_CONFIG', kind:'CONTEXT_INVALID', attempt:0 });
    }
    if (context?.cliVersion !== '2.120.0' || context?.effectiveConfigVerified !== true) {
      throw connectionDiagnosticError({ boundary:'POOLER_CONFIG', kind:'CONTEXT_INVALID', attempt:0 });
    }
    const poolerStartedAt = monotonicClock();
    let poolerResponse;
    try {
      poolerResponse = await request({
        url:POOLER_CONFIG_URL,
        method:'GET', redirect:'error', timeoutMs:15000,
        headers:{Authorization:`Bearer ${token}`},
      });
    } catch (error) {
      const inherited = readB2ExplicitConnectionDiagnostic(error);
      if (inherited?.kind === 'OUTPUT_INVALID') {
        throw connectionDiagnosticError({ ...inherited, boundary:'POOLER_CONFIG', attempt:0,
          elapsedMs:boundedElapsed(poolerStartedAt,monotonicClock()) });
      }
      throw connectionDiagnosticError({ boundary:'POOLER_CONFIG', kind:'TRANSPORT', attempt:0,
        elapsedMs:boundedElapsed(poolerStartedAt,monotonicClock()) });
    }
    const poolerElapsedMs = boundedElapsed(poolerStartedAt,monotonicClock());
    let pooler;
    try { pooler = primarySessionPooler(poolerResponse); }
    catch {
      throw connectionDiagnosticError({ boundary:'POOLER_CONFIG', kind:'OUTPUT_INVALID', attempt:0,
        elapsedMs:poolerElapsedMs });
    }
    if (guarded) await verifyMutationBoundary('LOGIN_ROLE',
      NETWORK_REQUEST_TIMEOUT_MS + MIN_READINESS_TIMEOUT_MS + PUSH_TIMEOUT_MS + ROLE_EXPIRY_SAFETY_MS);
    const roleRequestedAt = readClock();
    const roleStartedAt = monotonicClock();
    let role;
    try {
      role = await request({
        url:LOGIN_ROLE_URL,
        method:'POST', redirect:'error', timeoutMs:15000,
        headers:{Authorization:`Bearer ${token}`}, body:{read_only:false},
      });
    } catch (error) {
      const inherited = readB2ExplicitConnectionDiagnostic(error);
      if (inherited?.kind === 'OUTPUT_INVALID') {
        throw connectionDiagnosticError({ ...inherited, boundary:'LOGIN_ROLE', attempt:0,
          elapsedMs:boundedElapsed(roleStartedAt,monotonicClock()) });
      }
      throw connectionDiagnosticError({ boundary:'LOGIN_ROLE', kind:'TRANSPORT', attempt:0,
        elapsedMs:boundedElapsed(roleStartedAt,monotonicClock()) });
    }
    const roleElapsedMs = boundedElapsed(roleStartedAt,monotonicClock());
    if (role?.role !== 'cli_login_postgres'
      || typeof role.password !== 'string' || !role.password || role.password.includes('\0')
      || !Number.isSafeInteger(role.ttl_seconds) || role.ttl_seconds <= 0
      || !Number.isSafeInteger(role.ttl_seconds * 1000)
      || !Number.isSafeInteger(roleRequestedAt + (role.ttl_seconds * 1000))) {
      throw connectionDiagnosticError({ boundary:'LOGIN_ROLE', kind:'OUTPUT_INVALID', attempt:0,
        elapsedMs:roleElapsedMs });
    }
    const roleExpiresAt = roleRequestedAt + (role.ttl_seconds * 1000);
    const dsn = `postgresql://${role.role}.${PROJECT}@${pooler.host}:5432/postgres?sslmode=verify-full`;
    const readinessArgs=['db','query','--db-url',dsn,'--agent=no','--output=json',READINESS_SQL];
    let ready = false;
    let lastReadinessFailure;
    const reconciliation = {
      attempted:0, succeeded:0, failed:0, skippedBudget:0,
      lastOutcome:'NOT_ATTEMPTED', lastHttpStatus:null, lastElapsedMs:0,
    };
    let reconciliationDisabled = false;
    for (let attempt = 1; attempt <= READINESS_ATTEMPTS; attempt += 1) {
      const delay = Math.min(Math.ceil(3000 * (1.5 ** (attempt - 1))), 60000);
      let refreshed;
      try { refreshed = await verifyContext({ phase, projectRef, cwd, manifest }); }
      catch {
        throw decorateTerminalReadinessFailure(connectionDiagnosticError({
          boundary:'READINESS', kind:'CONTEXT_INVALID', attempt }), reconciliation, false);
      }
      if (refreshed?.cliVersion !== '2.120.0' || refreshed?.effectiveConfigVerified !== true) {
        throw decorateTerminalReadinessFailure(connectionDiagnosticError({
          boundary:'READINESS', kind:'CONTEXT_INVALID', attempt }), reconciliation, false);
      }
      const readinessObservedAt = readClock();
      const rawReadinessBudgetMs = roleExpiresAt - readinessObservedAt
        - PUSH_TIMEOUT_MS - ROLE_EXPIRY_SAFETY_MS;
      const retryCoreCandidateMs = attempt < READINESS_ATTEMPTS
        ? delay + MIN_READINESS_TIMEOUT_MS : 0;
      const retryCoreMs = retryCoreCandidateMs > 0
        && rawReadinessBudgetMs >= MIN_READINESS_TIMEOUT_MS + retryCoreCandidateMs
        ? retryCoreCandidateMs : 0;
      const transitionSurplusMs = rawReadinessBudgetMs
        - MIN_READINESS_TIMEOUT_MS - retryCoreMs;
      const transitionReserveMs = Math.min(ROLE_TRANSITION_BUDGET_MS,
        Math.max(transitionSurplusMs, 0));
      const readinessTimeoutMs = Math.min(READINESS_TIMEOUT_MS,
        rawReadinessBudgetMs - retryCoreMs - transitionReserveMs);
      if (!Number.isSafeInteger(readinessTimeoutMs) || readinessTimeoutMs < MIN_READINESS_TIMEOUT_MS) {
        if (lastReadinessFailure) {
          throw decorateTerminalReadinessFailure(lastReadinessFailure, reconciliation, true);
        }
        throw decorateTerminalReadinessFailure(connectionDiagnosticError({
          boundary:'READINESS', kind:'EXPIRY_BUDGET', attempt }), reconciliation, true);
      }
      let probe;
      let inherited;
      let executionThrew = false;
      const attemptStartedAt = monotonicClock();
      try {
        probe = await execute({args:readinessArgs,cwd,env:{PGPASSWORD:role.password},shell:false,
          timeoutMs:readinessTimeoutMs,notBeforeMs:readinessObservedAt,
          deadlineMs:roleExpiresAt-PUSH_TIMEOUT_MS-ROLE_EXPIRY_SAFETY_MS
            -retryCoreMs,maxBuffer:65536});
      } catch (error) { executionThrew = true; inherited = readB2ExplicitConnectionDiagnostic(error); }
      const attemptElapsedMs = boundedElapsed(attemptStartedAt, monotonicClock());
      if (inherited?.kind === 'EXPIRY_BUDGET') {
        if (lastReadinessFailure) {
          throw decorateTerminalReadinessFailure(lastReadinessFailure, reconciliation, true);
        }
        throw executionFailure({ boundary:'READINESS', attempt,
          elapsedMs:attemptElapsedMs, result:undefined, inherited });
      }
      if (inherited?.kind === 'WORKSPACE_DRIFT' || inherited?.kind === 'OUTPUT_INVALID'
        || inherited?.kind === 'CONTEXT_INVALID') {
        throw decorateTerminalReadinessFailure(executionFailure({ boundary:'READINESS', attempt,
          elapsedMs:attemptElapsedMs, result:undefined, inherited }), reconciliation, false);
      }
      if (!executionThrew) {
        probe = snapshotExecutionResult(probe);
        if (!probe) {
          throw decorateTerminalReadinessFailure(connectionDiagnosticError({ boundary:'READINESS',
            kind:'OUTPUT_INVALID', attempt, elapsedMs:attemptElapsedMs }), reconciliation, false);
        }
      }
      if (probe?.exitCode === 0) {
        if (typeof probe.stdout !== 'string' || Buffer.byteLength(probe.stdout, 'utf8') > 65536
          || probe.stdout.includes(role.password) || probe.stdout.includes(token)) {
          throw decorateTerminalReadinessFailure(connectionDiagnosticError({
            boundary:'READINESS', kind:'OUTPUT_INVALID', attempt,
            elapsedMs:attemptElapsedMs, exitCode:0, stdoutBytes:boundedBytes(probe.stdout),
            stderrBytes:boundedBytes(probe.stderr) }), reconciliation, false);
        }
        let rows;
        try { rows = JSON.parse(probe.stdout); }
        catch {
          throw decorateTerminalReadinessFailure(connectionDiagnosticError({
            boundary:'READINESS', kind:'OUTPUT_INVALID', attempt,
            elapsedMs:attemptElapsedMs, exitCode:0, stdoutBytes:boundedBytes(probe.stdout),
            stderrBytes:boundedBytes(probe.stderr) }), reconciliation, false);
        }
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0] === null
          || typeof rows[0] !== 'object' || Array.isArray(rows[0])
          || Object.keys(rows[0]).join(',') !== 'ok' || rows[0].ok !== true) {
          throw decorateTerminalReadinessFailure(connectionDiagnosticError({
            boundary:'READINESS', kind:'OUTPUT_INVALID', attempt,
            elapsedMs:attemptElapsedMs, exitCode:0, stdoutBytes:boundedBytes(probe.stdout),
            stderrBytes:boundedBytes(probe.stderr) }), reconciliation, false);
        }
        ready = true;
        break;
      }
      if (attempt === READINESS_ATTEMPTS) {
        throw decorateTerminalReadinessFailure(executionFailure({ boundary: 'READINESS', attempt,
          elapsedMs: attemptElapsedMs, result: probe, inherited,
          sensitiveValues:[role.password,token] }), reconciliation, false);
      }
      lastReadinessFailure = executionFailure({ boundary:'READINESS', attempt,
        elapsedMs:attemptElapsedMs, result:probe, inherited,
        sensitiveValues:[role.password,token] });
      const readinessDiagnostic = readB2ExplicitConnectionDiagnostic(lastReadinessFailure);
      if (readinessDiagnostic?.kind === 'OUTPUT_INVALID') {
        throw decorateTerminalReadinessFailure(lastReadinessFailure, reconciliation, false);
      }
      if (attempt >= 3 && !reconciliationDisabled && readinessDiagnostic?.kind === 'EXIT_NONZERO'
        && mayReconcileNetworkBan(readinessDiagnostic.readinessFailureClass)) {
        // A minted role may perform at most one exact inventory/delete/readback cycle.
        // This prevents a changing or concurrent inventory from broadening one run
        // into repeated provider security mutations.
        reconciliationDisabled = true;
        let reconciliationContext;
        try { reconciliationContext = await verifyContext({ phase, projectRef, cwd, manifest }); }
        catch {
          throw decorateTerminalReadinessFailure(connectionDiagnosticError({
            boundary:'READINESS', kind:'CONTEXT_INVALID', attempt }), reconciliation, false);
        }
        if (reconciliationContext?.cliVersion !== '2.120.0'
          || reconciliationContext?.effectiveConfigVerified !== true) {
          throw decorateTerminalReadinessFailure(connectionDiagnosticError({
            boundary:'READINESS', kind:'CONTEXT_INVALID', attempt }), reconciliation, false);
        }
        const reconciliationObservedAt = readClock();
        const requiredAfterReconciliation = NETWORK_RECONCILIATION_TIMEOUT_MS + delay
          + MIN_READINESS_TIMEOUT_MS + PUSH_TIMEOUT_MS + ROLE_EXPIRY_SAFETY_MS;
        const hasReconciliationBudget =
          roleExpiresAt - reconciliationObservedAt >= requiredAfterReconciliation;
        if (hasReconciliationBudget) {
          if (consumeNetworkReconciliationPermit(effectiveNetworkReconciliationPermit)) {
            reconciliation.attempted += 1;
            const reconciliationStartedAt = monotonicClock();
            let deleteIntentRecorded = false;
            try {
              let before;
              try {
                before = snapshotNetworkBanInventory(await request({
                  url:NETWORK_BANS_RETRIEVE_URL,
                  method:'POST', redirect:'error', timeoutMs:NETWORK_REQUEST_TIMEOUT_MS,
                  headers:{Authorization:`Bearer ${token}`},
                }));
              } catch (error) {
                if (readB2ExplicitConnectionDiagnostic(error)) throw error;
                throw connectionDiagnosticError({boundary:'READINESS',kind:'OUTPUT_INVALID',attempt:0});
              }
              if (before.length !== 1) {
                reconciliation.failed += 1;
                reconciliation.lastOutcome = 'NO_MATCH';
                reconciliation.lastHttpStatus = null;
              } else {
                await persistNetworkReconciliationEvidence(recordNetworkReconciliation,
                  networkReconciliationEvidence({phase,state:'DELETE_INTENT',attempt}),attempt);
                deleteIntentRecorded = true;
                const reconciliationResult = await request({
                  url:NETWORK_BANS_URL,
                  method:'DELETE', redirect:'error', timeoutMs:NETWORK_REQUEST_TIMEOUT_MS,
                  headers:{Authorization:`Bearer ${token}`},
                  body:{ipv4_addresses:[],requester_ip:true},
                });
                if (!isNetworkBanRemovalSuccess(reconciliationResult)) {
                  reconciliation.failed += 1;
                  reconciliation.lastOutcome = 'OUTPUT_INVALID';
                  reconciliation.lastHttpStatus = null;
                } else {
                  let after;
                  try {
                    after = snapshotNetworkBanInventory(await request({
                      url:NETWORK_BANS_RETRIEVE_URL,
                      method:'POST', redirect:'error', timeoutMs:NETWORK_REQUEST_TIMEOUT_MS,
                      headers:{Authorization:`Bearer ${token}`},
                    }));
                  } catch (error) {
                    if (readB2ExplicitConnectionDiagnostic(error)) throw error;
                    throw connectionDiagnosticError({boundary:'READINESS',kind:'OUTPUT_INVALID',attempt:0});
                  }
                  if (after.length === 0) {
                    reconciliation.succeeded += 1;
                    reconciliation.lastOutcome = 'SUCCESS';
                    reconciliation.lastHttpStatus = 200;
                  } else {
                    reconciliation.failed += 1;
                    reconciliation.lastOutcome = 'READBACK_MISMATCH';
                    reconciliation.lastHttpStatus = 200;
                  }
                }
              }
            } catch (error) {
              const diagnostic = readB2ExplicitConnectionDiagnostic(error);
              if (diagnostic?.kind === 'CONTEXT_INVALID') throw error;
              reconciliation.failed += 1;
              if (diagnostic?.kind === 'HTTP_REJECTED') {
                reconciliation.lastOutcome = 'HTTP_REJECTED';
                reconciliation.lastHttpStatus = diagnostic.httpStatus;
              } else if (diagnostic?.kind === 'OUTPUT_INVALID') {
                reconciliation.lastOutcome = 'OUTPUT_INVALID';
                reconciliation.lastHttpStatus = null;
              } else {
                reconciliation.lastOutcome = 'TRANSPORT';
                reconciliation.lastHttpStatus = null;
              }
            }
            reconciliation.lastElapsedMs = boundedElapsed(reconciliationStartedAt, monotonicClock());
            if (deleteIntentRecorded) {
              await persistNetworkReconciliationEvidence(recordNetworkReconciliation,
                networkReconciliationEvidence({phase,state:'COMPLETE',attempt,reconciliation}),attempt);
            }
          }
        } else {
          reconciliation.skippedBudget += 1;
          if (reconciliation.attempted === 0) {
            reconciliation.lastOutcome = 'SKIPPED_BUDGET';
            reconciliation.lastHttpStatus = null;
            reconciliation.lastElapsedMs = 0;
          }
        }
      }
      if (roleExpiresAt - readClock() < delay + MIN_READINESS_TIMEOUT_MS
        + PUSH_TIMEOUT_MS + ROLE_EXPIRY_SAFETY_MS) {
        throw decorateTerminalReadinessFailure(lastReadinessFailure, reconciliation, true);
      }
      await wait(delay);
    }
    if (!ready) fail();
    const pushBoundary = phase === 'dry-run' ? 'DRY_RUN' : 'APPLY';
    let finalContext;
    try { finalContext = await verifyContext({ phase, projectRef, cwd, manifest }); }
    catch {
      throw connectionDiagnosticError({ boundary:pushBoundary, kind:'CONTEXT_INVALID', attempt:0 });
    }
    if (finalContext?.cliVersion !== '2.120.0' || finalContext?.effectiveConfigVerified !== true) {
      throw connectionDiagnosticError({ boundary:pushBoundary, kind:'CONTEXT_INVALID', attempt:0 });
    }
    if (guarded) await verifyMutationBoundary(pushBoundary, PUSH_TIMEOUT_MS + ROLE_EXPIRY_SAFETY_MS);
    const minimumValidityMs = PUSH_TIMEOUT_MS + ROLE_EXPIRY_SAFETY_MS;
    const verifyRoleBudget = () => {
      const at = readClock();
      if (roleExpiresAt - at < minimumValidityMs) {
        throw connectionDiagnosticError({ boundary:pushBoundary, kind:'EXPIRY_BUDGET', attempt:0 });
      }
      return at;
    };
    if (dispatchApply !== undefined) verifyRoleBudget();
    const args=['db','push','--db-url',dsn,'--skip-vault','--yes'];
    if (phase === 'dry-run') args.push('--dry-run','--output-format','json');
    // Adapter MUST replace env, never merge process.env, use shell:false,
    // reject redirects, bound captured output and suppress raw stderr/errors.
    // No PAT is given to CLI, no --project-ref, no linked fallback or retries.
    const pushStartedAt = monotonicClock();
    let result;
    let inherited;
    let executionThrew = false;
    try {
      const preparePush = () => {
        const pushObservedAt = verifyRoleBudget();
        return () => execute({args,cwd,env:{PGPASSWORD:role.password},shell:false,timeoutMs:PUSH_TIMEOUT_MS,
          notBeforeMs:pushObservedAt,deadlineMs:roleExpiresAt-ROLE_EXPIRY_SAFETY_MS, maxBuffer:1024*1024});
      };
      if (dispatchApply === undefined) {
        const launch = preparePush();
        result = await launch();
      } else {
        result = await dispatchApply(preparePush, { minimumValidityMs });
      }
    } catch (error) { executionThrew = true; inherited = readB2ExplicitConnectionDiagnostic(error); }
    const pushElapsedMs = boundedElapsed(pushStartedAt,monotonicClock());
    if (!executionThrew) {
      result = snapshotExecutionResult(result);
      if (!result) {
        throw connectionDiagnosticError({ boundary:pushBoundary, kind:'OUTPUT_INVALID', attempt:0,
          elapsedMs:pushElapsedMs });
      }
    }
    if (inherited || result?.exitCode !== 0) {
      throw executionFailure({ boundary:pushBoundary, attempt:0, elapsedMs:pushElapsedMs, result, inherited });
    }
    if (phase === 'apply') {
      const completed = {complete:true};
      successfulNetworkReconciliations.set(completed, snapshotNetworkReconciliation(reconciliation));
      return completed;
    }
    if (typeof result.stdout !== 'string' || !result.stdout.trimStart().startsWith('{') || result.stdout.includes(role.password)
      || result.stdout.includes(token)) {
      throw connectionDiagnosticError({ boundary:'DRY_RUN', kind:'OUTPUT_INVALID', attempt:0,
        elapsedMs:pushElapsedMs, exitCode:0, stdoutBytes:boundedBytes(result.stdout),
        stderrBytes:boundedBytes(result.stderr) });
    }
    try {
      const verified = verifyMigrationDryRun({text:result.stdout,manifest});
      successfulNetworkReconciliations.set(verified, snapshotNetworkReconciliation(reconciliation));
      return verified;
    }
    catch {
      throw connectionDiagnosticError({ boundary:'DRY_RUN', kind:'OUTPUT_INVALID', attempt:0,
        elapsedMs:pushElapsedMs, exitCode:0, stdoutBytes:boundedBytes(result.stdout),
        stderrBytes:boundedBytes(result.stderr) });
    }
  } catch (error) {
    // Never propagate a transport/spawn exception containing token, DSN or password.
    if (readB2ExplicitConnectionDiagnostic(error)) throw error;
    fail();
  }
}



export async function runB2HermeticConnection({workspace,verifyContext,execute,...options}) {
  if (![verifyContext,execute,options.request].every(fn=>typeof fn === 'function')) fail();
  return runB2ExplicitConnection({...options,cwd:workspace?.cwd,
    verifyContext:async context=>{
      verifyHermeticMigrationWorkspace(workspace);
      const verified=await verifyContext(context);
      verifyHermeticMigrationWorkspace(workspace);
      return verified;
    },
    execute:async specification=>{
      verifyHermeticMigrationWorkspace(workspace);
      return execute({...specification,executable:workspace.binaryPath});
    },
  });
}



// Concrete adapters: exported for reviewed callers, never run on module import.
export function createB2HttpAdapter({fetchImpl=globalThis.fetch}={}) {
  if(typeof fetchImpl!=='function')fail();
  return async specification=>{
    let reader;let poolerRequest;let roleRequest;let networkBanListRequest;
    let networkBanDeleteRequest;let response;
    try{
      const s=specification;
      poolerRequest=s?.url===POOLER_CONFIG_URL&&s.method==='GET'
        &&s.body===undefined;
      roleRequest=s?.url===LOGIN_ROLE_URL&&s.method==='POST'
        &&JSON.stringify(s.body)==='{"read_only":false}';
      networkBanListRequest=s?.url===NETWORK_BANS_RETRIEVE_URL&&s.method==='POST'
        &&s.body===undefined;
      networkBanDeleteRequest=s?.url===NETWORK_BANS_URL&&s.method==='DELETE'
        &&isRequesterNetworkBanDelete(s.body);
      if((!poolerRequest&&!roleRequest&&!networkBanListRequest&&!networkBanDeleteRequest)
        ||s.redirect!=='error'||s.timeoutMs!==NETWORK_REQUEST_TIMEOUT_MS
        ||Object.keys(s.headers??{}).join(',')!=='Authorization'
        ||typeof s.headers.Authorization!=='string'||!/^Bearer [^\r\n\0]+$/.test(s.headers.Authorization))fail();
    }catch{fail();}
    try{
      const s=specification;
      response=await fetchImpl(s.url,{method:s.method,redirect:'error',signal:AbortSignal.timeout(15000),
        headers:(roleRequest||networkBanDeleteRequest)
          ?{Authorization:s.headers.Authorization,'Content-Type':'application/json'}
          :{Authorization:s.headers.Authorization},
        ...(roleRequest?{body:'{"read_only":false}'}:{}),
        ...(networkBanDeleteRequest?{body:'{"ipv4_addresses":[],"requester_ip":true}'}:{}),
      });
    }catch{
      if(networkBanListRequest||networkBanDeleteRequest)throw connectionDiagnosticError({
        boundary:'READINESS',kind:'TRANSPORT',attempt:0});
      fail();
    }
    const invalid=()=>{throw connectionDiagnosticError({boundary:poolerRequest?'POOLER_CONFIG':roleRequest?'LOGIN_ROLE':'READINESS',
      kind:'OUTPUT_INVALID',attempt:0});};
    let responseStatus;let redirected;
    try{responseStatus=response.status;redirected=response.redirected;}catch{invalid();}
    if(!Number.isSafeInteger(responseStatus)||responseStatus<100||responseStatus>599||redirected===true)invalid();
    if(networkBanListRequest&&responseStatus!==201){
      try{await response.body?.cancel();}catch{}
      throw connectionDiagnosticError({boundary:'READINESS',kind:'HTTP_REJECTED',attempt:0,
        httpStatus:responseStatus});
    }
    if(networkBanDeleteRequest){
      if(responseStatus!==200){
        try{await response.body?.cancel();}catch{}
        throw connectionDiagnosticError({boundary:'READINESS',kind:'HTTP_REJECTED',attempt:0,
          httpStatus:responseStatus});
      }
      try{await response.body?.cancel();}catch{invalid();}
      return {networkBanRemoved:true};
    }
    if(responseStatus!==(roleRequest||networkBanListRequest?201:200))invalid();
    const length=response.headers.get('content-length');
    if(length!==null && (!/^\d+$/.test(length)||Number(length)>65536))invalid();
    reader=response.body?.getReader();if(!reader)invalid();
    let total=0;const chunks=[];
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>65536)invalid();chunks.push(Buffer.from(value));}
    }catch(error){if(readB2ExplicitConnectionDiagnostic(error))throw error;fail();}
    finally{try{await reader.cancel();}catch{}reader.releaseLock();}
    let value;try{
      const source=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
      value=JSON.parse(source);
      if(networkBanListRequest)assertUniqueJsonKeys(source);
    }catch{invalid();}
    if(poolerRequest){try{primarySessionPooler(value);}catch{invalid();}return value;}
    if(networkBanListRequest){
      try{return normalizeProviderNetworkBanInventory(value);}catch{invalid();}
    }
    if(value?.role!=='cli_login_postgres'
      ||typeof value.password!=='string'||!value.password||value.password.includes('\0')
      ||!Number.isSafeInteger(value.ttl_seconds)||value.ttl_seconds<=0)invalid();
    return {role:value.role,password:value.password,ttl_seconds:value.ttl_seconds};
  };
}

export function createB2Executor({workspace,execFileImpl=execFile,clock=Date.now,
  monotonicClock=performance.now.bind(performance)}) {
  if(typeof execFileImpl!=='function'||typeof clock!=='function'||typeof monotonicClock!=='function')fail();
  verifyHermeticMigrationWorkspace(workspace);
  let lastClock=-1;
  return async specification=>{
    try{
      const s=specification;
      verifyHermeticMigrationWorkspace(workspace);
      if(s?.executable!==workspace.binaryPath||s.cwd!==workspace.cwd||s.shell!==false
        ||!Array.isArray(s.args)
        ||!Number.isSafeInteger(s.notBeforeMs)||s.notBeforeMs<0
        ||!Number.isSafeInteger(s.deadlineMs)||s.deadlineMs<s.notBeforeMs
        ||Object.keys(s.env??{}).join(',')!=='PGPASSWORD'||typeof s.env.PGPASSWORD!=='string'
        ||!s.env.PGPASSWORD||s.env.PGPASSWORD.includes('\0'))fail();
      const args=s.args;
      const dsnValid=typeof args[3]==='string'
        &&/^postgresql:\/\/cli_login_[a-z0-9_]+\.aewwdlvbwpczqyvkwvvj@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pooler\.supabase\.com:5432\/postgres\?sslmode=verify-full$/.test(args[3]);
      const pushValid=[6,9].includes(args.length)&&args[0]==='db'&&args[1]==='push'
        &&args[2]==='--db-url'&&dsnValid&&args[4]==='--skip-vault'&&args[5]==='--yes'
        &&(args.length===6||(args[6]==='--dry-run'&&args[7]==='--output-format'&&args[8]==='json'))
        &&s.timeoutMs===120000&&s.maxBuffer===1048576;
      const readinessValid=args.length===7&&args[0]==='db'&&args[1]==='query'
        &&args[2]==='--db-url'&&dsnValid&&args[4]==='--agent=no'&&args[5]==='--output=json'
        &&args[6]===READINESS_SQL&&Number.isSafeInteger(s.timeoutMs)
        &&s.timeoutMs>=MIN_READINESS_TIMEOUT_MS&&s.timeoutMs<=READINESS_TIMEOUT_MS&&s.maxBuffer===65536;
      if(!pushValid&&!readinessValid)fail();
      const boundary=readinessValid?'READINESS':args.length===9?'DRY_RUN':'APPLY';
      return await new Promise((resolve,reject)=>{
        let effectiveTimeoutMs;let startedAt;
        try{
          const observed=clock();
          if(!Number.isSafeInteger(observed)||s.notBeforeMs<lastClock
            ||observed<s.notBeforeMs||observed<lastClock){
            reject(connectionDiagnosticError({boundary,kind:'CONTEXT_INVALID',attempt:0}));return;
          }
          lastClock=observed;
          const remainingMs=s.deadlineMs-observed;
          if(!Number.isSafeInteger(remainingMs))fail();
          effectiveTimeoutMs=readinessValid?Math.min(s.timeoutMs,remainingMs):PUSH_TIMEOUT_MS;
          if((readinessValid&&effectiveTimeoutMs<MIN_READINESS_TIMEOUT_MS)
            ||(!readinessValid&&remainingMs<PUSH_TIMEOUT_MS)){
            reject(connectionDiagnosticError({boundary,kind:'EXPIRY_BUDGET',attempt:0}));return;
          }
          startedAt=monotonicClock();
        }catch(error){reject(readB2ExplicitConnectionDiagnostic(error)?error:connectionDiagnosticError({
          boundary,kind:'CONTEXT_INVALID',attempt:0}));return;}
        let callbackObserved=false;
        const callback=(error,stdout,stderr)=>{
          callbackObserved=true;
          let elapsedMs=0;try{elapsedMs=boundedElapsed(startedAt,monotonicClock());}catch{}
          if(error){
            let {kind,exitCode}=classifyChildProcessError(error);
            const secretReflected=boundary==='READINESS'&&typeof stderr==='string'
              &&stderr.includes(s.env.PGPASSWORD);
            if(secretReflected)kind='OUTPUT_INVALID';
            reject(connectionDiagnosticError({boundary,kind,attempt:0,elapsedMs,exitCode,
              stdoutBytes:boundedBytes(stdout),stderrBytes:boundedBytes(stderr),
              ...(boundary==='READINESS'&&kind==='EXIT_NONZERO'
                ?{readinessFailureClass:classifyReadinessStderr(stderr)}:{})}));return;
          }
          if(typeof stdout!=='string'||Buffer.byteLength(stdout)>s.maxBuffer){
            reject(connectionDiagnosticError({boundary,kind:'OUTPUT_INVALID',attempt:0,elapsedMs,
              exitCode:null,stdoutBytes:boundedBytes(stdout),stderrBytes:boundedBytes(stderr)}));return;
          }
          try{verifyHermeticMigrationWorkspace(workspace);resolve({exitCode:0,stdout});}
          catch{reject(connectionDiagnosticError({boundary:'HERMETIC_POSTCHECK',kind:'WORKSPACE_DRIFT',attempt:0,
            elapsedMs,exitCode:null,stdoutBytes:boundedBytes(stdout),stderrBytes:boundedBytes(stderr)}));}
        };
        try{execFileImpl(workspace.binaryPath,[...args],{cwd:workspace.cwd,env:{PGPASSWORD:s.env.PGPASSWORD,PGSSLROOTCERT:workspace.rootCertificatePath,HOME:workspace.homePath,USERPROFILE:workspace.homePath,XDG_CONFIG_HOME:workspace.homePath,DO_NOT_TRACK:'1',SUPABASE_NO_UPDATE_NOTIFIER:'1',SUPABASE_TELEMETRY_DISABLED:'1'},
          shell:false,windowsHide:true,timeout:effectiveTimeoutMs,maxBuffer:s.maxBuffer,encoding:'utf8'},(error,stdout,stderr)=>{
          callback(error,stdout,stderr);
        });}catch{if(!callbackObserved){let elapsedMs=0;try{elapsedMs=boundedElapsed(startedAt,monotonicClock());}catch{}
          reject(connectionDiagnosticError({boundary,kind:'SPAWN',attempt:0,elapsedMs}));}}
      });
    }catch(error){if(readB2ExplicitConnectionDiagnostic(error))throw error;fail();}
  };
}


// Internal integration boundary. The protected runtime still owns all arguments,
// the fresh context verifier and clock; this is NOT a candidate CLI entry point.
export async function runB2ProtectedMigration({operation,connection,now=()=>new Date().toISOString()}) {
  if(connection?.phase!=='apply'||operation?.request?.mode!=='release'||typeof now!=='function'
    ||![connection.request,connection.execute,connection.recordConnectionDiagnostic]
      .every(fn=>typeof fn==='function'))fail();
  verifyHermeticMigrationWorkspace(connection.workspace);
  const revalidate=()=>{
    verifyHermeticMigrationManifest(connection.workspace,operation.manifest);
    verifyHermeticGitSource(connection.workspace,{repositoryRoot:operation.repositoryRoot,approvedSha:operation.manifest.identity.approved_sha});
    return verifyB2ProtectedReleaseMutation({...operation,requestedAt:now()});
  };
  revalidate();
  // The earlier protected dry-run is the only stage allowed to reconcile a
  // requester-scoped network ban. The guarded path below cannot remove one.
  const recordFailure=async(connectionPhase,error)=>{
    const diagnostic=readB2ExplicitConnectionDiagnostic(error);
    if(!diagnostic)return;
    const evidence=Object.freeze({schemaVersion:1,result:'B2_MIGRATION_CONNECTION_FAILED',
      runId:String(operation.request.runId),runAttempt:operation.request.runAttempt,
      releaseId:operation.request.releaseId,approvedSha:operation.request.approvedSha,
      manifestSha256:sha256Hex(canonicalJson(operation.manifest)),stage:'migrations',connectionPhase,
      diagnostic});
    canonicalB2MigrationConnectionDiagnostic(evidence);
    await connection.recordConnectionDiagnostic(evidence);
  };
  let result;
  await executeB2ProtectedMutation({...operation,requestedAt:now(),stage:'migrations',mutate:async()=>{
    const verifyContext=async()=>{revalidate();return {cliVersion:'2.120.0',effectiveConfigVerified:true};};
    const verifyMutation=()=>revalidate();
    try{
      await runB2HermeticConnection({...connection,phase:'dry-run',manifest:operation.manifest,verifyContext,
        verifyMutation});
    }catch(error){await recordFailure('dry-run',error);throw error;}
    revalidate();
    try{
      result=await runB2HermeticConnection({...connection,manifest:operation.manifest,verifyContext,
        verifyMutation});
    }catch(error){await recordFailure('apply',error);throw error;}
  }});
  return result;
}





export async function runB2ProtectedDryRun({operation,connection,now=()=>new Date().toISOString()}) {
 if(connection?.phase!=='dry-run'||operation?.request?.mode!=='release'||typeof now!=='function'
  ||![connection.request,connection.execute].every(fn=>typeof fn==='function'))fail();
 const revalidate=()=>{
  verifyHermeticMigrationManifest(connection.workspace,operation.manifest);
  verifyHermeticGitSource(connection.workspace,{repositoryRoot:operation.repositoryRoot,approvedSha:operation.manifest.identity.approved_sha});
  verifyB2ProtectedReleaseMutation({...operation,requestedAt:now()});
 };
 revalidate();
 const verifyContext=async()=>{revalidate();return {cliVersion:'2.120.0',effectiveConfigVerified:true};};
  const recordNetworkReconciliation = typeof connection.recordNetworkReconciliation === 'function'
    ? connection.recordNetworkReconciliation
    : async () => fail();
  const result=await runB2HermeticConnection({...connection,manifest:operation.manifest,verifyContext,
    networkReconciliationPermit:createNetworkReconciliationPermit(),recordNetworkReconciliation});
  const networkReconciliation = successfulNetworkReconciliations.get(result);
  if (!networkReconciliation) fail();
  revalidate();return Object.freeze({...result,network_reconciliation:networkReconciliation});
}

function functionDeploymentFail() {
  const error = new Error('B2_FUNCTION_DEPLOYMENT_FAILED');
  error.code = 'B2_FUNCTION_DEPLOYMENT_FAILED';
  throw error;
}

// Provider inventory includes unrelated historical slugs such as
// process_dag_reward. Deployment targets remain the exact reviewed B2 scope.
const B2_PROVIDER_FUNCTION_SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/u;
const B2_FUNCTION_DIGEST = /^[a-f0-9]{64}$/u;
const B2_SCHEDULER_FUNCTION = 'process-scheduled-publications';
const B2_FUNCTION_DEPLOY_TIMEOUT_MS = 120_000;
const B2_FUNCTION_DEPLOY_MAX_BUFFER = 1_048_576;
const b2FunctionPlans = new WeakSet();

function approvedB2Function(name, profile) {
  if (profile !== undefined && profile !== CREATOR_STUDIO_PROFILE) functionDeploymentFail();
  const scope = profile === CREATOR_STUDIO_PROFILE ? CREATOR_STUDIO_FUNCTION_SCOPE : B2_AUTHORITY_EDGE_FUNCTION_SCOPE;
  return scope.find(candidate => candidate.name === name);
}

/** Prepare the existing protected CLI invocation. Only the caller holding the
 * deployment permit may launch it; the closure can be consumed once. */
export function prepareB2FunctionLaunch({ projectRef, binaryPath, repositoryRoot, token, name, execute, profile }) {
  if (projectRef !== PROJECT || !approvedB2Function(name, profile)
    || typeof binaryPath !== 'string' || !isAbsolute(binaryPath)
    || typeof repositoryRoot !== 'string' || !isAbsolute(repositoryRoot)
    || typeof token !== 'string' || !/^[\x21-\x7e]{1,2048}$/u.test(token)
    || typeof execute !== 'function' || types.isProxy(execute)) functionDeploymentFail();
  let launched = false;
  return async () => {
    if (launched) functionDeploymentFail();
    launched = true;
    return execute({
      executable: binaryPath, cwd: repositoryRoot,
      args: ['functions', 'deploy', name, '--project-ref', PROJECT, '--use-api'],
      env: { SUPABASE_ACCESS_TOKEN: token }, shell: false,
      timeoutMs: B2_FUNCTION_DEPLOY_TIMEOUT_MS, maxBuffer: B2_FUNCTION_DEPLOY_MAX_BUFFER,
    });
  };
}

function b2FunctionInventory(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 500) functionDeploymentFail();
  const inventory = new Map();
  for (const inventoryRow of rows) {
    const { slug, status, version, verify_jwt, ezbr_sha256 } = inventoryRow ?? {};
    if (typeof slug !== 'string' || !B2_PROVIDER_FUNCTION_SLUG.test(slug) || inventory.has(slug) || status !== 'ACTIVE'
      || !Number.isSafeInteger(version) || version < 1 || typeof verify_jwt !== 'boolean'
      || typeof ezbr_sha256 !== 'string' || !B2_FUNCTION_DIGEST.test(ezbr_sha256)) functionDeploymentFail();
    inventory.set(slug, {
      inventoryRow, identity: Object.freeze({ slug, status, version, verify_jwt, ezbr_sha256 }),
    });
  }
  return inventory;
}

/** Resolve the next expected version from the archived predecessor and the
 * reviewed Git contract, independently of any provider response. */
export function planB2FunctionStage({ beforeRows, contract, profile }) {
  const { name, verify_jwt: verifyJwt, source_sha256: sourceSha256, config_sha256: configSha256 } = contract ?? {};
  if (typeof verifyJwt !== 'boolean' || approvedB2Function(name, profile)?.verifyJwt !== verifyJwt
    || typeof sourceSha256 !== 'string' || !B2_FUNCTION_DIGEST.test(sourceSha256)
    || typeof configSha256 !== 'string' || !B2_FUNCTION_DIGEST.test(configSha256)) functionDeploymentFail();
  const inventory = b2FunctionInventory(beforeRows);
  const before = inventory.get(name)?.identity ?? null;
  const newFunction = profile === CREATOR_STUDIO_PROFILE ? 'get-published-reel-playback' : B2_SCHEDULER_FUNCTION;
  if ((before === null) !== (name === newFunction) || before?.version === Number.MAX_SAFE_INTEGER) {
    functionDeploymentFail();
  }
  const beforeInventory = Object.freeze([...inventory.keys()].sort().map(slug => inventory.get(slug).identity));
  const plan = Object.freeze({ name, before, beforeInventory, expectedVersion: (before?.version ?? 0) + 1,
    verifyJwt, sourceSha256, configSha256 });
  b2FunctionPlans.add(plan);
  return plan;
}

function matchesAdoptedFunctionTimestamp(value, expected) {
  const milliseconds = Date.parse(expected);
  if (typeof value === 'number') return Number.isSafeInteger(value) && value === milliseconds;
  return typeof value === 'string' && value.length <= 40
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3}0*)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
    && Date.parse(value) === milliseconds;
}

function verifyAdoptedFunctionRow(row, adoption) {
  if (!row || row.id !== adoption.functionId || !matchesAdoptedFunctionTimestamp(row.updated_at, adoption.updatedAt)
    || row.slug !== adoption.name || row.status !== 'ACTIVE' || row.version !== adoption.observedVersion
    || row.verify_jwt !== adoption.verifyJwt || row.ezbr_sha256 !== adoption.providerPackageSha256
    // The separate detail readback must always verify these metadata fields.
    // The inventory endpoint may omit them; any supplied value must agree.
    || (Object.hasOwn(row, 'import_map') && row.import_map !== adoption.importMap)
    || (Object.hasOwn(row, 'entrypoint_path') && !matchesB2AiHandoffV42Entrypoint(row.entrypoint_path, adoption))
    || (Object.hasOwn(row, 'source_sha256') && row.source_sha256 !== adoption.providerSourceSha256)) {
    functionDeploymentFail();
  }
}

/** Bind native archive evidence to the exact provider deployment without
 * claiming that a provider-declared digest was independently reconstructed. */
export function verifyB2FunctionArchiveReadback(proof, { providerPackageSha256, version, functionId, adoption }) {
  const properties = ['decodedSha256', 'decodedSize', 'deploymentId', 'providerDeclaredEzbrSha256',
    'providerDeclaredEzbrSize', 'representation', 'schemaVersion'];
  if (!proof || typeof proof !== 'object' || types.isProxy(proof) || Object.getPrototypeOf(proof) !== Object.prototype
    || Reflect.ownKeys(proof).length !== properties.length || Object.keys(proof).sort().join(',') !== properties.join(',')
    || Object.values(Object.getOwnPropertyDescriptors(proof)).some(descriptor => !Object.hasOwn(descriptor, 'value'))) {
    functionDeploymentFail();
  }
  const { decodedSha256, decodedSize, deploymentId, providerDeclaredEzbrSha256, providerDeclaredEzbrSize,
    representation, schemaVersion } = proof;
  const deployment = typeof deploymentId === 'string'
    ? /^aewwdlvbwpczqyvkwvvj_([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})_([1-9][0-9]*)$/u.exec(deploymentId) : null;
  const exactWire = representation === 'EXACT_EZBR_AND_DECODED';
  const hasDeclaredSize = providerDeclaredEzbrSize !== null;
  if (schemaVersion !== 1 || (!exactWire && representation !== 'PROVIDER_DECODED_ESZIP')
    || typeof decodedSha256 !== 'string' || !B2_FUNCTION_DIGEST.test(decodedSha256)
    || !Number.isSafeInteger(decodedSize) || decodedSize < 8 || decodedSize > 32 * 1024 * 1024
    || typeof providerDeclaredEzbrSha256 !== 'string' || !B2_FUNCTION_DIGEST.test(providerDeclaredEzbrSha256)
    || providerDeclaredEzbrSha256 !== providerPackageSha256
    || (hasDeclaredSize ? (!Number.isSafeInteger(providerDeclaredEzbrSize) || providerDeclaredEzbrSize < 5
      || providerDeclaredEzbrSize > 8 * 1024 * 1024) : (!exactWire || decodedSize > 8 * 1024 * 1024))
    || !Number.isSafeInteger(version) || version < 1 || !deployment || deployment[2] !== String(version)
    || (functionId !== undefined && deployment[1] !== functionId)
    || (adoption && (deployment[1] !== adoption.functionId || decodedSize !== adoption.originalSize
      || providerDeclaredEzbrSize !== adoption.compressedSize))) functionDeploymentFail();
  return Object.freeze({ ...proof });
}

/** Keep the historical representation on subsequent matching reads. */
export function verifyB2FunctionArchiveReadbackMatch(previous, current) {
  const { representation: previousRepresentation, ...previousIdentity } = previous;
  const { representation: currentRepresentation, ...currentIdentity } = current;
  if (canonicalJson(previousIdentity) !== canonicalJson(currentIdentity)
    || !['EXACT_EZBR_AND_DECODED', 'PROVIDER_DECODED_ESZIP'].includes(previousRepresentation)
    || !['EXACT_EZBR_AND_DECODED', 'PROVIDER_DECODED_ESZIP'].includes(currentRepresentation)) functionDeploymentFail();
  return previous;
}

/** Verify one complete inventory transition around the existing canonical
 * source/package readback. An unchanged provider read cannot authorize replay. */
export async function reconcileB2FunctionStage({ plan, readRows, readback, adoption, providerNativeArchiveProof = false }) {
  if (typeof providerNativeArchiveProof !== 'boolean' || !b2FunctionPlans.has(plan)
    || [readRows, readback].some(call => typeof call !== 'function' || types.isProxy(call))) {
    functionDeploymentFail();
  }
  const { name, before, beforeInventory, expectedVersion, verifyJwt, sourceSha256, configSha256 } = plan;
  let approvedAdoption;
  if (adoption !== undefined) {
    try {
      if (types.isProxy(adoption)) functionDeploymentFail();
      approvedAdoption = verifyB2AiHandoffV42Adoption(adoption);
    } catch { functionDeploymentFail(); }
    if (approvedAdoption.projectRef !== PROJECT || name !== approvedAdoption.name
      || expectedVersion !== approvedAdoption.plannedVersion || before?.version !== expectedVersion - 1
      || verifyJwt !== approvedAdoption.verifyJwt) functionDeploymentFail();
  }
  const unrelated = beforeInventory.filter(row => row.slug !== name);
  const same = (left, right) => canonicalJson(left) === canonicalJson(right);
  async function readTarget() {
    const inventory = b2FunctionInventory(await readRows());
    const target = inventory.get(name) ?? null;
    if (inventory.size !== unrelated.length + (target === null ? 0 : 1)
      || unrelated.some(row => !same(inventory.get(row.slug)?.identity ?? null, row))) functionDeploymentFail();
    return target;
  }
  const target = await readTarget();
  const after = target?.identity ?? null;
  if (same(after, before) && !approvedAdoption) return Object.freeze({ state: 'UNCHANGED' });
  const observedVersion = approvedAdoption?.observedVersion ?? expectedVersion;
  if (!after || after.version !== observedVersion || after.verify_jwt !== verifyJwt
    || after.ezbr_sha256 === before?.ezbr_sha256) functionDeploymentFail();
  if (approvedAdoption) verifyAdoptedFunctionRow(target.inventoryRow, approvedAdoption);

  const adoptionProof = approvedAdoption ? { adoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256,
    evidenceSha256: approvedAdoption.evidenceSha256 } : {};
  const observed = await readback({ inventoryRow: target.inventoryRow, expectedVersion: observedVersion,
    ...(approvedAdoption ? { adoption: approvedAdoption } : {}) });
  if (providerNativeArchiveProof && typeof target.inventoryRow.id !== 'string') functionDeploymentFail();
  const archiveReadback = providerNativeArchiveProof ? verifyB2FunctionArchiveReadback(observed?.archiveReadback, {
    providerPackageSha256: after.ezbr_sha256, version: observedVersion, functionId: target.inventoryRow.id, adoption: approvedAdoption,
  }) : undefined;
  if (!same(observed ?? null, { name, version: observedVersion, verifyJwt, sourceSha256,
    providerPackageSha256: after.ezbr_sha256, ...adoptionProof,
    ...(archiveReadback ? { archiveReadback } : {}) })) functionDeploymentFail();
  const confirmed = await readTarget();
  if (!confirmed || !same(confirmed.identity, after) || confirmed.inventoryRow.id !== target.inventoryRow.id) {
    functionDeploymentFail();
  }
  if (approvedAdoption) verifyAdoptedFunctionRow(confirmed.inventoryRow, approvedAdoption);
  return Object.freeze({ state: 'VERIFIED',
    receipt: Object.freeze({ name, before, after, sourceSha256, configSha256,
      ...(approvedAdoption ? { plannedVersion: expectedVersion, observedVersion, ...adoptionProof } : {}),
      ...(archiveReadback ? { archiveReadback } : {}) }) });
}

const PROOF_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

function proofTimestampFloor(proof) {
  if (proof === null) return Number.NEGATIVE_INFINITY;
  const values = [proof.captured_at,
    ...(proof.receipts ?? []).map(receipt => receipt.captured_at),
    ...(proof.in_flight ? [proof.in_flight.captured_at] : [])];
  const times = values.map(value => Date.parse(value));
  if (values.some(value => typeof value !== 'string' || !PROOF_TIMESTAMP_PATTERN.test(value))
    || times.some(value => !Number.isFinite(value))) functionDeploymentFail();
  return Math.max(...times);
}

function createMonotonicProofClock(now, initialProof = null) {
  let floor = proofTimestampFloor(initialProof);
  return () => {
    const observedAt = now();
    if (typeof observedAt !== 'string' || !PROOF_TIMESTAMP_PATTERN.test(observedAt)
      || new Date(Date.parse(observedAt)).toISOString() !== observedAt) functionDeploymentFail();
    const observed = Date.parse(observedAt);
    const next = Math.max(observed, floor + 1);
    floor = next;
    return new Date(next).toISOString();
  };
}

export async function executeB2FunctionDeploymentBatch({
  manifest,
  manifestSha256,
  beforeRows,
  now,
  verifyFunction,
  deploy,
  readRows,
  recordAttempt,
  revalidate,
  initialProof = null,
  verifyRecoveredFunction,
}) {
  if (!Array.isArray(manifest) || typeof manifestSha256 !== 'string'
    || (beforeRows !== undefined && !Array.isArray(beforeRows)) || typeof now !== 'function'
    || ![verifyFunction, deploy, readRows, recordAttempt, revalidate].every(value => typeof value === 'function')
    || (verifyRecoveredFunction !== undefined && typeof verifyRecoveredFunction !== 'function')) {
    functionDeploymentFail();
  }
  let proof;
  try {
    let latestRows;
    if (initialProof === null) {
      const proofNow = createMonotonicProofClock(now);
      proof = createB2FunctionDeploymentNotStarted({
        manifest,
        manifestSha256,
        capturedAt: proofNow(),
      });
      await recordAttempt(proof);
    } else {
      proof = verifyB2FunctionDeploymentAttempt({ proof: initialProof, manifest, manifestSha256 });
    }
    const proofNow = createMonotonicProofClock(now, proof);
    if (proof.result === 'FUNCTIONS_EXECUTED') {
      latestRows = await readRows();
      return verifyB2FunctionDeploymentProof({ proof, manifest, manifestSha256, postRows: latestRows });
    }
    if (proof.result === 'NOT_STARTED') {
      latestRows = beforeRows ?? await readRows();
      proof = beginB2FunctionDeploymentAttempt({
        proof,
        manifest,
        manifestSha256,
        beforeRows: latestRows,
        capturedAt: proofNow(),
      });
    } else {
      latestRows = await readRows();
      const previousReceiptCount = proof.receipts.length;
      proof = resumeB2FunctionDeploymentAttempt({
        proof,
        manifest,
        manifestSha256,
        beforeRows: proof.before,
        currentRows: latestRows,
        capturedAt: proofNow(),
      });
      if (proof.receipts.length > previousReceiptCount) {
        if (!verifyRecoveredFunction) functionDeploymentFail();
        const recovered = proof.receipts.at(-1);
        const inventoryRow = latestRows.find(row => (row.slug ?? row.name) === recovered.name);
        await verifyRecoveredFunction(recovered, inventoryRow);
      }
    }
    await recordAttempt(proof);
    if (proof.in_flight !== null) functionDeploymentFail();
    const originalRows = proof.before;
    for (const contract of manifest.slice(proof.receipts.length)) {
      revalidate({ completedNames: proof.receipts.map(receipt => receipt.name), proof });
      const verified = verifyFunction(contract.name);
      if (verified?.result !== 'FUNCTION_CONTRACT_VERIFIED'
        || verified.functions?.length !== 1
        || verified.functions[0]?.name !== contract.name) functionDeploymentFail();

      proof = markB2FunctionDeploymentIntent({
        proof,
        manifest,
        manifestSha256,
        beforeRows: originalRows,
        functionName: contract.name,
        capturedAt: proofNow(),
      });
      await recordAttempt(proof);
      let commandSucceeded = false;
      try {
        const result = await deploy(contract.name);
        commandSucceeded = result?.exitCode === 0;
      } catch {
        commandSucceeded = false;
      }
      latestRows = await readRows();
      proof = reconcileB2FunctionDeploymentTransition({
        proof,
        manifest,
        manifestSha256,
        beforeRows: originalRows,
        afterRows: latestRows,
        functionName: contract.name,
        commandSucceeded,
        capturedAt: proofNow(),
      });
      await recordAttempt(proof);
      if (!commandSucceeded) functionDeploymentFail();
      revalidate({ completedNames: proof.receipts.map(receipt => receipt.name), proof });
    }
    return verifyB2FunctionDeploymentProof({ proof, manifest, manifestSha256, postRows: latestRows });
  } catch (error) {
    if (error?.code === 'B2_FUNCTION_DEPLOYMENT_FAILED') throw error;
    functionDeploymentFail();
  }
}

/** Protected Edge mutation boundary. The caller supplies the already pinned
 * absolute CLI and a closed executor; no shell command or candidate argument
 * can enter this path. One proof covers the exact manifest-ordered batch. */
export async function runB2ProtectedFunctions({operation,connection,now=()=>new Date().toISOString()}) {
  if(operation?.request?.mode!=='release'||typeof now!=='function'
    ||connection?.projectRef!==PROJECT||typeof connection.binaryPath!=='string'
    ||typeof connection.repositoryRoot!=='string'||typeof connection.token!=='string'||!connection.token
    ||![connection.verifyFunction,connection.execute,connection.readFunctionRows,
      connection.recordFunctionAttempt].every(fn=>typeof fn==='function'))fail();
  const functions=operation.manifest?.resources?.functions;
  const contracts=operation.manifest?.resources?.web_control_centers_b2_transition?.contract?.functions;
  if(!Array.isArray(functions)||!Array.isArray(contracts)||functions.length!==contracts.length
    ||functions.some((name,index)=>name!==contracts[index]?.name))fail();
  const revalidate=()=>verifyB2ProtectedReleaseMutation({...operation,requestedAt:now()});
  revalidate();
  const manifestSha256=b2FunctionManifestSha256(contracts);
  const initialProof=connection.initialFunctionProof??createB2FunctionDeploymentNotStarted({
    manifest:contracts,manifestSha256,capturedAt:now(),
  });
  const preparedProof=verifyB2FunctionDeploymentAttempt({proof:initialProof,manifest:contracts,manifestSha256});
  await connection.recordFunctionAttempt(preparedProof);
  let result;
  await executeB2ProtectedMutation({...operation,requestedAt:now(),stage:'functions',mutate:async()=>{
    result=await executeB2FunctionDeploymentBatch({manifest:contracts,manifestSha256,
      now,verifyFunction:connection.verifyFunction,initialProof:preparedProof,
      verifyRecoveredFunction:connection.verifyRecoveredFunction,
      readRows:connection.readFunctionRows,recordAttempt:connection.recordFunctionAttempt,
      revalidate:()=>revalidate(),
      deploy:functionName=>prepareB2FunctionLaunch({...connection,name:functionName})()});
  }});
  return {complete:true,count:functions.length,proof:result};
}
