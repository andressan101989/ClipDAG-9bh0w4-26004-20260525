import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import { createProtectedB2JournalStore } from '../../scripts/nelyon-private-authority-cli.mjs';

export const B2_LOCKED_JOURNAL_PREFIX =
  'internal/release-journal/v2/aewwdlvbwpczqyvkwvvj/production/revisions/';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const revisionKey = revision => B2_LOCKED_JOURNAL_PREFIX + String(revision).padStart(16, '0') + '.json';

function canonicalBytes(value) {
  const sorted = input => Array.isArray(input) ? input.map(sorted)
    : input !== null && typeof input === 'object'
      ? Object.fromEntries(Object.keys(input).sort().map(key => [key, sorted(input[key])])) : input;
  return Buffer.from(`${JSON.stringify(sorted(value))}\n`);
}

const genesisState = { schemaVersion: 2, revision: 0, consents: [] };
const genesisEnvelope = { schemaVersion: 1, revision: 0, previousSha256: null,
  state: genesisState, writeId: '0'.repeat(64) };
const genesisBytes = canonicalBytes(genesisEnvelope);
export const B2_LOCKED_JOURNAL_GENESIS_SHA256 = sha256(genesisBytes);

function jsonResponse(value, status = 200) {
  const bytes = Buffer.from(JSON.stringify(value));
  return new Response(bytes, { status, headers: { 'content-type': 'application/json',
    'content-length': String(bytes.length) } });
}

/** Exact protected-journal transport with an in-memory R2/S3 provider and a
 * separately controllable Cloudflare indefinite-lock endpoint. It never makes
 * a provider or production network request. */
export function createLockedB2JournalTransport() {
  const entries = new Map([[revisionKey(0), { bytes: genesisBytes, writeId: genesisEnvelope.writeId }]]);
  const puts = [];
  const lockReads = [];
  let lockAvailable = true;
  const environment = Object.freeze({
    NELYON_PRIVATE_AUTHORITY_R2_ACCOUNT_ID: 'a'.repeat(32),
    NELYON_PRIVATE_AUTHORITY_R2_BUCKET: 'nelyon-b2-release-authority-prod',
    NELYON_PRIVATE_AUTHORITY_R2_ACCESS_KEY_ID: 'fixture-key',
    NELYON_PRIVATE_AUTHORITY_R2_SECRET_ACCESS_KEY: 'fixture-secret',
    NELYON_RELEASE_JOURNAL_GENESIS_SHA256: B2_LOCKED_JOURNAL_GENESIS_SHA256,
    NELYON_RELEASE_JOURNAL_LOCK_READ_TOKEN: 'fixture-lock-read',
  });
  const etag = bytes => `"${sha256(bytes).slice(0, 32)}"`;
  const fetchImpl = async request => {
    const url = new URL(request.url);
    if (url.hostname === 'api.cloudflare.com') {
      assert.equal(request.method, 'GET');
      assert.equal(url.pathname,
        `/client/v4/accounts/${environment.NELYON_PRIVATE_AUTHORITY_R2_ACCOUNT_ID}/r2/buckets/${environment.NELYON_PRIVATE_AUTHORITY_R2_BUCKET}/lock`);
      lockReads.push(url.pathname);
      if (!lockAvailable) {
        return jsonResponse({ success: false, errors: [{ code: 10_001, message: 'fixture lock unavailable' }] });
      }
      return jsonResponse({ success: true, errors: [], result: { rules: [{ id: 'fixture-indefinite-lock', enabled: true,
        prefix: B2_LOCKED_JOURNAL_PREFIX, condition: { type: 'Indefinite' } }] } });
    }
    assert.equal(url.hostname, `${environment.NELYON_PRIVATE_AUTHORITY_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    const bucketPath = `/${environment.NELYON_PRIVATE_AUTHORITY_R2_BUCKET}`;
    if (url.searchParams.get('list-type') === '2') {
      assert.equal(request.method, 'GET');
      assert.equal(url.pathname.replace(/\/$/u, ''), bucketPath);
      assert.equal(url.searchParams.get('prefix'), B2_LOCKED_JOURNAL_PREFIX);
      assert.equal(url.searchParams.get('encoding-type'), 'url');
      assert.equal(url.searchParams.get('max-keys'), '100');
      const listed = [...entries].sort(([left], [right]) => left.localeCompare(right));
      const xml = '<?xml version="1.0" encoding="UTF-8"?>' +
        '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
        `<Name>${environment.NELYON_PRIVATE_AUTHORITY_R2_BUCKET}</Name>` +
        `<Prefix>${encodeURIComponent(B2_LOCKED_JOURNAL_PREFIX)}</Prefix>` +
        `<KeyCount>${listed.length}</KeyCount><MaxKeys>100</MaxKeys>` +
        '<EncodingType>url</EncodingType><IsTruncated>false</IsTruncated>' +
        listed.map(([key, { bytes }]) => `<Contents><Key>${encodeURIComponent(key)}</Key>` +
          `<LastModified>2026-12-06T00:00:00.000Z</LastModified><ETag>${etag(bytes)}</ETag>` +
          `<Size>${bytes.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('') +
        '</ListBucketResult>';
      return new Response(xml, { headers: { 'content-type': 'application/xml' } });
    }
    assert.ok(url.pathname.startsWith(`${bucketPath}/${B2_LOCKED_JOURNAL_PREFIX}`));
    assert.equal(url.search, '');
    const key = url.pathname.slice(`${bucketPath}/`.length);
    if (request.method === 'PUT') {
      const bytes = Buffer.from(await request.arrayBuffer());
      const writeId = request.headers.get('x-amz-meta-nelyon-write-id');
      assert.equal(request.headers.get('if-none-match'), '*');
      assert.equal(request.headers.has('if-match'), false);
      assert.equal(request.headers.get('x-amz-meta-nelyon-content-sha256'), sha256(bytes));
      assert.equal(request.headers.get('content-type'), 'application/json');
      assert.match(writeId, /^[a-f0-9]{64}$/u);
      puts.push(key);
      if (entries.has(key)) return new Response(null, { status: 412 });
      entries.set(key, { bytes, writeId });
      return new Response(null, { status: 200 });
    }
    assert.ok(['GET', 'HEAD'].includes(request.method));
    const entry = entries.get(key);
    if (!entry) return new Response(null, { status: 404 });
    return new Response(request.method === 'HEAD' ? null : entry.bytes, { headers: {
      'content-type': 'application/json', 'content-length': String(entry.bytes.length), etag: etag(entry.bytes),
      'x-amz-meta-nelyon-content-sha256': sha256(entry.bytes),
      'x-amz-meta-nelyon-write-id': entry.writeId,
    } });
  };
  return Object.freeze({
    entries,
    puts,
    lockReads,
    makeStore: () => createProtectedB2JournalStore({ environment, fetchImpl }),
    setLockAvailable: value => {
      assert.equal(typeof value, 'boolean');
      lockAvailable = value;
    },
  });
}
