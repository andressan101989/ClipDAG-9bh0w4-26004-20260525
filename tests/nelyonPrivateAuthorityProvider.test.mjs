import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { validateB2JournalTransition } from '../scripts/nelyon-private-authority-issuer.mjs';

const providerModule = await import('../scripts/nelyon-private-authority-provider.mjs').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return {};
});
const memory = (...args) => {
  assert.equal(typeof providerModule.createInMemoryPrivateAuthorityProvider, 'function', 'memory provider exists');
  return providerModule.createInMemoryPrivateAuthorityProvider(...args);
};
const r2 = (...args) => {
  assert.equal(typeof providerModule.createR2PrivateAuthorityProvider, 'function', 'R2 provider exists');
  return providerModule.createR2PrivateAuthorityProvider(...args);
};
const r2Publisher = (...args) => {
  assert.equal(typeof providerModule.createR2PrivateAuthorityPublisher, 'function', 'R2 publisher exists');
  return providerModule.createR2PrivateAuthorityPublisher(...args);
};
const r2AccessProbe = (...args) => {
  assert.equal(typeof providerModule.createR2PrivateAuthorityAccessProbe, 'function', 'R2 access probe exists');
  return providerModule.createR2PrivateAuthorityAccessProbe(...args);
};
const publisherDiagnostic = error => {
  assert.equal(typeof providerModule.readR2PrivateAuthorityPublisherDiagnostic, 'function',
    'R2 publisher diagnostic reader exists');
  return providerModule.readR2PrivateAuthorityPublisherDiagnostic(error);
};
const MARKER = 'SYNTHETIC_PROVIDER_PRIVATE_MARKER';
const BYTES = Buffer.from(`{"synthetic":"${MARKER}"}`);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const SHA = digest(BYTES);
const ETAG = `"${'e'.repeat(32)}"`;
const KEY = `internal/release-authority/v1/sha256/${SHA}.json`;
const LIMIT = 2 * 1024 * 1024;
const config = fetch => ({ accountId: 'a'.repeat(32), bucket: 'synthetic-authority',
  accessKeyId: `synthetic-${MARKER}`, secretAccessKey: MARKER, fetch, timeoutMs: 200 });
function clean(error, code = 'PRIVATE_AUTHORITY_PROVIDER_INVALID') {
  assert.equal(error.code, code);
  assert.equal(Object.hasOwn(error, 'cause'), false);
  for (const output of [String(error), JSON.stringify(error), inspect(error), error.stack]) {
    for (const secret of [MARKER, 'synthetic-authority', 'r2.cloudflarestorage.com', SHA]) {
      assert.equal(output.includes(secret), false);
    }
  }
  return true;
}
const rejected = (operation, code) => assert.rejects(operation, error => clean(error, code));
const response = (bytes = BYTES, length = bytes.length) => new Response(bytes, {
  headers: { 'content-length': String(length) },
});
const publisherHeaders = (etag = ETAG) => ({
  'content-length': String(BYTES.length),
  'content-type': 'application/json',
  etag,
  'x-amz-meta-nelyon-content-sha256': SHA,
  'x-amz-meta-nelyon-write-id': SHA,
});
const publisherHead = (etag = ETAG) => new Response(null, {
  headers: publisherHeaders(etag),
});
const publisherGet = (bytes = BYTES, etag = ETAG) => new Response(bytes, {
  headers: { ...publisherHeaders(etag), 'content-length': String(bytes.length) },
});

test('the release journal requires immutable history before any provider request', () => {
  const options = config(() => assert.fail('missing immutable history must block before network access'));
  for (const open of [providerModule.createR2B2ReleaseJournalStore, providerModule.createR2B2JournalGenesisInitializer]) {
    assert.throws(() => open(options), { code: 'PRIVATE_AUTHORITY_PROVIDER_INVALID' });
  }
});
const JOURNAL_PREFIX = 'internal/release-journal/v2/aewwdlvbwpczqyvkwvvj/production/revisions/';
const revisionKey = revision => JOURNAL_PREFIX + String(revision).padStart(16, '0') + '.json';
function journalCanonicalBytes(value) {
  const sorted = input => Array.isArray(input) ? input.map(sorted)
    : input !== null && typeof input === 'object'
      ? Object.fromEntries(Object.keys(input).sort().map(key => [key, sorted(input[key])])) : input;
  return Buffer.from(JSON.stringify(sorted(value)) + '\n');
}

const genesisState = { schemaVersion: 2, revision: 0, consents: [] };
const genesisEnvelope = {
  schemaVersion: 1, revision: 0, previousSha256: null, state: genesisState, writeId: '0'.repeat(64),
};
const lockedGenesisBytes = journalCanonicalBytes(genesisEnvelope);
const lockedGenesisSha256 = digest(lockedGenesisBytes);

function admittedJournalState(revision, marker = '1') {
  const materialSha256 = marker.repeat(64);
  return { schemaVersion: 2, revision, consents: [{ releaseId: 'nelyon-b2-v2-' + materialSha256,
    materialSha256, status: 'OPEN', reviewerId: '10', approvalSha256: 'f'.repeat(64),
    approvalReference: { runId: '20', environmentId: '30' },
    revocationSha256: null, revocationReference: null, checkpoints: [] }] };
}

