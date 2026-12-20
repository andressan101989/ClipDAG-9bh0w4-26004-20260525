import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { types } from 'node:util';
import { performance } from 'node:perf_hooks';
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { AwsClient } from 'aws4fetch';

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_BYTES = 2 * 1024 * 1024;
// V2 readiness checkpoints retain several independently bounded (8 MiB) provider
// snapshots and normalized finance commitments. Bound the aggregate separately.
const MAX_CHECKPOINT_ARCHIVE_BYTES = 32 * 1024 * 1024;
const MAX_VERSIONS = 64;
const MAX_MEMORY_BYTES = 16 * 1024 * 1024;
const MAX_STREAM_CHUNKS = 16_384;
const READBACK_DELAYS_MS = Object.freeze([0, 25, 100]);
const INVALID = Symbol('invalid');
const UNAVAILABLE = Symbol('unavailable');
const TRANSIENT = Symbol('transient');
const detailedR2Readers = new WeakMap();
const detailedR2Failures = new WeakMap();
const archiveReadDiagnostics = new WeakMap();
const publisherDiagnostics = new WeakMap();
const verifiedPublications = new WeakMap();
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const byteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength').get;
const backingBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer').get;
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable').get;
const setBytes = Uint8Array.prototype.set;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function failure(reason) {
  const unavailable = reason === UNAVAILABLE;
  const message = unavailable ? 'Private authority version unavailable' : 'Private authority provider rejected';
  const error = new Error(message);
  error.code = unavailable ? 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE' : 'PRIVATE_AUTHORITY_PROVIDER_INVALID';
  error.stack = `Error: ${message}`;
  return Object.freeze(error);
}

function publisherFailure(diagnostic = null) {
  const message = 'Private authority publisher rejected';
  const error = new Error(message);
  error.code = 'PRIVATE_AUTHORITY_PUBLISHER_INVALID';
  error.stack = `Error: ${message}`;
  if (diagnostic) publisherDiagnostics.set(error, Object.freeze({ ...diagnostic }));
  return Object.freeze(error);
}

export function readR2PrivateAuthorityPublisherDiagnostic(error) {
  return publisherDiagnostics.get(error);
}

/** A V2 archive absence is definitive only when an exact HEAD returned 404. */
export function readR2PrivateAuthorityReadDiagnostic(error) {
  return archiveReadDiagnostics.get(error);
}

function detailedR2Failure(reason, phase, httpStatus = null) {
  const error = new Error('Private authority readback rejected');
  error.stack = 'Error: Private authority readback rejected';
  const diagnostic = { phase };
  if (['READBACK_HEAD', 'READBACK_GET'].includes(phase)
    && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599) {
    diagnostic.httpStatus = httpStatus;
  }
  detailedR2Failures.set(error, Object.freeze({
    reason,
    retryable: reason !== INVALID,
    diagnostic: Object.freeze(diagnostic),
  }));
  return Object.freeze(error);
}

function checkDigest(value) {
  if (typeof value !== 'string' || !HEX64.test(value)) throw INVALID;
}

// Exclude Proxies before reflection and read own data descriptors only. No
// getters, inherited configuration, callbacks or string coercion are evaluated.
function ownData(value) {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw INVALID;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)
      || !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable) throw INVALID;
  }
  return descriptors;
}

function copyBytes(value) {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Buffer.prototype, Uint8Array.prototype].includes(Object.getPrototypeOf(value))) throw INVALID;
  const size = byteLength.call(value);
  if (size < 1 || size > MAX_BYTES) throw INVALID;
  // Numeric typed-array properties cannot be accessors. Reject custom names
  // and symbols before Buffer.from can consult length/buffer/byteOffset.
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key))) throw INVALID;
  return Buffer.from(value);
}

/** Copy the canonical V2 checkpoint bytes through typed-array internal slots.
 * Enumerating millions of numeric own keys would itself consume unbounded
 * working memory. Keep the legacy strict copy path for other authority data. */
function copyCheckpointBytes(value) {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Buffer.prototype, Uint8Array.prototype].includes(Object.getPrototypeOf(value))
    || ['length', 'buffer', 'byteOffset', 'byteLength'].some(key => Object.hasOwn(value, key))) throw INVALID;
  const size = byteLength.call(value);
  const backing = backingBuffer.call(value);
  if (size < 1 || size > MAX_CHECKPOINT_ARCHIVE_BYTES
    || types.isSharedArrayBuffer(backing) || resizable.call(backing)) throw INVALID;
  const bytes = Buffer.alloc(size);
  setBytes.call(bytes, value);
  return bytes;
}

/** Bounded synthetic/local provider. It retains independent byte copies, never
 * an alias or latest version; each returned value is another independent copy. */
