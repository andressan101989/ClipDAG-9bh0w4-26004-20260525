import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const signUrl = 'https://signed.example.test/object?signature=private-signed-value';
const sourceEtag = 'a'.repeat(32);
const responseEtag = 'b'.repeat(32);
const bytes = new Uint8Array([1, 2, 3]);

function fixture({ respond = () => new Response(bytes, {
  headers: { 'Content-Type': 'image/png', 'Content-Length': '3', ETag: '"' + responseEtag + '"' },
}), sign, environment = () => 'test-only', timeoutSignal, loggerThrows = false } = {}) {
  const signed = [], requests = [], timeouts = [], diagnostics = [];
  class GetObjectCommand { constructor(input) { this.input = input; } }
  class PutObjectCommand { constructor(input) { this.input = input; } }
  class S3Client {
    send() { assert.fail('scheduler signed fetch must not use AWS direct transport'); }
  }
  const sdk = { S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand: class {}, DeleteObjectCommand: class {} };
  const imports = {
    'npm:@aws-sdk/client-s3@3.637.0': sdk,
    'npm:@aws-sdk/s3-request-presigner@3.637.0': {
      async getSignedUrl(client, command, options) {
        assert.ok(client instanceof S3Client);
        signed.push({ command, options });
        return sign ? sign(command, options) : signUrl;
      },
    },
  };
  const source = readFileSync(new URL('../supabase/functions/_shared/r2.ts', import.meta.url), 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  vm.runInNewContext(javascript, {
    exports: api, require(name) { assert.ok(name in imports, name); return imports[name]; },
    Deno: { env: { get: environment } }, Uint8Array, AbortController, AbortSignal: {
      timeout(ms) { timeouts.push(ms); return timeoutSignal ?? AbortSignal.timeout(ms); },
      any(signals) { return AbortSignal.any(signals); },
    },
    Request, Response, Headers, URL, console: { warn(...args) { if (loggerThrows) throw new Error("unexpected logger failure"); diagnostics.push(args); } },
    async fetch(url, init) {
      requests.push({ url, init });
      return respond(url, init);
    },
  });
  return { api, signed, requests, timeouts, diagnostics };
}

function responseWithPrivateError(status) {
  const evidence = { cancelled: 0, pulls: 0 };
  const body = new ReadableStream({
    pull(controller) { evidence.pulls++; controller.enqueue(new TextEncoder().encode('private signed URL and credentials')); },
    cancel() { evidence.cancelled++; },
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status }), evidence };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('scheduled source GET signs the exact quoted If-Match and carries it to native fetch', async () => {
  const f = fixture(), outer = new AbortController();
  const actual = await f.api.getObjectBytes('private-test', 'private/exact.png', 3, {
    ifMatch: sourceEtag, signal: outer.signal,
  });
  assert.deepEqual(plain(f.signed[0].command.input), {
    Bucket: 'private-test', Key: 'private/exact.png', IfMatch: '"' + sourceEtag + '"',
  });
  assert.ok(f.signed[0].options.signableHeaders.has('if-match'));
  assert.ok(f.signed[0].options.expiresIn <= 300);
  const { url, init } = f.requests[0];
  assert.equal(url, signUrl);
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('if-match'), '"' + sourceEtag + '"');
  assert.equal(new Headers(init.headers).get('cache-control'), 'no-cache');
  assert.deepEqual(f.timeouts, [15000]);
  outer.abort();
  assert.equal(init.signal.aborted, true);
  assert.deepEqual(Array.from(actual.bytes), [1, 2, 3]);
  assert.equal(actual.etag, responseEtag);
  assert.equal(actual.contentType, 'image/png');
});

test('scheduled target readback has no conditional source ETag and preserves exact response metadata', async () => {
  const f = fixture();
  const actual = await f.api.getObjectBytes('public-test', 'target/exact.png', 3);
  assert.deepEqual(plain(f.signed[0].command.input), { Bucket: 'public-test', Key: 'target/exact.png' });
  assert.equal(new Headers(f.requests[0].init.headers).has('if-match'), false);
  assert.equal(new Headers(f.requests[0].init.headers).get('cache-control'), 'no-cache');
  assert.equal(actual.etag, responseEtag);
  assert.deepEqual(Array.from(actual.bytes), [1, 2, 3]);
});