function lockedJournalFixture({ seedGenesis = true, verifyRetention = async () => true, beforeWrite,
  verifyTransition = (before, after) => after.revision === before.revision + 1,
  bucket = 'synthetic-authority' } = {}) {
  const entries = new Map();
  const puts = [];
  const gets = [];
  let outcome = 'acknowledged';
  let nextListBody;
  let conflictStatus = 412;
  const etag = bytes => '"' + digest(bytes).slice(0, 32) + '"';
  function setRevision(revision, bytes, writeId) {
    entries.set(revisionKey(revision), { bytes: Buffer.from(bytes), writeId });
  }
  if (seedGenesis) setRevision(0, lockedGenesisBytes, genesisEnvelope.writeId);
  const options = (genesisSha256 = lockedGenesisSha256) => ({
    ...config(async request => {
      const url = new URL(request.url);
      assert.equal(url.hostname, 'a'.repeat(32) + '.r2.cloudflarestorage.com');
      if (url.searchParams.get('list-type') === '2') {
        assert.equal(request.method, 'GET');
        assert.equal(url.pathname.replace(/\/$/u, ''), `/${bucket}`);
        assert.equal(url.searchParams.get('prefix'), JOURNAL_PREFIX);
        assert.equal(url.searchParams.get('encoding-type'), 'url');
        assert.equal(url.searchParams.get('max-keys'), '100');
        const listed = [...entries].sort(([left], [right]) => left.localeCompare(right));
        const xml = '<?xml version="1.0" encoding="UTF-8"?>' +
          '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
          `<Name>${bucket}</Name><Prefix>` + encodeURIComponent(JOURNAL_PREFIX) +
          '</Prefix><KeyCount>' + listed.length + '</KeyCount><MaxKeys>100</MaxKeys>' +
          '<EncodingType>url</EncodingType><IsTruncated>false</IsTruncated>' +
          listed.map(([key, { bytes }]) => '<Contents><Key>' + encodeURIComponent(key) + '</Key>' +
            '<LastModified>2026-12-06T00:00:00.000Z</LastModified><ETag>' + etag(bytes) + '</ETag>' +
            '<Size>' + bytes.length + '</Size><StorageClass>STANDARD</StorageClass></Contents>').join('') +
          '</ListBucketResult>';
        const body = typeof nextListBody === 'function' ? nextListBody(url.searchParams) : nextListBody;
        return new Response(body ?? xml, { headers: { 'content-type': 'application/xml' } });
      }
      assert.ok(url.pathname.startsWith(`/${bucket}/${JOURNAL_PREFIX}`));
      assert.equal(url.search, '');
      const key = url.pathname.slice(`/${bucket}/`.length);
      if (request.method === 'PUT') {
        const bytes = Buffer.from(await request.arrayBuffer());
        const writeId = request.headers.get('x-amz-meta-nelyon-write-id');
        puts.push(key);
        assert.equal(request.headers.get('if-none-match'), '*');
        assert.equal(request.headers.has('if-match'), false);
        assert.equal(request.headers.get('x-amz-meta-nelyon-content-sha256'), digest(bytes));
        assert.equal(request.headers.get('content-type'), 'application/json');
        assert.match(writeId, /^[a-f0-9]{64}$/u);
        if (beforeWrite) await beforeWrite();
        if (entries.has(key)) return new Response(null, { status: conflictStatus });
        if (outcome === 'lost-before-storage') throw new Error('conditional write result unavailable');
        if (outcome === 'ack-without-storage') return new Response(null, { status: 200 });
        if (outcome === 'lost-to-another-writer') {
          const otherWriteId = writeId === 'c'.repeat(64) ? 'd'.repeat(64) : 'c'.repeat(64);
          entries.set(key, { bytes: journalCanonicalBytes({ ...JSON.parse(bytes), writeId: otherWriteId }),
            writeId: otherWriteId });
          throw new Error('another writer committed the same state');
        }
        entries.set(key, { bytes, writeId });
        if (outcome === 'lost-after-storage') throw new Error('conditional write acknowledgement lost');
        return new Response(null, { status: 200 });
      }
      assert.ok(['GET', 'HEAD'].includes(request.method));
      gets.push(key);
      const entry = entries.get(key);
      if (!entry) return new Response(null, { status: 404 });
      return new Response(request.method === 'HEAD' ? null : entry.bytes, { headers: {
        'content-type': 'application/json', 'content-length': String(entry.bytes.length), etag: etag(entry.bytes),
        'x-amz-meta-nelyon-content-sha256': digest(entry.bytes), 'x-amz-meta-nelyon-write-id': entry.writeId,
      } });
    }),
    bucket, timeoutMs: 1000,
    lockedHistory: { genesisSha256, verifyRetention, verifyTransition },
  });
  const makeStore = genesisSha256 => providerModule.createR2B2ReleaseJournalStore(options(genesisSha256));
  const makeInitializer = genesisSha256 => providerModule.createR2B2JournalGenesisInitializer(options(genesisSha256));
  return { makeStore, makeInitializer, entries, puts, gets, setRevision,
    setOutcome: value => { outcome = value; },
    setConflictStatus: value => { conflictStatus = value; },
    setListResponse: body => { nextListBody = body; } };
}

const bootstrapBucket = 'nelyon-b2-release-authority-prod';

test('locked journal bootstrap creates only the pinned genesis and verifies an identical repeat without writing', async () => {
  const fixture = lockedJournalFixture({ bucket: bootstrapBucket, seedGenesis: false });
  const store = fixture.makeStore();
  assert.deepEqual(Object.keys(store).sort(), ['compareAndSwap', 'readHead']);
  const result = await fixture.makeInitializer()();
  assert.deepEqual(result, { bucket: bootstrapBucket, key: revisionKey(0), sha256: lockedGenesisSha256, revision: 0 });
  assert.deepEqual(fixture.puts, [revisionKey(0)]);
  assert.ok(fixture.gets.length >= 2);
  assert.deepEqual(fixture.entries.get(revisionKey(0)), { bytes: lockedGenesisBytes, writeId: genesisEnvelope.writeId });
  assert.deepEqual(await fixture.makeInitializer()(), result);
  assert.deepEqual(fixture.puts, [revisionKey(0)]);
  assert.deepEqual((await fixture.makeStore().readHead()).bytes, journalCanonicalBytes(genesisState));
});

test('locked journal bootstrap rejects other buckets, pins, caller inputs and ineffective retention before writing', async () => {
  const empty = { seedGenesis: false };
  const expectedScope = { bucket: bootstrapBucket, accountId: 'a'.repeat(32), prefix: JOURNAL_PREFIX };
  const wrongBucket = lockedJournalFixture(empty);
  const protectedBucket = lockedJournalFixture({ ...empty, bucket: bootstrapBucket,
    verifyRetention: async () => assert.fail('invalid pin or caller input must stop before verification') });
  const unprotected = lockedJournalFixture({ ...empty, bucket: bootstrapBucket, verifyRetention: async scope => {
    assert.deepEqual(scope, expectedScope);
    return false;
  } });
  let lockChecks = 0;
  const lockChanged = lockedJournalFixture({ ...empty, bucket: bootstrapBucket, verifyRetention: async scope => {
    assert.deepEqual(scope, expectedScope);
    return ++lockChecks === 1;
  } });
  assert.throws(() => providerModule.createR2B2JournalGenesisInitializer(config(async () =>
    assert.fail('initializer must reject legacy storage before contacting the provider'))));
  await rejected(() => wrongBucket.makeInitializer()());
  await rejected(() => protectedBucket.makeInitializer('a'.repeat(64))());
  await rejected(() => protectedBucket.makeInitializer()({ key: revisionKey(1) }));
  await rejected(() => unprotected.makeInitializer()());
  await rejected(() => lockChanged.makeInitializer()());
  assert.equal(lockChecks, 2);
  for (const fixture of [wrongBucket, protectedBucket, unprotected, lockChanged]) assert.deepEqual(fixture.puts, []);
});

test('locked journal bootstrap refuses a divergent genesis, invalid metadata and successor revisions', async () => {
  const differentWriteId = 'd'.repeat(64);
  const differentBytes = journalCanonicalBytes({ ...genesisEnvelope, writeId: differentWriteId });
  const divergent = lockedJournalFixture({ bucket: bootstrapBucket });
  divergent.setRevision(0, differentBytes, differentWriteId);
  const metadata = lockedJournalFixture({ bucket: bootstrapBucket });
  metadata.setRevision(0, lockedGenesisBytes, differentWriteId);
  const successor = lockedJournalFixture({ bucket: bootstrapBucket });
  const orphan = lockedJournalFixture({ bucket: bootstrapBucket, seedGenesis: false });
  const validSuccessor = journalCanonicalBytes({ ...genesisEnvelope, previousSha256: lockedGenesisSha256,
    revision: 1, state: admittedJournalState(1), writeId: differentWriteId });
  for (const fixture of [successor, orphan]) fixture.setRevision(1, validSuccessor, differentWriteId);
  for (const fixture of [divergent, metadata, successor, orphan]) {
    await rejected(() => fixture.makeInitializer()());
    assert.deepEqual(fixture.puts, []);
  }
  assert.deepEqual(divergent.entries.get(revisionKey(0)).bytes, differentBytes);
});

test('locked journal bootstrap reconciles competing cold initializers on one immutable revision', async () => {
  for (const status of [409, 412]) {
    let waiting = 0;
    let release;
    const bothAtPut = new Promise(resolve => { release = resolve; });
    const fixture = lockedJournalFixture({ bucket: bootstrapBucket, seedGenesis: false, beforeWrite: async () => {
      waiting += 1;
      if (waiting === 2) release();
      await bothAtPut;
    } });
    fixture.setConflictStatus(status);
    const [first, second] = await Promise.all([
      fixture.makeInitializer()(), fixture.makeInitializer()(),
    ]);
    assert.deepEqual(first, second);
    assert.equal(first.sha256, lockedGenesisSha256);
    assert.deepEqual(fixture.puts, [revisionKey(0), revisionKey(0)]);
    assert.equal(fixture.entries.size, 1);
    assert.deepEqual(fixture.entries.get(revisionKey(0)).bytes, lockedGenesisBytes);
  }
});