export function createInMemoryPrivateAuthorityProvider(entries) {
  try {
    const data = ownData(entries);
    const keys = Object.keys(data);
    if (keys.length > MAX_VERSIONS) throw INVALID;
    const versions = new Map();
    let total = 0;
    for (const key of keys) {
      checkDigest(key);
      const bytes = copyBytes(data[key].value);
      total += bytes.length;
      if (total > MAX_MEMORY_BYTES || sha256(bytes) !== key) throw INVALID;
      versions.set(key, bytes);
    }
    return Object.freeze({ async getBySha256(digest) {
      try {
        checkDigest(digest);
        if (!versions.has(digest)) throw UNAVAILABLE;
        return Buffer.from(versions.get(digest));
      } catch (reason) { throw failure(reason); }
    } });
  } catch (reason) { throw failure(reason); }
}

function configuration(options) {
  const data = ownData(options);
  const required = ['accountId', 'bucket', 'accessKeyId', 'secretAccessKey', 'fetch'];
  const keys = Object.keys(data);
  if (required.some(key => !Object.hasOwn(data, key))
    || keys.some(key => ![...required, 'timeoutMs'].includes(key))) throw INVALID;
  const values = Object.fromEntries(keys.map(key => [key, data[key].value]));
  if (typeof values.accountId !== 'string' || !/^[0-9a-f]{32}$/.test(values.accountId)
    || typeof values.bucket !== 'string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(values.bucket)
    || typeof values.fetch !== 'function' || types.isProxy(values.fetch)) throw INVALID;
  for (const key of ['accessKeyId', 'secretAccessKey']) {
    if (typeof values[key] !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(values[key])) throw INVALID;
  }
  if (!Object.hasOwn(values, 'timeoutMs')) values.timeoutMs = 10_000;
  if (!Number.isInteger(values.timeoutMs) || values.timeoutMs < 1 || values.timeoutMs > 60_000) throw INVALID;
  return values;
}

function contentLength(response, maxBytes = MAX_BYTES) {
  if (response.status === 404) throw UNAVAILABLE;
  if ([408, 429].includes(response.status) || (response.status >= 500 && response.status <= 599)) {
    throw TRANSIENT;
  }
  if (response.status !== 200) throw INVALID;
  const encoding = response.headers.get('content-encoding');
  if (encoding !== null && encoding !== 'identity') throw INVALID;
  const length = response.headers.get('content-length');
  if (typeof length !== 'string' || !/^[1-9][0-9]{0,7}$/.test(length)) throw INVALID;
  const size = Number(length);
  if (size > maxBytes) throw INVALID;
  return size;
}

function contentEtag(response) {
  const etag = response.headers.get('etag');
  if (typeof etag !== 'string' || !/^"[0-9a-f]{32}"$/.test(etag)) throw INVALID;
  return etag;
}

function contentMetadata(response, digest) {
  if (response.headers.get('content-type') !== 'application/json'
    || response.headers.get('x-amz-meta-nelyon-content-sha256') !== digest
    || response.headers.get('x-amz-meta-nelyon-write-id') !== digest) throw INVALID;
  return Object.freeze({
    contentType: 'application/json',
    contentSha256: digest,
    writeId: digest,
  });
}

// Cancellation must never wait for a remote error body or a misbehaving stream.
function cancelBody(body) {
  try { Promise.resolve(body?.cancel()).catch(() => {}); } catch { /* sanitized by caller */ }
}

const JOURNAL_ROOT = 'internal/release-journal/v2/aewwdlvbwpczqyvkwvvj/production/';
const REVISION_PREFIX = JOURNAL_ROOT + 'revisions/';
const B2_JOURNAL_BUCKET = 'nelyon-b2-release-authority-prod';
const MAX_JOURNAL_REVISIONS = 4096;
const JOURNAL_LIST_PAGE_SIZE = 100;
const revisionKey = revision => REVISION_PREFIX + String(revision).padStart(16, '0') + '.json';
const journalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function normalizeJournalJson(value) {
  if (Array.isArray(value)) return value.map(normalizeJournalJson);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalizeJournalJson(value[key])]));
}

function journalJson(value) {
  return Buffer.from(JSON.stringify(normalizeJournalJson(value)) + '\n', 'utf8');
}

function parseJournalJson(bytes) {
  const value = JSON.parse(journalDecoder.decode(bytes));
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype
    || !journalJson(value).equals(bytes)) throw INVALID;
  return value;
}

function journalXmlElements(text) {
  const elements = [];
  const pattern = /\s*<([A-Za-z][A-Za-z0-9]*)>([\s\S]*?)<\/\1>/gy;
  let end = 0;
  for (;;) {
    const match = pattern.exec(text);
    if (!match) break;
    elements.push([match[1], match[2]]);
    end = pattern.lastIndex;
  }
  if (text.slice(end).trim() !== '') throw INVALID;
  return elements;
}