test('scheduled PUT signs and sends If-None-Match:* and the exact content type and bytes', async () => {
  const discarded = { n: 0 };
  const f = fixture({ respond: () => new Response(new ReadableStream({
    cancel() { discarded.n++; },
  }), { status: 200 }) });
  const outer = new AbortController();
  await f.api.putObjectIfAbsent('public-test', 'target/exact.png', bytes, {
    contentType: 'image/png', signal: outer.signal,
  });
  const { command, options } = f.signed[0];
  assert.equal(command.input.Bucket, 'public-test');
  assert.equal(command.input.Key, 'target/exact.png');
  assert.equal(command.input.IfNoneMatch, '*');
  assert.equal(command.input.ContentType, 'image/png');
  assert.ok(options.signableHeaders.has('if-none-match'));
  assert.ok(options.signableHeaders.has('content-type'));
  const { init } = f.requests[0], headers = new Headers(init.headers);
  assert.equal(init.method, 'PUT');
  assert.equal(init.redirect, 'error');
  assert.equal(headers.get('if-none-match'), '*');
  assert.equal(headers.get('content-type'), 'image/png');
  assert.equal(init.body, bytes);
  outer.abort();
  assert.equal(init.signal.aborted, true);
  assert.deepEqual(f.timeouts, [15000]);
  assert.equal(discarded.n, 1);
});

for (const status of [404, 412, 403, 503]) {
  test('GET HTTP ' + status + ' retains status only and discards the error body', async () => {
    const { response, evidence } = responseWithPrivateError(status);
    const f = fixture({ respond: () => response });
    await assert.rejects(
      () => f.api.getObjectBytes('bucket', 'private/key', 3),
      error => error.statusCode === status && !error.message.includes('private') && !error.message.includes(signUrl),
    );
    assert.equal(evidence.pulls, 0);
    assert.equal(evidence.cancelled, 1);
  });
}

for (const status of [412, 403, 503]) {
  test('PUT HTTP ' + status + ' exposes numeric status for canonical reconciliation only', async () => {
    const { response, evidence } = responseWithPrivateError(status);
    const f = fixture({ respond: () => response });
    await assert.rejects(
      () => f.api.putObjectIfAbsent('bucket', 'target/key', bytes, { contentType: 'image/png' }),
      error => error.statusCode === status && !error.message.includes('private'),
    );
    assert.equal(f.requests.length, 1);
    assert.equal(evidence.pulls, 0);
    assert.equal(evidence.cancelled, 1);
  });
}

test('redirects fail closed even if an injected fetch implementation returns a redirected response', async () => {
  const { response, evidence } = responseWithPrivateError(302);
  const f = fixture({ respond: () => response });
  await assert.rejects(() => f.api.getObjectBytes('bucket', 'private/key', 3));
  assert.equal(f.requests[0].init.redirect, 'error');
  assert.equal(evidence.cancelled, 1);
  const followed = new Response(bytes);
  Object.defineProperty(followed, 'redirected', { value: true });
  const g = fixture({ respond: () => followed });
  await assert.rejects(() => g.api.getObjectBytes('bucket', 'key', 3));
});

test('ambiguous PUT fetch failure is sanitized, remains retryable, and never issues a second PUT', async () => {
  const f = fixture({ respond: () => { throw new TypeError('private signed URL ' + signUrl); } });
  await assert.rejects(
    () => f.api.putObjectIfAbsent('bucket', 'target/key', bytes, { contentType: 'image/png' }),
    error => error.name === 'TypeError' && !error.message.includes('private') && !error.message.includes(signUrl),
  );
  assert.equal(f.requests.length, 1);
});