test('locked journal bootstrap resolves uncertain results only by exact readback and never sends a second PUT', async () => {
  const fixture = lockedJournalFixture({ bucket: bootstrapBucket, seedGenesis: false });
  fixture.setOutcome('lost-after-storage');
  const result = await fixture.makeInitializer()();
  assert.equal(result.sha256, lockedGenesisSha256);
  assert.deepEqual(await fixture.makeInitializer()(), result);
  assert.deepEqual(fixture.puts, [revisionKey(0)]);

  for (const outcome of ['lost-before-storage', 'ack-without-storage', 'lost-to-another-writer']) {
    const unconfirmed = lockedJournalFixture({ bucket: bootstrapBucket, seedGenesis: false });
    unconfirmed.setOutcome(outcome);
    await rejected(() => unconfirmed.makeInitializer()());
    assert.deepEqual(unconfirmed.puts, [revisionKey(0)]);
  }
});

test('locked journal bootstrap requires retention on readback after the write and recovers without rewriting', async () => {
  let lockChecks = 0;
  const fixture = lockedJournalFixture({ bucket: bootstrapBucket, seedGenesis: false,
    verifyRetention: async () => ++lockChecks !== 3 });
  await rejected(() => fixture.makeInitializer()());
  assert.deepEqual(fixture.puts, [revisionKey(0)]);
  const verified = await fixture.makeInitializer()();
  assert.equal(verified.sha256, lockedGenesisSha256);
  assert.deepEqual(fixture.puts, [revisionKey(0)]);
});

test('locked journal requires provider retention and the exact pinned genesis', async () => {
  const compliant = lockedJournalFixture();
  const store = compliant.makeStore();
  const head = await store.readHead();
  assert.deepEqual(head.bytes, journalCanonicalBytes(genesisState));
  assert.equal(head.sha256, digest(head.bytes));
  await rejected(() => store.compareAndSwap(null, journalCanonicalBytes(genesisState)));
  await rejected(() => compliant.makeStore('a'.repeat(64)).readHead());
  const missing = lockedJournalFixture({ seedGenesis: false });
  await rejected(() => missing.makeStore().readHead());
  const unlocked = lockedJournalFixture({ verifyRetention: async () => false });
  await rejected(() => unlocked.makeStore().readHead());
  assert.deepEqual([compliant.puts, missing.puts, unlocked.puts], [[], [], []]);
});

test('locked journal verifies indefinite retention on the exact provider prefix', async () => {
  const scope = { accountId: 'a'.repeat(32), bucket: 'synthetic-authority', prefix: JOURNAL_PREFIX };
  const lock = { id: 'test-exact-prefix', enabled: true, prefix: JOURNAL_PREFIX, condition: { type: 'Indefinite' } };
  let rules = [lock];
  let requests = 0;
  const verify = providerModule.createR2B2JournalRetentionVerifier({
    accountId: scope.accountId, bucket: scope.bucket, apiToken: 'fixture-token', timeoutMs: 1000,
    fetch: async request => {
      requests += 1;
      assert.equal(request.url, `https://api.cloudflare.com/client/v4/accounts/${scope.accountId}/r2/buckets/${scope.bucket}/lock`);
      assert.equal(request.redirect, 'error');
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.get('authorization'), 'Bearer fixture-token');
      return Response.json({ success: true, errors: [], messages: [], result: { rules } });
    },
  });
  assert.equal(await verify(scope), true);
  await rejected(() => verify({ ...scope, prefix: 'another-prefix/' }));
  assert.equal(requests, 1);
  for (const possible of [[], [{ ...lock, enabled: false }], [{ ...lock, prefix: '' }],
    [{ ...lock, condition: { type: 'Age', maxAgeSeconds: 604800 } }]]) {
    rules = possible;
    await rejected(() => verify(scope));
  }
  assert.equal(requests, 5);
});

test('locked journal gives an immutable revision slot one conditional winner', async () => {
  const concurrentWrites = Promise.withResolvers();
  let awaitingWrite = 0;
  const fixture = lockedJournalFixture({ beforeWrite: async () => {
    if (++awaitingWrite === 2) concurrentWrites.resolve();
    await concurrentWrites.promise;
  } });
  const first = fixture.makeStore();
  const second = fixture.makeStore();
  const old = await first.readHead();
  const values = ['1', '2'].map(marker => journalCanonicalBytes(admittedJournalState(1, marker)));
  const winners = await Promise.all([first, second].map((store, index) => store.compareAndSwap(old.etag, values[index])));
  assert.equal(winners.filter(value => value !== null).length, 1);
  const winner = winners.findIndex(value => value !== null);
  assert.deepEqual(winners[winner].bytes, values[winner]);
  assert.deepEqual(fixture.puts, [revisionKey(1), revisionKey(1)]);
  const locked = fixture.entries.get(revisionKey(1));
  assert.deepEqual(locked.bytes, journalCanonicalBytes({ schemaVersion: 1, revision: 1,
    previousSha256: lockedGenesisSha256, state: JSON.parse(values[winner]), writeId: locked.writeId }));
  assert.deepEqual((await fixture.makeStore().readHead()).bytes, values[winner]);
  assert.equal(await first.compareAndSwap(old.etag, values[1 - winner]), null);
  assert.equal(fixture.puts.length, 2);
});

test('locked journal reconciles only the same committed writer after an ambiguous reply', async () => {
  const fixture = lockedJournalFixture();
  const first = fixture.makeStore();
  const genesis = await first.readHead();
  const state = journalCanonicalBytes(admittedJournalState(1));
  fixture.setOutcome('lost-after-storage');
  const retained = await first.compareAndSwap(genesis.etag, state);
  assert.deepEqual(retained.bytes, state);
  assert.deepEqual(fixture.puts, [revisionKey(1)]);
  assert.deepEqual((await fixture.makeStore().readHead()).bytes, state);
  assert.ok(fixture.gets.includes(revisionKey(1)));

  fixture.setOutcome('lost-before-storage');
  await rejected(() => first.compareAndSwap(retained.etag, journalCanonicalBytes(admittedJournalState(2))));
  assert.deepEqual(fixture.puts, [revisionKey(1), revisionKey(2)]);
  assert.deepEqual((await fixture.makeStore().readHead()).bytes, state);
});

test('locked journal refuses to attest another writer after an ambiguous PUT', async () => {
  const fixture = lockedJournalFixture();
  const store = fixture.makeStore();
  const genesis = await store.readHead();
  const state = journalCanonicalBytes(admittedJournalState(1));
  fixture.setOutcome('lost-to-another-writer');
  await rejected(() => store.compareAndSwap(genesis.etag, state));
  assert.deepEqual(fixture.puts, [revisionKey(1)]);
  assert.deepEqual((await fixture.makeStore().readHead()).bytes, state);
});

test('locked journal verifies the transition before commitment and on recovery', async () => {
  const fixture = lockedJournalFixture({ verifyTransition: () => false });
  const store = fixture.makeStore();
  const genesis = await store.readHead();
  const state = admittedJournalState(1);
  await rejected(() => store.compareAndSwap(genesis.etag, journalCanonicalBytes(state)));
  assert.deepEqual(fixture.puts, []);
  const invalid = { schemaVersion: 1, revision: 1, previousSha256: lockedGenesisSha256,
    state, writeId: 'e'.repeat(64) };
  fixture.setRevision(1, journalCanonicalBytes(invalid), invalid.writeId);
  await rejected(() => fixture.makeStore().readHead());
});

