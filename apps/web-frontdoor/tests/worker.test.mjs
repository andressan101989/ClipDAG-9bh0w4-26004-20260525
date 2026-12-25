import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { requiredFiles, verifyCreatorWebArtifact } from '../scripts/assemble.mjs';
import worker from '../src/worker.mjs';

const html = (body, status = 200) => new Response(body, {
  status,
  headers: { 'content-type': 'text/html; charset=utf-8' },
});

function environment() {
  const calls = [];
  const assets = new Map([
    ['/', html('public-home')],
    ['/business', html('public-business')],
    ['/business/shell', html('business-spa')],
    ['/business/index.html', Response.redirect('https://nelyon.app/business', 307)],
    ['/business/shell.html', Response.redirect('https://nelyon.app/business/shell', 307)],
    ['/business/assets/app-123.js', new Response('business-js', {
      headers: { 'content-type': 'application/javascript' },
    })],
  ]);

  return {
    calls,
    ASSETS: {
      async fetch(request) {
        const url = new URL(request.url);
        calls.push({ method: request.method, pathname: url.pathname });
        return assets.get(url.pathname) ?? html('public-404', 404);
      },
    },
  };
}

test('serves the public root and the exact public /business page', async () => {
  const env = environment();
  const root = await worker.fetch(new Request('https://nelyon.app/'), env);
  const business = await worker.fetch(new Request('https://nelyon.app/business'), env);

  assert.equal(root.status, 200);
  assert.equal(await root.text(), 'public-home');
  assert.equal(business.status, 200);
  assert.equal(await business.text(), 'public-business');
});

test('keeps the public Business page separate from the shell under Cloudflare HTML redirects', async () => {
  const env = environment();
  const legacy = await worker.fetch(new Request('https://nelyon.app/business/index.html'), env);
  assert.equal(legacy.status, 307);
  assert.equal(legacy.headers.get('location'), 'https://nelyon.app/business');
  const shell = await worker.fetch(new Request('https://nelyon.app/business/shell'), env);
  assert.equal(shell.status, 200);
  assert.equal(await shell.text(), 'business-spa');
  assert.equal(shell.headers.get('cache-control'), 'private, no-store');
  assert.equal(shell.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('falls back Business document navigations to the SPA shell', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('https://nelyon.app/business/orders?state=open', {
    headers: { accept: 'text/html,application/xhtml+xml' },
  }), env);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'business-spa');
  assert.deepEqual(env.calls.map(({ pathname }) => pathname), [
    '/business/orders',
    '/business/shell',
  ]);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=0, must-revalidate, no-transform');
});

test('serves Creator Studio on the authenticated SPA shell with private no-store headers', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('https://nelyon.app/creators/studio', { headers: { accept: 'text/html' } }), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'business-spa');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.deepEqual(env.calls.map(({ pathname }) => pathname), ['/business/shell']);
  const unknown = await worker.fetch(new Request('https://nelyon.app/creators/studio/unknown'), env);
  assert.equal(unknown.status, 404);
  const post = await worker.fetch(new Request('https://nelyon.app/creators/studio', { method: 'POST' }), env);
  assert.equal(post.status, 404);
});

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const shell = '<script type="module" src="/business/assets/index.js"></script>'
  + '<link rel="stylesheet" href="/business/assets/index.css">';