function journalListPage(bytes, bucket) {
  const document = journalDecoder.decode(bytes).trim();
  const root = /^(?:<\?xml version="1\.0"(?: encoding="UTF-8")?\?>\s*)?<ListBucketResult(?: xmlns="http:\/\/s3\.amazonaws\.com\/doc\/2006-03-01\/")?>([\s\S]*)<\/ListBucketResult>$/u.exec(document);
  if (!root) throw INVALID;
  const fields = new Map();
  const keys = [];
  for (const [name, value] of journalXmlElements(root[1])) {
    if (name === 'Contents') {
      const members = journalXmlElements(value);
      const key = members.filter(([field]) => field === 'Key');
      if (key.length !== 1 || members.some(([field, member]) =>
        !['Key', 'LastModified', 'ETag', 'Size', 'StorageClass', 'ChecksumAlgorithm', 'ChecksumType'].includes(field)
        || member.includes('<'))) throw INVALID;
      keys.push(decodeURIComponent(key[0][1]));
    } else {
      if (!['Name', 'Prefix', 'KeyCount', 'MaxKeys', 'EncodingType', 'IsTruncated',
        'ContinuationToken', 'NextContinuationToken'].includes(name) || fields.has(name) || value.includes('<')) throw INVALID;
      fields.set(name, value);
    }
  }
  const truncated = fields.get('IsTruncated');
  const next = fields.get('NextContinuationToken');
  if (fields.get('Name') !== bucket || decodeURIComponent(fields.get('Prefix') ?? '') !== REVISION_PREFIX
    || fields.get('EncodingType') !== 'url' || fields.get('KeyCount') !== String(keys.length)
    || fields.get('MaxKeys') !== String(JOURNAL_LIST_PAGE_SIZE) || keys.length > JOURNAL_LIST_PAGE_SIZE
    || !['true', 'false'].includes(truncated)
    || (truncated === 'true' ? keys.length === 0 || !/^[A-Za-z0-9_+\/=%.-]{1,2048}$/u.test(next ?? '') : next !== undefined)) throw INVALID;
  return { keys, next, continuation: fields.get('ContinuationToken') };
}

async function readJournalResponse(response, checkDeadline, maxBytes, exactLength) {
  const reader = response.body?.getReader();
  if (!reader) throw INVALID;
  let received = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      checkDeadline();
      if (done) break;
      if (chunks.length >= MAX_STREAM_CHUNKS
        || !types.isUint8Array(value) || types.isProxy(value)) throw INVALID;
      const length = byteLength.call(value);
      received += length;
      if (!length || received > maxBytes) throw INVALID;
      const bytes = Buffer.alloc(length);
      setBytes.call(bytes, value);
      chunks.push(bytes);
    }
    if (!received || (exactLength !== undefined && received !== exactLength)) throw INVALID;
    return Buffer.concat(chunks, received);
  } finally {
    cancelBody(reader);
  }
}