test('locked journal does not reopen a revoked release at a higher revision', async () => {
  const fixture = lockedJournalFixture({ verifyTransition: validateB2JournalTransition });
  const store = fixture.makeStore();
  const genesis = await store.readHead();
  const admission = admittedJournalState(1);
  const approved = await store.compareAndSwap(genesis.etag, journalCanonicalBytes(admission));
  const revoked = { ...admission, revision: 2, consents: [{ ...admission.consents[0], status: 'REVOKED',
    revocationSha256: 'e'.repeat(64), revocationReference: { runId: '21', environmentId: '30' } }] };
  const frozen = await store.compareAndSwap(approved.etag, journalCanonicalBytes(revoked));
  const reopened = { ...admission, revision: 3 };
  await rejected(() => store.compareAndSwap(frozen.etag, journalCanonicalBytes(reopened)));
  assert.deepEqual(fixture.puts, [revisionKey(1), revisionKey(2)]);
  const forged = { schemaVersion: 1, revision: 3,
    previousSha256: digest(fixture.entries.get(revisionKey(2)).bytes), state: reopened, writeId: 'a'.repeat(64) };
  fixture.setRevision(3, journalCanonicalBytes(forged), forged.writeId);
  await rejected(() => fixture.makeStore().readHead());
});

test('locked journal detects a provider view older than the confirmed revision', async () => {
  const fixture = lockedJournalFixture();
  const store = fixture.makeStore();
  const before = await store.readHead();
  await store.compareAndSwap(before.etag, journalCanonicalBytes(admittedJournalState(1)));
  fixture.entries.delete(revisionKey(1));
  await rejected(() => store.readHead());
});

test('locked journal requires a contiguous chain across list pages and rejects token loops', async () => {
  const fixture = lockedJournalFixture();
  const store = fixture.makeStore();
  const before = await store.readHead();
  const after = await store.compareAndSwap(before.etag, journalCanonicalBytes(admittedJournalState(1)));
  const cursor = 'next+/1=';
  const page = ({ revision, continuation, next }) => '<ListBucketResult>' +
    '<Name>synthetic-authority</Name><Prefix>' + encodeURIComponent(JOURNAL_PREFIX) +
    '</Prefix><KeyCount>1</KeyCount><MaxKeys>100</MaxKeys><EncodingType>url</EncodingType>' +
    '<IsTruncated>' + Boolean(next) + '</IsTruncated>' +
    (continuation ? '<ContinuationToken>' + continuation + '</ContinuationToken>' : '') +
    (next ? '<NextContinuationToken>' + next + '</NextContinuationToken>' : '') +
    '<Contents><Key>' + encodeURIComponent(revisionKey(revision)) + '</Key></Contents></ListBucketResult>';
  fixture.setListResponse(params => params.get('continuation-token') === cursor
    ? page({ revision: 1, continuation: cursor }) : page({ revision: 0, next: cursor }));
  assert.deepEqual((await fixture.makeStore().readHead()).bytes, after.bytes);
  fixture.setListResponse(params => params.get('continuation-token') === cursor
    ? page({ revision: 1, continuation: cursor, next: cursor }) : page({ revision: 0, next: cursor }));
  await rejected(() => fixture.makeStore().readHead());
});

test('locked journal refuses revision gaps, malformed listings and divergent envelopes', async () => {
  const original = { schemaVersion: 1, revision: 1, previousSha256: lockedGenesisSha256,
    state: admittedJournalState(1), writeId: 'b'.repeat(64) };
  for (const [slot, envelope, encode] of [
    [1, { ...original, previousSha256: 'c'.repeat(64) }, journalCanonicalBytes],
    [1, original, value => Buffer.from(' ' + journalCanonicalBytes(value).toString())],
    [1, { ...original, revision: 2 }, journalCanonicalBytes],
    [2, { ...original, revision: 2, state: admittedJournalState(2) }, journalCanonicalBytes],
  ]) {
    const fixture = lockedJournalFixture();
    fixture.setRevision(slot, encode(envelope), envelope.writeId);
    await rejected(() => fixture.makeStore().readHead());
    assert.deepEqual(fixture.puts, []);
  }
  const malformed = lockedJournalFixture();
  malformed.setListResponse('<ListBucketResult><IsTruncated>invalid</IsTruncated>');
  await rejected(() => malformed.makeStore().readHead());
});

function fakeReader(overrides = {}) {
  const calls = [];
  return { calls, fetch: async request => {
    calls.push(request);
    if (request.method === 'HEAD') return overrides.head?.(request) ?? new Response(null, {
      headers: { 'content-length': String(BYTES.length) },
    });
    if (request.method === 'GET') return overrides.get?.(request) ?? response();
    assert.fail('unexpected provider method');
  } };
}

test('memory retrieves exact historical bytes and protects stored copies', async () => {
  const source = Buffer.from(BYTES);
  const older = Buffer.from('{"historical":true}');
  const provider = memory({ [SHA]: source, [digest(older)]: older });
  source.fill(0);
  const first = await provider.getBySha256(SHA);
  assert.deepEqual(first, BYTES);
  first.fill(0);
  assert.deepEqual(await provider.getBySha256(SHA), BYTES);
  assert.deepEqual(await provider.getBySha256(digest(older)), older);
  assert.equal(Object.isFrozen(provider), true);
  assert.deepEqual(Object.keys(provider), ['getBySha256']);
  assert.equal(inspect(provider).includes(MARKER), false);
  assert.equal(JSON.stringify(provider).includes(MARKER), false);
});

test('missing historical version fails without latest fallback', async () => {
  const provider = memory({ [SHA]: BYTES });
  await rejected(() => provider.getBySha256('b'.repeat(64)), 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE');
});

test('digest intake rejects aliases, locators and objects without coercion', async () => {
  let touched = 0;
  const malicious = { toString() { touched++; throw new Error(MARKER); } };
  const fake = fakeReader();
  for (const provider of [memory({ [SHA]: BYTES }), r2(config(fake.fetch))]) {
    for (const value of ['current', '../authority.json', `https://example.invalid/${MARKER}`,
      SHA.toUpperCase(), '', null, 1, malicious, new String(SHA), new Proxy({}, {
        get() { touched++; throw new Error(MARKER); },
      })]) await rejected(() => provider.getBySha256(value));
  }
  assert.equal(touched, 0);
  assert.equal(fake.calls.length, 0);
});

test('memory refuses altered, empty, oversized and unbounded stored versions', () => {
  for (const entries of [{ [SHA]: Buffer.from('altered') }, { [SHA]: Buffer.alloc(0) },
    { [SHA]: Buffer.alloc(LIMIT + 1) }, { current: BYTES },
    Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i.toString(16).padStart(64, '0'), BYTES]))]) {
    assert.throws(() => memory(entries), clean);
  }
});

test('constructors reject Proxy, getters and coercion without invoking them', () => {
  let touched = 0;
  const getter = Object.defineProperty({}, SHA, { enumerable: true, get() { touched++; throw new Error(MARKER); } });
  assert.throws(() => memory(getter), clean);
  const byteGetter = Buffer.from(BYTES);
  Object.defineProperty(byteGetter, 'length', { get() { touched++; throw new Error(MARKER); } });
  assert.throws(() => memory({ [SHA]: byteGetter }), clean);
  for (const create of [memory, r2, r2AccessProbe]) assert.throws(() => create(new Proxy({}, {
    ownKeys() { touched++; throw new Error(MARKER); },
  })), clean);
  const options = config(async () => response());
  Object.defineProperty(options, 'secretAccessKey', { enumerable: true, get() { touched++; throw new Error(MARKER); } });
  assert.throws(() => r2(options), clean);
  assert.throws(() => r2({ ...config(async () => response()), accountId: { toString() { touched++; return MARKER; } } }), clean);
  assert.throws(() => r2({ ...config(async () => response()), endpoint: `https://${MARKER}.invalid` }), clean);
  assert.throws(() => r2({ ...config(async () => response()), fetch: new Proxy(() => {}, {}) }), clean);
  assert.equal(touched, 0);
});