test('presign failure is sanitized while missing credential configuration keeps its canonical code', async () => {
  const f = fixture({ sign: () => { throw new Error('private signer URL ' + signUrl); } });
  await assert.rejects(
    () => f.api.getObjectBytes('bucket', 'key', 3),
    error => !error.message.includes('private') && !error.message.includes(signUrl),
  );
  assert.equal(f.requests.length, 0);
  const missing = fixture({ environment: name => name === 'R2_ACCESS_KEY_ID' ? '' : 'test-only' });
  await assert.rejects(
    () => missing.api.putObjectIfAbsent('bucket', 'key', bytes, { contentType: 'image/png' }),
    /missing_r2_access_key_id/,
  );
  assert.equal(missing.requests.length, 0);
});

test('pre-aborted calls do not sign and do not fetch', async () => {
  const outer = new AbortController();
  outer.abort(new Error('private caller reason ' + signUrl));
  const f = fixture();
  await assert.rejects(
    () => f.api.getObjectBytes('bucket', 'key', 3, { signal: outer.signal }),
    error => error.name === 'AbortError' && !error.message.includes(signUrl),
  );
  assert.equal(f.signed.length, 0);
  assert.equal(f.requests.length, 0);
});

test('one 15s signal aborts a stalled presign without subsequently issuing a PUT', async () => {
  const timeout = new AbortController();
  let complete;
  const f = fixture({ timeoutSignal: timeout.signal, sign: () => new Promise(resolve => { complete = resolve; }) });
  const operation = f.api.putObjectIfAbsent('bucket', 'key', bytes, { contentType: 'image/png' });
  timeout.abort(new DOMException('timeout', 'TimeoutError'));
  await assert.rejects(operation, error => error.name === 'TimeoutError');
  complete(signUrl);
  await Promise.resolve();
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.timeouts, [15000]);
});

test('declared body overflow and actual body overflow are bounded and cancelled', async () => {
  for (const declared of [undefined, '4']) {
    const evidence = { cancelled: 0, pulls: 0 };
    const body = new ReadableStream({
      pull(controller) { evidence.pulls++; controller.enqueue(new Uint8Array([1, 2, 3, 4])); },
      cancel() { evidence.cancelled++; },
    }, { highWaterMark: 0 });
    const response = new Response(body, { headers: declared ? { 'Content-Length': declared } : {} });
    const f = fixture({ respond: () => response });
    await assert.rejects(() => f.api.getObjectBytes('bucket', 'key', 3), /r2_object_too_large/);
    assert.equal(evidence.cancelled, 1);
    if (declared) assert.equal(evidence.pulls, 0);
  }
});

test('body consumption shares deadline and cancels a stalled native stream', async () => {
  const outer = new AbortController();
  let cancelled = 0;
  const body = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled++; } });
  const f = fixture({ respond: () => new Response(body) });
  const result = f.api.getObjectBytes('bucket', 'key', 3, { signal: outer.signal });
  await new Promise(resolve => setImmediate(resolve));
  outer.abort();
  await assert.rejects(result, error => error.name === 'AbortError');
  assert.equal(cancelled, 1);
  assert.deepEqual(f.timeouts, [15000]);
});

test('diagnostics are stage-specific and contain no raw URL, provider body, key or error text', async () => {
  const f = fixture({ respond: () => { throw new TypeError('private provider details ' + signUrl); } });
  await assert.rejects(() => f.api.getObjectBytes('private-bucket', 'private-source-key', 3, { ifMatch: sourceEtag }));
  const [message, details] = f.diagnostics[0];
  assert.equal(message, '[R2] signed request failed');
  assert.equal(details.operation, 'get_if_match');
  assert.equal(details.stage, 'request');
  assert.equal(details.code, 'r2_signed_request_failed');
  assert.equal(details.name, 'TypeError');
  assert.equal(details.status, null);
  const text = JSON.stringify(f.diagnostics);
  for (const sensitive of ['private-bucket', 'private-source-key', 'private provider details', signUrl, sourceEtag]) {
    assert.equal(text.includes(sensitive), false);
  }
});

test('a diagnostic sink failure never replaces a sanitized HTTP failure', async () => {
  const { response } = responseWithPrivateError(412);
  const f = fixture({ respond: () => response, loggerThrows: true });
  await assert.rejects(() => f.api.putObjectIfAbsent('bucket', 'key', bytes, { contentType: 'image/png' }),
    error => error.statusCode === 412 && error.message === 'r2_http_error');
});