async function boundedJournalRequest(timeoutMs, send, accept) {
  const abort = new AbortController();
  const deadline = performance.now() + timeoutMs;
  const checkDeadline = () => {
    if (abort.signal.aborted || performance.now() >= deadline) throw UNAVAILABLE;
  };
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response = await send(abort.signal, checkDeadline);
        try {
          checkDeadline();
          return await accept(response, checkDeadline);
        } finally {
          cancelBody(response?.body);
        }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => { abort.abort(); reject(UNAVAILABLE); }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

/** Cloudflare management credentials remain separate from the S3 writer.
 * Verify read-only that the scoped provider rule prevents overwrite or delete. */
export function createR2B2JournalRetentionVerifier(options) {
  try {
    const data = ownData(options);
    if (Object.keys(data).some(key => !['accountId', 'bucket', 'apiToken', 'fetch', 'timeoutMs'].includes(key))) throw INVALID;
    const { accountId, bucket, apiToken, fetch: transport, timeoutMs = 10_000 } =
      Object.fromEntries(Object.entries(data).map(([key, descriptor]) => [key, descriptor.value]));
    if (typeof accountId !== 'string' || !/^[0-9a-f]{32}$/u.test(accountId)
      || typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket)
      || typeof apiToken !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/u.test(apiToken)
      || typeof transport !== 'function' || types.isProxy(transport)
      || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw INVALID;
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/lock`;
    return async function verifyRetention(scope) {
      try {
        const requested = ownData(scope);
        if (Object.keys(requested).sort().join(',') !== 'accountId,bucket,prefix'
          || requested.accountId.value !== accountId || requested.bucket.value !== bucket
          || requested.prefix.value !== REVISION_PREFIX) throw INVALID;
        return await boundedJournalRequest(timeoutMs, signal => transport(new Request(endpoint, {
          method: 'GET', signal, redirect: 'error', credentials: 'omit',
          headers: { accept: 'application/json', authorization: 'Bearer ' + apiToken },
        })), async (response, checkDeadline) => {
          if (response?.status !== 200 || !/^application\/json(?:;.*)?$/iu.test(response.headers.get('content-type') ?? '')) throw INVALID;
          const body = await readJournalResponse(response, checkDeadline, 256 * 1024);
          const result = JSON.parse(journalDecoder.decode(body));
          const rules = result?.result?.rules;
          if (result?.success !== true || !Array.isArray(result.errors) || result.errors.length !== 0
            || !Array.isArray(rules) || rules.length > 1000
            || rules.filter(rule => rule?.enabled === true && rule.prefix === REVISION_PREFIX
              && typeof rule.id === 'string' && rule.id.length > 0
              && rule.condition?.type === 'Indefinite' && Object.keys(rule.condition).length === 1).length !== 1) throw INVALID;
          return true;
        });
      } catch { throw failure(INVALID); }
    };
  } catch { throw failure(INVALID); }
}

/** Immutable revision slots have exactly one commit point per transition. The
 * runtime must independently verify provider retention on the exact prefix. */
function createLockedR2Journal({ bucket, accountId, base, request, history, genesisOnly }) {
  const data = ownData(history);
  if (Object.keys(data).sort().join(',') !== 'genesisSha256,verifyRetention,verifyTransition') throw INVALID;
  const { genesisSha256, verifyRetention, verifyTransition } =
    Object.fromEntries(Object.entries(data).map(([key, descriptor]) => [key, descriptor.value]));
  checkDigest(genesisSha256);
  if ([verifyRetention, verifyTransition].some(value => typeof value !== 'function' || types.isProxy(value))) throw INVALID;
  const retentionScope = Object.freeze({ accountId, bucket, prefix: REVISION_PREFIX });
  const genesisState = { schemaVersion: 2, revision: 0, consents: [] };
  const genesisWriteId = '0'.repeat(64);
  const genesisBytes = journalJson({
    schemaVersion: 1, revision: 0, previousSha256: null, state: genesisState, writeId: genesisWriteId,
  });
  let cached;
  const verifyLock = async () => {
    if (await verifyRetention(retentionScope) !== true) throw INVALID;
  };
  function remember(tip) {
    if (!cached || tip.envelope.revision > cached.envelope.revision) cached = tip;
    else if (tip.envelope.revision === cached.envelope.revision && tip.sha !== cached.sha) throw INVALID;
  }
  async function readSlot(revision) {
    return request(base + '/' + revisionKey(revision), { method: 'GET' }, async (response, checkDeadline) => {
      if (response?.status === 404) return null;
      const length = contentLength(response);
      contentEtag(response);
      const bytes = await readJournalResponse(response, checkDeadline, length, length);
      const sha = sha256(bytes);
      const envelope = parseJournalJson(bytes);
      if (Object.keys(envelope).sort().join(',') !== 'previousSha256,revision,schemaVersion,state,writeId'
        || envelope.schemaVersion !== 1 || envelope.revision !== revision
        || typeof envelope.writeId !== 'string' || !HEX64.test(envelope.writeId)
        || Object.keys(envelope.state ?? {}).sort().join(',') !== 'consents,revision,schemaVersion'
        || envelope.state.schemaVersion !== 2 || envelope.state.revision !== revision || !Array.isArray(envelope.state.consents)
        || (revision === 0 ? envelope.previousSha256 !== null
          : (typeof envelope.previousSha256 !== 'string' || !HEX64.test(envelope.previousSha256)))
        || response.headers.get('content-type') !== 'application/json'
        || response.headers.get('x-amz-meta-nelyon-content-sha256') !== sha
        || response.headers.get('x-amz-meta-nelyon-write-id') !== envelope.writeId) throw INVALID;
      return { envelope, bytes, sha };
    });
  }
  async function countRevisions() {
    let count = 0;
    let continuation;
    const tokens = new Set();
    do {
      const url = new URL(base);
      url.search = new URLSearchParams({ 'list-type': '2', prefix: REVISION_PREFIX,
        'max-keys': String(JOURNAL_LIST_PAGE_SIZE), 'encoding-type': 'url',
        ...(continuation ? { 'continuation-token': continuation } : {}) }).toString();
      const page = await request(url.href, { method: 'GET' }, async (response, checkDeadline) => {
        if (response?.status !== 200 || !/^(?:application|text)\/xml(?:;.*)?$/iu.test(response.headers.get('content-type') ?? '')) throw INVALID;
        return journalListPage(await readJournalResponse(response, checkDeadline, 128 * 1024), bucket);
      });
      if (page.continuation !== continuation) throw INVALID;
      for (const key of page.keys) {
        if (count >= MAX_JOURNAL_REVISIONS || key !== revisionKey(count)) throw INVALID;
        count += 1;
      }
      continuation = page.next;
      if (continuation) {
        if (tokens.has(continuation)) throw INVALID;
        tokens.add(continuation);
      }
    } while (continuation);
    return count;
  }

  async function loadTip() {
    await verifyLock();
    const count = await countRevisions();
    const known = cached;
    if (count === 0 || (known && count <= known.envelope.revision)) throw INVALID;
    let tip;
    if (known) {
      tip = await readSlot(known.envelope.revision);
      if (!tip || tip.sha !== known.sha) throw INVALID;
    } else {
      tip = await readSlot(0);
      if (!tip || tip.sha !== genesisSha256 || !tip.bytes.equals(genesisBytes)) throw INVALID;
    }
    for (let revision = tip.envelope.revision + 1; revision < count; revision += 1) {
      const next = await readSlot(revision);
      if (!next || next.envelope.previousSha256 !== tip.sha
        || verifyTransition(structuredClone(tip.envelope.state), structuredClone(next.envelope.state)) !== true) throw INVALID;
      tip = next;
    }
    // A concurrent read may have observed a later append. Never regress the cache.
    if (cached && tip.envelope.revision < cached.envelope.revision) throw INVALID;
    remember(tip);
    return tip;
  }
  function snapshot(tip) {
    const bytes = journalJson(tip.envelope.state);
    return Object.freeze({ bytes, sha256: sha256(bytes), etag: '"' + tip.sha.slice(0, 32) + '"' });
  }

  async function writeSlot(revision, bytes, writeId) {
    await verifyLock();
    const status = await request(base + '/' + revisionKey(revision), { method: 'PUT', body: bytes, headers: {
      'if-none-match': '*', 'content-type': 'application/json', 'content-length': String(bytes.length),
      'x-amz-meta-nelyon-content-sha256': sha256(bytes), 'x-amz-meta-nelyon-write-id': writeId,
    } }, response => response?.status).catch(() => null);
    const conflict = status === 409 || status === 412;
    if (status !== 200 && status !== null && !conflict && status !== 408 && status !== 429
      && !(status >= 500 && status <= 599)) throw INVALID;
    return conflict;
  }

  if (genesisOnly) {
    return async function initializeGenesis() {
      try {
        if (arguments.length !== 0 || bucket !== B2_JOURNAL_BUCKET || sha256(genesisBytes) !== genesisSha256) throw INVALID;
        await verifyLock();
        const count = await countRevisions();
        if (count > 1) throw INVALID;
        const prior = await readSlot(0);
        if (prior ? !prior.bytes.equals(genesisBytes) : count !== 0) throw INVALID;
        if (!prior) await writeSlot(0, genesisBytes, genesisWriteId);

        await verifyLock();
        if (await countRevisions() !== 1) throw INVALID;
        const observed = await readSlot(0);
        if (!observed || !observed.bytes.equals(genesisBytes) || observed.sha !== genesisSha256) throw INVALID;
        return Object.freeze({ bucket, key: revisionKey(0), sha256: observed.sha, revision: 0 });
      } catch { throw failure(INVALID); }
    };
  }
  return Object.freeze({
    async readHead() {
      try { return snapshot(await loadTip()); } catch { throw failure(INVALID); }
    },
    async compareAndSwap(expectedEtag, value) {
      try {
        if (typeof expectedEtag !== 'string' || !/^"[0-9a-f]{32}"$/u.test(expectedEtag)) throw INVALID;
        const state = parseJournalJson(copyBytes(value));
        const tip = await loadTip();
        if (expectedEtag !== snapshot(tip).etag) return null;
        const revision = tip.envelope.revision + 1;
        if (state.revision !== revision || revision >= MAX_JOURNAL_REVISIONS
          || verifyTransition(structuredClone(tip.envelope.state), structuredClone(state)) !== true) throw INVALID;
        const writeId = randomBytes(32).toString('hex');
        const bytes = journalJson({ schemaVersion: 1, revision, previousSha256: tip.sha, state, writeId });
        if (bytes.length > MAX_BYTES) throw INVALID;
        const conflict = await writeSlot(revision, bytes, writeId);
        const observed = await readSlot(revision);
        if (!observed || observed.envelope.previousSha256 !== tip.sha
          || verifyTransition(structuredClone(tip.envelope.state), structuredClone(observed.envelope.state)) !== true) throw INVALID;
        if (!observed.bytes.equals(bytes)) {
          if (conflict) {
            remember(observed);
            return null;
          }
          throw INVALID;
        }
        remember(observed);
        return snapshot(observed);
      } catch { throw failure(INVALID); }
    },
  });
}

function createR2B2ReleaseJournal(options, genesisOnly) {
  try {
    const values = Object.fromEntries(Object.entries(ownData(options)).map(([key, descriptor]) => [key, descriptor.value]));
    const { lockedHistory, ...transportOptions } = values;
    const { accountId, bucket, accessKeyId, secretAccessKey, fetch: transport, timeoutMs } = configuration(transportOptions);
    const signer = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto', retries: 0 });
    const base = `https://${accountId}.r2.cloudflarestorage.com/${bucket}`;
    function request(url, { method, headers = {}, body }, accept) {
      return boundedJournalRequest(timeoutMs, async (signal, checkDeadline) => {
        const signed = await signer.sign(url, { method, headers: { 'accept-encoding': 'identity', ...headers },
          body, signal, redirect: 'error', credentials: 'omit', aws: { allHeaders: true } });
        checkDeadline();
        return transport(signed);
      }, accept);
    }
    return createLockedR2Journal({ bucket, accountId, base, request, history: lockedHistory, genesisOnly });
  } catch {
    throw failure(INVALID);
  }
}

/** Revision-zero initialization is separate from the release store capability. */
export function createR2B2JournalGenesisInitializer(options) {
  return createR2B2ReleaseJournal(options, true);
}

/** Project-scoped conditional journal head, separate from immutable authority objects. */
export function createR2B2ReleaseJournalStore(options) {
  return createR2B2ReleaseJournal(options, false);
}

/** Protected read-only credential probe. It signs exactly one S3 HeadBucket
 * request and exposes no object, list, write, delete, fallback or retry API. */
export function createR2PrivateAuthorityAccessProbe(options) {
  try {
    const { accountId, bucket, accessKeyId, secretAccessKey, fetch: read, timeoutMs } = configuration(options);
    const signer = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto', retries: 0 });
    const endpoint = `https://${accountId}.r2.cloudflarestorage.com/${bucket}`;
    return Object.freeze({ async verify() {
      let timer;
      let body;
      let timedOut = false;
      const abort = new AbortController();
      try {
        const signed = await signer.sign(endpoint, {
          method: 'HEAD', signal: abort.signal, redirect: 'error', credentials: 'omit',
          headers: { 'accept-encoding': 'identity' },
        });
        const request = (async () => await read(signed))();
        request.then(response => {
          if (timedOut) cancelBody(response?.body);
        }, () => {});
        const response = await Promise.race([request, new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            abort.abort();
            reject(INVALID);
          }, timeoutMs);
        })]);
        body = response?.body;
        cancelBody(body);
        body = null;
        if (response?.status !== 200) throw INVALID;
        return Object.freeze({
          schemaVersion: 1,
          result: 'R2_RUNTIME_ACCESS_VERIFIED',
          operation: 'HeadBucket',
          bucket,
          status: 200,
        });
      } catch {
        throw failure(INVALID);
      } finally {
        clearTimeout(timer);
        abort.abort();
        cancelBody(body);
      }
    } });
  } catch {
    throw failure(INVALID);
  }
}