test('R2 access probe performs one signed HeadBucket and returns only sanitized evidence', async () => {
  const calls = [];
  let cancelled = false;
  const probe = r2AccessProbe(config(async request => {
    calls.push(request);
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 200 });
  }));
  const result = await probe.verify();
  assert.deepEqual(result, {
    schemaVersion: 1,
    result: 'R2_RUNTIME_ACCESS_VERIFIED',
    operation: 'HeadBucket',
    bucket: 'synthetic-authority',
    status: 200,
  });
  assert.deepEqual(Object.keys(probe), ['verify']);
  assert.equal(Object.isFrozen(probe), true);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(calls.length, 1);
  const request = calls[0];
  const url = new URL(request.url);
  assert.equal(request.method, 'HEAD');
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname, `${'a'.repeat(32)}.r2.cloudflarestorage.com`);
  assert.equal(url.pathname, '/synthetic-authority');
  assert.equal(url.search, '');
  assert.equal(request.body, null);
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.headers.has('authorization'), true);
  assert.equal(request.headers.has('x-amz-date'), true);
  assert.equal(request.headers.get('x-amz-content-sha256'), 'UNSIGNED-PAYLOAD');
  assert.equal(cancelled, true);
  for (const output of [JSON.stringify(result), inspect(result), inspect(probe)]) {
    for (const secret of [MARKER, 'r2.cloudflarestorage.com', 'authorization']) {
      assert.equal(output.toLowerCase().includes(secret.toLowerCase()), false);
    }
  }
});

test('R2 access probe rejects non-200, transport failure and timeout without fallback or leakage', async () => {
  for (const status of [301, 400, 403, 404, 429, 500, 503]) {
    const calls = [];
    await rejected(() => r2AccessProbe(config(async request => {
      calls.push(request);
      return new Response(MARKER, { status });
    })).verify());
    assert.deepEqual(calls.map(request => request.method), ['HEAD']);
  }
  await rejected(() => r2AccessProbe(config(async () => { throw new Error(MARKER); })).verify());
  let signal;
  await rejected(() => r2AccessProbe({ ...config(request => {
    signal = request.signal;
    return new Promise(() => {});
  }), timeoutMs: 15 }).verify());
  assert.equal(signal.aborted, true);
});

test('R2 performs only signed HEAD then signed GET at digest-derived key', async () => {
  const fake = fakeReader();
  const provider = r2(config(fake.fetch));
  assert.deepEqual(await provider.getBySha256(SHA), BYTES);
  assert.deepEqual(fake.calls.map(request => request.method), ['HEAD', 'GET']);
  for (const request of fake.calls) {
    const url = new URL(request.url);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.hostname, `${'a'.repeat(32)}.r2.cloudflarestorage.com`);
    assert.equal(url.pathname, `/synthetic-authority/internal/release-authority/v1/sha256/${SHA}.json`);
    assert.equal(url.search, '');
    assert.equal(request.headers.has('authorization'), true);
    assert.equal(request.headers.has('x-amz-date'), true);
    assert.equal(request.headers.get('x-amz-content-sha256'), 'UNSIGNED-PAYLOAD');
    assert.equal(request.redirect, 'error');
    assert.equal(request.signal instanceof AbortSignal, true);
  }
  assert.deepEqual(Object.keys(provider), ['getBySha256']);
  assert.equal(inspect(provider).includes(MARKER), false);
});

test('R2 refuses unavailable historical HEAD or GET without fallback', async () => {
  for (const method of ['head', 'get']) {
    const fake = fakeReader({ [method]: () => new Response(MARKER, { status: 404 }) });
    await rejected(() => r2(config(fake.fetch)).getBySha256(SHA), 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE');
    assert.deepEqual(fake.calls.map(request => request.method), method === 'head' ? ['HEAD'] : ['HEAD', 'GET']);
  }
});

test('R2 rejects HEAD status, missing length, malformed length, empty and oversized metadata before GET', async () => {
  for (const head of [() => new Response(MARKER, { status: 403 }),
    () => new Response(null, { status: 206 }), () => new Response(null),
    ...['0', '-1', '1e2', '01', String(LIMIT + 1)].map(length => () => ({ status: 200,
      headers: new Headers({ 'content-length': length }), body: null }))]) {
    const fake = fakeReader({ head });
    await rejected(() => r2(config(fake.fetch)).getBySha256(SHA));
    assert.deepEqual(fake.calls.map(request => request.method), ['HEAD']);
  }
});

test('R2 requires GET length equality and exact digest without trusting ETag', async () => {
  for (const get of [() => new Response(MARKER, { status: 500 }),
    () => new Response(BYTES), () => response(BYTES, BYTES.length + 1),
    () => response(BYTES.subarray(1), BYTES.length), () => response(Buffer.alloc(0), BYTES.length),
    () => new Response(Buffer.alloc(BYTES.length, 65), { headers: {
      'content-length': String(BYTES.length), etag: SHA,
    } })]) {
    const fake = fakeReader({ get });
    await rejected(() => r2(config(fake.fetch)).getBySha256(SHA));
    assert.deepEqual(fake.calls.map(request => request.method), ['HEAD', 'GET']);
  }
});

test('R2 cancels oversized streamed bytes before buffering or parsing', async () => {
  let cancelled = false;
  const fake = fakeReader({ head: () => new Response(null, { headers: { 'content-length': String(LIMIT) } }),
    get: () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.alloc(LIMIT)); controller.enqueue(Buffer.from(MARKER));
    }, cancel() { cancelled = true; } }), { headers: { 'content-length': String(LIMIT) } }) });
  await rejected(() => r2(config(fake.fetch)).getBySha256(SHA));
  assert.equal(cancelled, true);
});

test('R2 accepts the exact 2 MiB limit and returns bytes without parsing JSON', async () => {
  const bytes = Buffer.alloc(LIMIT, 65);
  const fake = fakeReader({ head: () => new Response(null, { headers: { 'content-length': String(LIMIT) } }),
    get: () => response(bytes) });
  assert.deepEqual(await r2(config(fake.fetch)).getBySha256(digest(bytes)), bytes);
});

test('R2 copies stream chunks without invoking byte coercion or accessors', async () => {
  let touched = 0;
  const bytes = new Uint8Array(BYTES);
  Object.defineProperty(bytes, 'valueOf', { get() { touched++; throw new Error(MARKER); } });
  const fake = fakeReader({ get: () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes); controller.close();
  } }), { headers: { 'content-length': String(BYTES.length) } }) });
  assert.deepEqual(await r2(config(fake.fetch)).getBySha256(SHA), BYTES);
  assert.equal(touched, 0);
});

test('R2 rejects an empty-chunk flood with bounded read count and cancels its body', async () => {
  let pulls = 0;
  let cancelled = false;
  const fake = fakeReader({ get: () => new Response(new ReadableStream({ pull(controller) {
    if (++pulls <= 100_000) controller.enqueue(new Uint8Array(0));
    else { controller.enqueue(BYTES); controller.close(); }
  }, cancel() { cancelled = true; } }), { headers: { 'content-length': String(BYTES.length) } }) });
  await rejected(() => r2({ ...config(fake.fetch), timeoutMs: 5000 }).getBySha256(SHA));
  assert.ok(pulls <= 2, 'empty chunks cannot accumulate deadline reactions');
  assert.equal(cancelled, true);
});