async function creatorArtifact(t, overrides = {}) {
  const output = await mkdtemp(join(tmpdir(), 'nelyon-creator-artifact-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  await mkdir(join(output, 'business/assets'), { recursive: true });
  const files = {
    ...Object.fromEntries(requiredFiles.map(path => [path, 'fixture'])),
    'business/shell.html': shell,
    'business/assets/index.js': '"/creators/studio"; import("./CreatorStudio-a.js");'
      + '["assets/CreatorStudio-a.js","assets/CreatorStudio-a.css"]',
    'business/assets/index.css': 'body{}',
    'business/assets/CreatorStudio-a.js': 'export const CreatorStudio = () => null;',
    'business/assets/CreatorStudio-a.css': '.creator{}',
    ...overrides,
  };
  const inventory = Object.keys(files).sort().map(path => [path, hash(files[path])]);
  await Promise.all(Object.entries(files).map(([path, content]) => writeFile(join(output, path), content)));
  return { output, expectedSha256: hash(JSON.stringify(inventory)), count: inventory.length };
}

test('verifies the exact Creator Studio artifact and rejects missing, extra and changed bytes', async t => {
  const { output, expectedSha256, count } = await creatorArtifact(t);
  const verify = () => verifyCreatorWebArtifact({ output, expectedSha256 });
  assert.deepEqual(await verify(), { sha256: expectedSha256, fileCount: count });
  await assert.rejects(verifyCreatorWebArtifact({ output }), /Expected artifact SHA-256 required/);
  const packageView = await verifyCreatorWebArtifact({ output, expectedSha256, includeInventory: true });
  assert.equal(packageView.files.length, count);
  assert.equal(packageView.files.find(file => file.path === 'business/shell.html').urlPath, '/creators/studio');
  assert.equal(packageView.files.find(file => file.path === 'index.html').urlPath, '/');
  for (const file of packageView.files) {
    assert.equal(hash(packageView.readFiles().get(file.path)), file.sha256);
  }
  await writeFile(join(output, 'extra.js'), 'unexpected');
  await assert.rejects(verify(), /SHA-256 mismatch/);
  await rm(join(output, 'extra.js'));
  await writeFile(join(output, 'business/assets/index.css'), 'changed');
  await assert.rejects(verify(), /SHA-256 mismatch/);
  await writeFile(join(output, 'business/assets/index.css'), 'body{}');
  await rm(join(output, 'business/assets/CreatorStudio-a.js'));
  await assert.rejects(verify(), /SHA-256 mismatch/);
});

test('rejects unsafe paths and linked assets before reading them', async t => {
  const { output, expectedSha256 } = await creatorArtifact(t);
  await assert.rejects(verifyCreatorWebArtifact({ output: output + '/business/..', expectedSha256 }), /Unsafe artifact path/);
  await symlink(join(output, 'business/assets'), join(output, 'linked'), 'junction');
  await assert.rejects(verifyCreatorWebArtifact({ output, expectedSha256 }), /Unsafe artifact path/);
  await assert.rejects(verifyCreatorWebArtifact({ output: join(output, 'linked'), expectedSha256 }), /Unsafe artifact path/);
});

test('rejects broken or escaping shell references even with a matching inventory digest', async t => {
  for (const path of ['/business/assets/missing.js', '/business/assets/../index.js',
    '/business/assets/%2e%2e/index.js', 'https://other.invalid/app.js']) {
    const artifact = await creatorArtifact(t, { 'business/shell.html': shell.replace('/business/assets/index.js', path) });
    await assert.rejects(verifyCreatorWebArtifact(artifact), /Invalid Creator Studio asset reference/);
  }
  const ambiguous = await creatorArtifact(t, {
    'business/shell.html': shell.replace('src=', 'src = "/external.js" src='),
  });
  await assert.rejects(verifyCreatorWebArtifact(ambiguous), /Invalid Creator Studio asset reference/);
  const orphaned = await creatorArtifact(t, { 'business/assets/index.js': '"/creators/studio"' });
  await assert.rejects(verifyCreatorWebArtifact(orphaned), /Missing Creator Studio chunk/);
});

test('serves Business assets exactly and never falls missing assets back to HTML', async () => {
  const env = environment();
  const asset = await worker.fetch(new Request('https://nelyon.app/business/assets/app-123.js'), env);
  const missing = await worker.fetch(new Request('https://nelyon.app/business/assets/missing.js', {
    headers: { accept: '*/*' },
  }), env);

  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), 'business-js');
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), 'public-404');
});

test('returns the branded 404 for unknown public routes', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('https://nelyon.app/not-a-real-page', {
    headers: { accept: 'text/html' },
  }), env);

  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'public-404');
});

test('redirects legacy routes permanently while preserving the query string', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('https://nelyon.app/invitations?invitation=abc'), env);

  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), 'https://nelyon.app/business/invitations?invitation=abc');
  assert.equal(env.calls.length, 0);
});

test('redirects www permanently to the apex while preserving path and query', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('https://www.nelyon.app/features?source=www'), env);

  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), 'https://nelyon.app/features?source=www');
  assert.equal(env.calls.length, 0);
});

test('redirects apex HTTP requests permanently to HTTPS', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('http://nelyon.app/download?source=http'), env);

  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), 'https://nelyon.app/download?source=http');
  assert.equal(env.calls.length, 0);
});

test('adds the shared safe response headers', async () => {
  const env = environment();
  const response = await worker.fetch(new Request('https://nelyon.app/'), env);

  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(response.headers.get('permissions-policy'), 'browsing-topics=()');
  assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
});