/** Real S3-compatible R2 reader, deliberately unconfigured. All configuration
 * and fetch are injected by a trusted caller. No environment/credential loader,
 * candidate endpoint, list, retry, write or delete API exists. JSON parsing is
 * a separate boundary, after these exact bytes pass SHA-256 verification. */
export function createR2PrivateAuthorityProvider(options) {
  return createR2Provider(options, false);
}

function createR2Provider(options, checkpointArchive) {
  const maxBytes = checkpointArchive ? MAX_CHECKPOINT_ARCHIVE_BYTES : MAX_BYTES;
  try {
    const { accountId, bucket, accessKeyId, secretAccessKey, fetch: read, timeoutMs } = configuration(options);
    const signer = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto', retries: 0 });
    const prefix = `https://${accountId}.r2.cloudflarestorage.com/${bucket}/internal/release-authority/v1/sha256/`;
    const readBySha256 = async (digest, detailed, operationTimeoutMs = timeoutMs) => {
      let timer;
      let reader;
      let body;
      let phase = 'READBACK_HEAD';
      let observedStatus = null;
      const abort = new AbortController();
      if (!Number.isInteger(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > timeoutMs) {
        throw failure(INVALID);
      }
      const expiresAt = performance.now() + operationTimeoutMs;
      const checkDeadline = () => {
        if (abort.signal.aborted || performance.now() >= expiresAt) {
          abort.abort();
          throw INVALID;
        }
      };
      try {
        checkDigest(digest);
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(() => { abort.abort(); reject(TRANSIENT); }, operationTimeoutMs);
        });
        const request = async method => {
          checkDeadline();
          const signed = await signer.sign(`${prefix}${digest}.json`, {
            method, signal: abort.signal, redirect: 'error', credentials: 'omit',
            headers: { 'accept-encoding': 'identity' },
          });
          checkDeadline();
          const response = await read(signed);
          // A transport ignoring AbortSignal may resolve after our deadline.
          // Discard its body and never progress to another request.
          try { checkDeadline(); } catch (reason) { cancelBody(response.body); throw reason; }
          return response;
        };
        const operation = async () => {
          phase = 'READBACK_HEAD';
          const head = await request('HEAD');
          observedStatus = head.status;
          body = head.body;
          checkDeadline();
          const size = contentLength(head, maxBytes);
          phase = 'READBACK_METADATA';
          const verifyMetadata = detailed || checkpointArchive;
          const etag = verifyMetadata ? contentEtag(head) : null;
          const metadata = verifyMetadata ? contentMetadata(head, digest) : null;
          cancelBody(body);
          body = null;
          phase = 'READBACK_GET';
          observedStatus = null;
          const get = await request('GET');
          observedStatus = get.status;
          body = get.body;
          checkDeadline();
          if (contentLength(get, maxBytes) !== size || !body) throw INVALID;
          if (verifyMetadata) {
            phase = 'READBACK_METADATA';
            if (contentEtag(get) !== etag) throw INVALID;
            const getMetadata = contentMetadata(get, digest);
            if (getMetadata.contentType !== metadata.contentType
              || getMetadata.contentSha256 !== metadata.contentSha256
              || getMetadata.writeId !== metadata.writeId) throw INVALID;
          }
          phase = 'READBACK_BYTES';
          reader = body.getReader();
          const bytes = Buffer.alloc(size);
          let received = 0;
          let chunks = 0;
          for (;;) {
            checkDeadline();
            const { done, value } = await reader.read();
            checkDeadline();
            if (done) break;
            // Enforce processing and byte bounds before copying any chunk.
            // Empty chunks cannot make unbounded progress without bytes.
            if (++chunks > MAX_STREAM_CHUNKS || !types.isUint8Array(value) || types.isProxy(value)) throw INVALID;
            const length = byteLength.call(value);
            received += length;
            if (length === 0 || received > size || received > maxBytes) throw INVALID;
            // The intrinsic typed-array copy uses internal slots, without
            // consulting a chunk's length, valueOf, iterator or other getters.
            setBytes.call(bytes, value, received - length);
            if (chunks % 128 === 0) {
              await yieldTurn();
              checkDeadline();
            }
          }
          if (received !== size) throw INVALID;
          phase = 'READBACK_DIGEST';
          if (sha256(bytes) !== digest) throw INVALID;
          checkDeadline();
          return detailed ? Object.freeze({ bytes, etag, metadata }) : bytes;
        };
        // One race for the entire operation: successful reads do not attach
        // additional reactions to a shared pending deadline promise.
        return await Promise.race([operation(), deadline]);
      } catch (reason) {
        if (detailed) {
          if (detailedR2Failures.has(reason)) throw reason;
          throw detailedR2Failure(reason, phase, observedStatus);
        }
        const error = failure(reason);
        if (checkpointArchive) {
          const diagnostic = { phase };
          // A timeout during a response must never be treated as verified absence.
          if (['READBACK_HEAD', 'READBACK_GET'].includes(phase) && Number.isInteger(observedStatus)
            && observedStatus >= 100 && observedStatus <= 599
            && (observedStatus !== 404 || reason === UNAVAILABLE)) diagnostic.httpStatus = observedStatus;
          archiveReadDiagnostics.set(error, Object.freeze(diagnostic));
        }
        throw error;
      } finally {
        clearTimeout(timer);
        abort.abort();
        if (reader) {
          try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* no remote diagnostics */ }
        } else cancelBody(body);
      }
    };
    const provider = Object.freeze({ getBySha256(digest) { return readBySha256(digest, false); } });
    detailedR2Readers.set(provider, (digest, operationTimeoutMs) => readBySha256(digest, true, operationTimeoutMs));
    return provider;
  } catch (reason) { throw failure(reason); }
}