test('R2 bounds tiny-chunk processing independently of declared byte length', async () => {
  let pulls = 0;
  let cancelled = false;
  const bytes = Buffer.alloc(100_000, 65);
  const fake = fakeReader({ head: () => new Response(null, { headers: { 'content-length': String(bytes.length) } }),
    get: () => new Response(new ReadableStream({ pull(controller) {
      if (++pulls <= bytes.length) controller.enqueue(Uint8Array.of(65));
      else controller.close();
    }, cancel() { cancelled = true; } }), { headers: { 'content-length': String(bytes.length) } }) });
  await rejected(() => r2({ ...config(fake.fetch), timeoutMs: 5000 }).getBySha256(digest(bytes)));
  assert.ok(pulls <= 20_000, 'tiny chunks have a finite resource budget');
  assert.equal(cancelled, true);
});

test('R2 enforces absolute timeout when immediate stream reads starve timers', async () => {
  let cancelled = false;
  let pulls = 0;
  const bytes = Buffer.alloc(64, 65);
  const fake = fakeReader({ head: () => new Response(null, { headers: { 'content-length': '64' } }),
    get: () => new Response(new ReadableStream({ pull(controller) {
      if (++pulls > bytes.length) { controller.close(); return; }
      const until = performance.now() + 3;
      while (performance.now() < until) { /* immediate reads keep timers from running */ }
      controller.enqueue(Uint8Array.of(65));
    }, cancel() { cancelled = true; } }), { headers: { 'content-length': '64' } }) });
  await rejected(() => r2({ ...config(fake.fetch), timeoutMs: 60 }).getBySha256(digest(bytes)));
  assert.ok(pulls < 64, 'deadline must interrupt before the finite stream ends');
  assert.equal(cancelled, true);
});

test('R2 aborts stalled fetches and streams and sanitizes provider failures', async () => {
  let signal;
  const stalled = request => { signal = request.signal; return new Promise(() => {}); };
  // Leave enough time for real SigV4 setup so this case exercises an in-flight
  // transport. Short absolute-deadline behavior is covered independently below.
  await rejected(() => r2({ ...config(stalled), timeoutMs: 1000 }).getBySha256(SHA));
  assert.equal(signal.aborted, true);
  let cancelled = false;
  const fake = fakeReader({ get: () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { headers: { 'content-length': String(BYTES.length) } }) });
  await rejected(() => r2({ ...config(fake.fetch), timeoutMs: 1000 }).getBySha256(SHA));
  assert.equal(cancelled, true);
  await rejected(() => r2(config(async () => { throw new Error(MARKER); })).getBySha256(SHA));
  const broken = fakeReader({ get: () => new Response(new ReadableStream({ start(controller) {
    controller.error(new Error(MARKER));
  } }), { headers: { 'content-length': String(BYTES.length) } }) });
  await rejected(() => r2(config(broken.fetch)).getBySha256(SHA));
});

test('late HEAD response after timeout is cancelled and cannot trigger GET', async () => {
  let finish;
  let cancelled = false;
  const calls = [];
  const provider = r2({ ...config(request => {
    calls.push(request.method);
    return new Promise(resolve => { finish = resolve; });
  }), timeoutMs: 15 });
  await rejected(() => provider.getBySha256(SHA));
  finish(new Response(new ReadableStream({ cancel() { cancelled = true; } }), {
    headers: { 'content-length': String(BYTES.length) },
  }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.deepEqual(calls, ['HEAD']);
});

test('R2 publisher performs one conditional PUT and exact readback at the digest key', async () => {
  const calls = [];
  let cancelled = false;
  const fetch = async request => {
    calls.push(request);
    if (request.method === 'PUT') return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 200 });
    if (request.method === 'HEAD') return publisherHead();
    if (request.method === 'GET') return publisherGet();
    assert.fail('unexpected publisher method');
  };
  const publisher = r2Publisher(config(fetch));
  const result = await publisher.publishBySha256(SHA, BYTES);
  assert.deepEqual(result, { schemaVersion: 1, result: 'CREATED', sha256: SHA, byteLength: BYTES.length,
    key: KEY, etag: ETAG, readback: 'HEAD_GET_EXACT' });
  const confirms = providerModule.hasVerifiedR2Publication;
  assert.equal(confirms(publisher.publishBySha256, result, SHA, BYTES.length), true);
  assert.equal(confirms(publisher.publishBySha256, { ...result }, SHA, BYTES.length), false);
  assert.equal(confirms(r2Publisher(config(fetch)).publishBySha256, result, SHA, BYTES.length), false);
  assert.equal(confirms(publisher.publishBySha256, result, '0'.repeat(64), BYTES.length), false);
  assert.equal(confirms(publisher.publishBySha256, result, SHA, BYTES.length + 1), false);
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'GET']);
  assert.equal(cancelled, true);
  const put = calls[0];
  assert.equal(new URL(put.url).pathname,
    `/synthetic-authority/internal/release-authority/v1/sha256/${SHA}.json`);
  assert.equal(put.headers.get('if-none-match'), '*');
  assert.equal(put.headers.get('content-type'), 'application/json');
  assert.equal(put.headers.get('content-length'), String(BYTES.length));
  assert.equal(put.headers.get('x-amz-meta-nelyon-content-sha256'), SHA);
  assert.equal(put.headers.get('x-amz-meta-nelyon-write-id'), SHA);
  assert.deepEqual(Buffer.from(await put.arrayBuffer()), BYTES);
  assert.deepEqual(Object.keys(r2Publisher(config(fetch))), ['publishBySha256']);
});

test('R2 publisher accepts 412 only after exact existing-byte readback', async () => {
  const calls = [];
  const fetch = async request => {
    calls.push(request);
    if (request.method === 'PUT') return new Response(MARKER, { status: 412 });
    if (request.method === 'HEAD') return publisherHead();
    if (request.method === 'GET') return publisherGet();
    assert.fail('unexpected publisher method');
  };
  assert.deepEqual(await r2Publisher(config(fetch)).publishBySha256(SHA, BYTES), {
    schemaVersion: 1, result: 'ALREADY_EXISTS', sha256: SHA, byteLength: BYTES.length,
    key: KEY, etag: ETAG, readback: 'HEAD_GET_EXACT',
  });
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'GET']);
});

test('R2 publisher resolves uncertain PUT transport only by exact readback without retry', async () => {
  const calls = [];
  const fetch = async request => {
    calls.push(request);
    if (request.method === 'PUT') throw new Error(MARKER);
    if (request.method === 'HEAD') return publisherHead();
    if (request.method === 'GET') return publisherGet();
    assert.fail('unexpected publisher method');
  };
  assert.deepEqual(await r2Publisher(config(fetch)).publishBySha256(SHA, BYTES), {
    schemaVersion: 1, result: 'UNCERTAIN_WRITE_VERIFIED', sha256: SHA, byteLength: BYTES.length,
    key: KEY, etag: ETAG, readback: 'HEAD_GET_EXACT',
  });
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'GET']);
});

test('R2 publisher resolves a timed-out PUT only by exact readback and cancels a late body', async () => {
  const calls = [];
  let finishPut;
  let cancelled = false;
  const fetch = request => {
    calls.push(request);
    if (request.method === 'PUT') {
      return new Promise(resolve => {
        finishPut = () => resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 200 }));
      });
    }
    if (request.method === 'HEAD') return Promise.resolve(publisherHead());
    if (request.method === 'GET') return Promise.resolve(publisherGet());
    assert.fail('unexpected publisher method');
  };
  assert.deepEqual(await r2Publisher({ ...config(fetch), timeoutMs: 15 }).publishBySha256(SHA, BYTES), {
    schemaVersion: 1, result: 'UNCERTAIN_WRITE_VERIFIED', sha256: SHA, byteLength: BYTES.length,
    key: KEY, etag: ETAG, readback: 'HEAD_GET_EXACT',
  });
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'GET']);
  finishPut();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, true);
});

test('R2 publisher reconciles ambiguous HTTP status and delayed visibility without a second PUT', async () => {
  const calls = [];
  let headAttempts = 0;
  const fetch = async request => {
    calls.push(request);
    if (request.method === 'PUT') return new Response(null, { status: 503 });
    if (request.method === 'HEAD' && ++headAttempts === 1) return new Response(null, { status: 404 });
    if (request.method === 'HEAD') return publisherHead();
    if (request.method === 'GET') return publisherGet();
    assert.fail('unexpected publisher method');
  };
  assert.deepEqual(await r2Publisher({ ...config(fetch), timeoutMs: 500 }).publishBySha256(SHA, BYTES), {
    schemaVersion: 1, result: 'UNCERTAIN_WRITE_VERIFIED', sha256: SHA, byteLength: BYTES.length,
    key: KEY, etag: ETAG, readback: 'HEAD_GET_EXACT',
  });
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'HEAD', 'GET']);
  assert.equal(calls.filter(request => request.method === 'PUT').length, 1);
});