/** Accept only an exact readback receipt issued by this publisher instance. */
export function hasVerifiedR2Publication(publish, receipt, digest, length) {
  return typeof publish === 'function' && verifiedPublications.get(receipt) === publish
    && receipt.sha256 === digest && receipt.byteLength === length;
}

/** Create-only R2 publisher for a reviewed, content-addressed authority object.
 *
 * Publication is deliberately narrower than the read provider: one signed PUT
 * with an If-None-Match precondition, followed by the existing exact HEAD+GET
 * reader. A transport error after dispatch is never retried; exact readback is
 * the only way to resolve that uncertain outcome. There is no list, overwrite,
 * delete, alternate key or endpoint API at this boundary. */
export function createR2PrivateAuthorityPublisher(options) {
  return createR2Publisher(options, false);
}

function createR2Publisher(options, checkpointArchive) {
  try {
    const { accountId, bucket, accessKeyId, secretAccessKey, fetch: write, timeoutMs } = configuration(options);
    const signer = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto', retries: 0 });
    const prefix = `https://${accountId}.r2.cloudflarestorage.com/${bucket}/internal/release-authority/v1/sha256/`;
    const verifier = createR2Provider({
      accountId, bucket, accessKeyId, secretAccessKey, fetch: write, timeoutMs,
    }, checkpointArchive);
    const verifyDetailed = detailedR2Readers.get(verifier);
    if (typeof verifyDetailed !== 'function') throw INVALID;

    const publisher = Object.freeze({ async publishBySha256(digest, value) {
      let timer;
      let diagnostic = Object.freeze({ phase: 'PUT_PREPARATION' });
      const abort = new AbortController();
      try {
        checkDigest(digest);
        const bytes = checkpointArchive ? copyCheckpointBytes(value) : copyBytes(value);
        if (sha256(bytes) !== digest) throw INVALID;

        const signed = await signer.sign(`${prefix}${digest}.json`, {
          method: 'PUT',
          body: bytes,
          signal: abort.signal,
          redirect: 'error',
          credentials: 'omit',
          headers: {
            'accept-encoding': 'identity',
            'content-length': String(bytes.length),
            'content-type': 'application/json',
            'if-none-match': '*',
            'x-amz-meta-nelyon-content-sha256': digest,
            'x-amz-meta-nelyon-write-id': digest,
          },
        });

        diagnostic = Object.freeze({ phase: 'PUT_TRANSPORT' });
        let dispatched = false;
        let timedOut = false;
        const put = (async () => {
          dispatched = true;
          return await write(signed);
        })();
        // If the transport ignores AbortSignal and completes after our timeout,
        // discard its body. Its late status is never allowed to change the
        // already-uncertain outcome or cause another PUT.
        put.then(response => {
          if (timedOut) {
            try { cancelBody(response.body); } catch { /* no remote diagnostics */ }
          }
        }, () => {});

        let disposition;
        try {
          const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              abort.abort();
              reject(UNAVAILABLE);
            }, timeoutMs);
          });
          const response = await Promise.race([put, deadline]);
          clearTimeout(timer);
          timer = undefined;
          cancelBody(response.body);
          if (response.status === 200) disposition = 'CREATED';
          else if (response.status === 412) disposition = 'ALREADY_EXISTS';
          else if ([408, 429].includes(response.status)
            || (response.status >= 500 && response.status <= 599)) disposition = 'UNCERTAIN_WRITE_VERIFIED';
          else {
            diagnostic = Object.freeze({ phase: 'PUT_STATUS', httpStatus: response.status });
            throw INVALID;
          }
        } catch (reason) {
          if (reason === INVALID || !dispatched) throw INVALID;
          diagnostic = Object.freeze({ phase: 'PUT_TRANSPORT' });
          disposition = 'UNCERTAIN_WRITE_VERIFIED';
        } finally {
          clearTimeout(timer);
          abort.abort();
        }

        const readbackDeadline = performance.now() + timeoutMs;
        let verified;
        let lastReadbackDiagnostic = null;
        for (let attempt = 0; attempt < READBACK_DELAYS_MS.length; attempt += 1) {
          const waitMs = READBACK_DELAYS_MS[attempt];
          if (waitMs > 0) {
            const remainingBeforeDelay = readbackDeadline - performance.now();
            if (remainingBeforeDelay <= waitMs) break;
            await delay(waitMs);
          }
          const remaining = Math.ceil(readbackDeadline - performance.now());
          if (remaining < 1) break;
          try {
            verified = await verifyDetailed(digest, Math.min(timeoutMs, remaining));
            break;
          } catch (reason) {
            const detail = detailedR2Failures.get(reason);
            if (!detail) {
              diagnostic = Object.freeze({ phase: 'READBACK_BYTES' });
              throw INVALID;
            }
            lastReadbackDiagnostic = detail.diagnostic;
            diagnostic = detail.diagnostic;
            if (!detail.retryable) throw INVALID;
          }
        }
        if (!verified) {
          diagnostic = Object.freeze({ ...(lastReadbackDiagnostic || { phase: 'READBACK_HEAD' }),
            exhausted: true });
          throw INVALID;
        }
        const { bytes: observed, etag } = verified;
        diagnostic = Object.freeze({ phase: 'READBACK_BYTES' });
        if (observed.length !== bytes.length || !observed.equals(bytes)) throw INVALID;
        const receipt = Object.freeze({
          schemaVersion: 1,
          result: disposition,
          sha256: digest,
          byteLength: bytes.length,
          key: `internal/release-authority/v1/sha256/${digest}.json`,
          etag,
          readback: 'HEAD_GET_EXACT',
        });
        verifiedPublications.set(receipt, publisher.publishBySha256);
        return receipt;
      } catch {
        throw publisherFailure(diagnostic);
      } finally {
        clearTimeout(timer);
        abort.abort();
      }
    } });
    return publisher;
  } catch {
    throw publisherFailure();
  }
}

/** Bounded V2 checkpoint transport. It retains the canonical content-addressed
 * key, conditional PUT, exact metadata, digest and byte readback guarantees. */
export function createR2B2CheckpointArchive(options) {
  return Object.freeze({
    ...createR2Provider(options, true),
    ...createR2Publisher(options, true),
  });
}