test('R2 publisher bounds failed readback retries and never repeats an ambiguous PUT', async () => {
  const calls = [];
  await rejected(() => r2Publisher({ ...config(async request => {
    calls.push(request);
    if (request.method === 'PUT') throw new Error(MARKER);
    return new Response(null, { status: 404 });
  }), timeoutMs: 500 }).publishBySha256(SHA, BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.equal(calls.filter(request => request.method === 'PUT').length, 1);
  assert.equal(calls.filter(request => request.method === 'HEAD').length, 3);
  assert.equal(calls.filter(request => request.method === 'GET').length, 0);
});

test('R2 publisher requires exact content type and stable digest metadata on readback', async () => {
  const variants = [
    { 'content-type': 'application/octet-stream' },
    { 'x-amz-meta-nelyon-content-sha256': '0'.repeat(64) },
    { 'x-amz-meta-nelyon-write-id': '0'.repeat(64) },
  ];
  for (const override of variants) {
    const calls = [];
    await rejected(() => r2Publisher(config(async request => {
      calls.push(request);
      if (request.method === 'PUT') return new Response(null, { status: 200 });
      if (request.method === 'HEAD') return new Response(null, { headers: { ...publisherHeaders(), ...override } });
      return publisherGet();
    })).publishBySha256(SHA, BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
    assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD']);
  }
});

test('R2 publisher fails closed on wrong digest, non-precondition status or readback mismatch', async () => {
  let calls = [];
  await rejected(() => r2Publisher(config(async request => { calls.push(request); return new Response(null, { status: 403 }); }))
    .publishBySha256(SHA, BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.deepEqual(calls.map(request => request.method), ['PUT']);
  calls = [];
  await rejected(() => r2Publisher(config(async request => {
    calls.push(request);
    if (request.method === 'PUT') return new Response(null, { status: 200 });
    if (request.method === 'HEAD') return publisherHead();
    return publisherGet(Buffer.alloc(BYTES.length, 65));
  })).publishBySha256(SHA, BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'GET']);
  calls = [];
  await rejected(() => r2Publisher(config(async request => {
    calls.push(request);
    if (request.method === 'PUT') return new Response(null, { status: 200 });
    if (request.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(BYTES.length) } });
    return publisherGet();
  })).publishBySha256(SHA, BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD']);
  calls = [];
  await rejected(() => r2Publisher(config(async request => {
    calls.push(request);
    if (request.method === 'PUT') return new Response(null, { status: 200 });
    if (request.method === 'HEAD') return publisherHead();
    return publisherGet(BYTES, `"${'f'.repeat(32)}"`);
  })).publishBySha256(SHA, BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.deepEqual(calls.map(request => request.method), ['PUT', 'HEAD', 'GET']);
  calls = [];
  await rejected(() => r2Publisher(config(async request => { calls.push(request); return response(); }))
    .publishBySha256('0'.repeat(64), BYTES), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.equal(calls.length, 0);
});

test('R2 publisher exposes only non-forgeable sanitized failure subphases', async () => {
  let statusFailure;
  await assert.rejects(() => r2Publisher(config(async () => new Response(MARKER, { status: 403 })))
    .publishBySha256(SHA, BYTES), error => {
      statusFailure = error;
      return clean(error, 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
    });
  assert.deepEqual(publisherDiagnostic(statusFailure), Object.freeze({
    phase: 'PUT_STATUS',
    httpStatus: 403,
  }));

  let metadataFailure;
  await assert.rejects(() => r2Publisher(config(async request => {
    if (request.method === 'PUT') return new Response(null, { status: 200 });
    if (request.method === 'HEAD') return new Response(null, { headers: {
      ...publisherHeaders(),
      'x-amz-meta-nelyon-write-id': '0'.repeat(64),
    } });
    assert.fail('metadata failure must stop before GET');
  })).publishBySha256(SHA, BYTES), error => {
    metadataFailure = error;
    return clean(error, 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  });
  assert.deepEqual(publisherDiagnostic(metadataFailure), Object.freeze({
    phase: 'READBACK_METADATA',
  }));

  let exhaustedFailure;
  await assert.rejects(() => r2Publisher({ ...config(async request => {
    if (request.method === 'PUT') throw new Error(MARKER);
    return new Response(null, { status: 404 });
  }), timeoutMs: 500 }).publishBySha256(SHA, BYTES), error => {
    exhaustedFailure = error;
    return clean(error, 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  });
  assert.deepEqual(publisherDiagnostic(exhaustedFailure), Object.freeze({
    phase: 'READBACK_HEAD',
    httpStatus: 404,
    exhausted: true,
  }));

  const forged = new Error('Private authority publisher rejected');
  Object.defineProperty(forged, 'diagnostic', {
    value: { phase: 'PUT_STATUS', httpStatus: 403 },
    enumerable: true,
  });
  assert.equal(publisherDiagnostic(forged), undefined);
  for (const diagnostic of [publisherDiagnostic(statusFailure), publisherDiagnostic(metadataFailure),
    publisherDiagnostic(exhaustedFailure)]) {
    assert.equal(Object.isFrozen(diagnostic), true);
    assert.doesNotMatch(JSON.stringify(diagnostic), /SYNTHETIC|synthetic-authority|cloudflarestorage|sha256/iu);
  }
});

test('V2 checkpoint archive publishes a large exact checkpoint through the existing digest key', async () => {
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 1, 65);
  const sha = digest(bytes);
  const calls = [];
  const headers = { ...publisherHeaders(), 'content-length': String(bytes.length),
    'x-amz-meta-nelyon-content-sha256': sha, 'x-amz-meta-nelyon-write-id': sha };
  const fetch = async request => {
    calls.push(request.method);
    assert.equal(new URL(request.url).pathname,
      '/synthetic-authority/internal/release-authority/v1/sha256/' + sha + '.json');
    if (request.method === 'PUT') {
      assert.equal(request.headers.get('if-none-match'), '*');
      for (const [key, value] of Object.entries(headers)) {
        if (key !== 'etag') assert.equal(request.headers.get(key), value);
      }
      assert.deepEqual(Buffer.from(await request.arrayBuffer()), bytes);
      return new Response(null, { status: 200 });
    }
    if (request.method === 'HEAD') return new Response(null, { headers });
    if (request.method === 'GET') return new Response(bytes, { headers });
    assert.fail('unexpected archive method');
  };
  const options = { ...config(fetch), timeoutMs: 5000 };
  await rejected(() => r2Publisher(options).publishBySha256(sha, bytes), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  assert.deepEqual(calls, []);
  const archive = providerModule.createR2B2CheckpointArchive(options);
  const receipt = await archive.publishBySha256(sha, bytes);
  assert.deepEqual(receipt, {
    schemaVersion: 1, result: 'CREATED', sha256: sha, byteLength: bytes.length,
    key: 'internal/release-authority/v1/sha256/' + sha + '.json', etag: ETAG, readback: 'HEAD_GET_EXACT',
  });
  assert.equal(providerModule.hasVerifiedR2Publication(archive.publishBySha256, receipt, sha, bytes.length), true);
  assert.deepEqual(calls, ['PUT', 'HEAD', 'GET']);
  await rejected(() => r2(options).getBySha256(sha));
  assert.deepEqual(calls, ['PUT', 'HEAD', 'GET', 'HEAD']);
  assert.deepEqual(await archive.getBySha256(sha), bytes);
  assert.deepEqual(calls, ['PUT', 'HEAD', 'GET', 'HEAD', 'HEAD', 'GET']);
});

test('V2 checkpoint archive is bounded and rejects unsafe byte inputs before transport', async () => {
  const calls = [];
  const archive = providerModule.createR2B2CheckpointArchive(config(async request => {
    calls.push(request.method);
    return new Response(null, { headers: { 'content-length': String(32 * 1024 * 1024 + 1) } });
  }));
  const oversized = Buffer.alloc(32 * 1024 * 1024 + 1);
  let touched = 0;
  const shadowed = Buffer.from(BYTES);
  Object.defineProperty(shadowed, 'length', { get() { touched++; throw new Error(MARKER); } });
  const proxy = new Proxy(Buffer.from(BYTES), { get() { touched++; throw new Error(MARKER); } });
  for (const bytes of [oversized, shadowed, proxy, Buffer.alloc(0), new Uint8Array(new SharedArrayBuffer(16))]) {
    await rejected(() => archive.publishBySha256(SHA, bytes), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
  }
  assert.equal(touched, 0);
  assert.deepEqual(calls, []);
  await rejected(() => archive.getBySha256(SHA));
  assert.deepEqual(calls, ['HEAD']);
});

test('V2 checkpoint archive reconciles a large ambiguous PUT without overwrite or metadata relaxation', async () => {
  const bytes = Buffer.alloc(LIMIT + 1, 65);
  const sha = digest(bytes);
  const headers = { ...publisherHeaders(), 'content-length': String(bytes.length),
    'x-amz-meta-nelyon-content-sha256': sha, 'x-amz-meta-nelyon-write-id': sha };
  for (const divergence of [null, 'metadata', 'bytes', 'length', 'etag']) {
    const calls = [];
    const archive = providerModule.createR2B2CheckpointArchive({ ...config(async request => {
      calls.push(request.method);
      if (request.method === 'PUT') {
        assert.equal(request.headers.get('if-none-match'), '*');
        throw new Error(MARKER);
      }
      if (request.method === 'HEAD') {
        return new Response(null, { headers: divergence === 'metadata'
          ? { ...headers, 'x-amz-meta-nelyon-write-id': '0'.repeat(64) } : headers });
      }
      const getHeaders = divergence === 'length' ? { ...headers, 'content-length': String(bytes.length + 1) }
        : divergence === 'etag' ? { ...headers, etag: '"' + 'f'.repeat(32) + '"' } : headers;
      return new Response(divergence === 'bytes' ? Buffer.alloc(bytes.length, 66) : bytes, { headers: getHeaders });
    }), timeoutMs: 5000 });
    if (divergence === null) {
      const receipt = await archive.publishBySha256(sha, bytes);
      assert.equal(receipt.result, 'UNCERTAIN_WRITE_VERIFIED');
      assert.equal(providerModule.hasVerifiedR2Publication(archive.publishBySha256, receipt, sha, bytes.length), true);
    } else {
      await rejected(() => archive.publishBySha256(sha, bytes), 'PRIVATE_AUTHORITY_PUBLISHER_INVALID');
    }
    assert.deepEqual(calls, divergence === 'metadata' ? ['PUT', 'HEAD'] : ['PUT', 'HEAD', 'GET']);
  }
});

test('V2 archive distinguishes exact HEAD absence from GET absence and transport failure', async () => {
  for (const [absence, expected, code] of [
    ['HEAD', { phase: 'READBACK_HEAD', httpStatus: 404 }, 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE'],
    ['GET', { phase: 'READBACK_GET', httpStatus: 404 }, 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE'],
    ['transport', { phase: 'READBACK_HEAD' }, 'PRIVATE_AUTHORITY_PROVIDER_INVALID'],
  ]) {
    const calls = [];
    const archive = providerModule.createR2B2CheckpointArchive(config(async request => {
      calls.push(request.method);
      if (absence === 'transport') throw new Error(MARKER);
      if (request.method === absence) return new Response(null, { status: 404 });
      if (request.method === 'HEAD') return publisherHead();
      assert.fail('unexpected request');
    }));
    await assert.rejects(() => archive.getBySha256(SHA), error => {
      assert.deepEqual(providerModule.readR2PrivateAuthorityReadDiagnostic(error), expected);
      return clean(error, code);
    });
    assert.deepEqual(calls, absence === 'GET' ? ['HEAD', 'GET'] : ['HEAD']);
  }
  assert.equal(providerModule.readR2PrivateAuthorityReadDiagnostic(
    { phase: 'READBACK_HEAD', httpStatus: 404 }), undefined);
});

test('V2 checkpoint archive accepts its exact byte ceiling and rejects a streamed overrun', async () => {
  const bytes = Buffer.alloc(32 * 1024 * 1024, 65);
  const sha = digest(bytes);
  const headers = { ...publisherHeaders(), 'content-length': String(bytes.length),
    'x-amz-meta-nelyon-content-sha256': sha, 'x-amz-meta-nelyon-write-id': sha };
  let overrun = false;
  let cancelled = false;
  const archive = providerModule.createR2B2CheckpointArchive({ ...config(async request => {
    if (request.method === 'HEAD') return new Response(null, { headers });
    assert.equal(request.method, 'GET');
    if (!overrun) return new Response(bytes, { headers });
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(bytes);
      controller.enqueue(Uint8Array.of(65));
    }, cancel() { cancelled = true; } }), { headers });
  }), timeoutMs: 5000 });
  assert.equal((await archive.getBySha256(sha)).equals(bytes), true);
  overrun = true;
  await rejected(() => archive.getBySha256(sha));
  assert.equal(cancelled, true);
});

test('V2 checkpoint archive never treats a HEAD timeout as confirmed absence', async () => {
  const archive = providerModule.createR2B2CheckpointArchive({ ...config(() => new Promise(() => {})),
    timeoutMs: 100 });
  await assert.rejects(() => archive.getBySha256(SHA), error => {
    assert.equal(error.code, 'PRIVATE_AUTHORITY_PROVIDER_INVALID');
    assert.deepEqual(providerModule.readR2PrivateAuthorityReadDiagnostic(error), { phase: 'READBACK_HEAD' });
    return true;
  });
});
