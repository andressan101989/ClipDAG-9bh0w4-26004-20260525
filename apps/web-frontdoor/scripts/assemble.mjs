import { createHash } from 'node:crypto';
import { access, cp, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/worker.mjs';
import { legacyRedirectLocation } from '../../public-web/src/lib/routeContract.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '..', '..');

export const requiredFiles = Object.freeze([
  'index.html',
  'business.html',
  'business/shell.html',
  '404.html',
  'robots.txt',
  'sitemap.xml',
  'site.webmanifest',
  'favicon.png',
]);

function assertSafeOutput(output, allowedRoot) {
  const resolvedOutput = resolve(output);
  const resolvedRoot = resolve(allowedRoot);
  const rel = relative(resolvedRoot, resolvedOutput);
  if (!rel || rel.startsWith('..') || rel.includes(':')) {
    throw new Error(`Unsafe assembly output: ${resolvedOutput}`);
  }
}

export async function assemble({
  publicDist = resolve(repoRoot, 'apps', 'public-web', 'dist'),
  businessDist = resolve(repoRoot, 'apps', 'business-web', 'dist'),
  iconSource = resolve(repoRoot, 'assets', 'branding', 'nelyon', 'v1', 'nelyon-app-icon.png'),
  output = resolve(appRoot, 'dist'),
  allowedRoot = appRoot,
} = {}) {
  const resolvedOutput = resolve(output);
  assertSafeOutput(resolvedOutput, allowedRoot);
  await access(resolve(publicDist, 'index.html'));
  await access(resolve(businessDist, 'index.html'));

  await rm(resolvedOutput, { recursive: true, force: true });
  await mkdir(resolvedOutput, { recursive: true });
  await cp(resolve(publicDist), resolvedOutput, { recursive: true });
  await cp(resolve(businessDist), resolve(resolvedOutput, 'business'), { recursive: true });
  // Cloudflare canonicalizes /business/index.html to /business. That URL
  // belongs to the public landing page, so serve the SPA at a distinct key.
  await rename(resolve(resolvedOutput, 'business/index.html'), resolve(resolvedOutput, 'business/shell.html'));
  await cp(resolve(iconSource), resolve(resolvedOutput, 'favicon.png'));

  for (const file of requiredFiles) await access(resolve(resolvedOutput, file));
  return { output: resolvedOutput, requiredFiles: [...requiredFiles] };
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function readArtifact(output) {
  if (typeof output !== 'string' || !output || output.split(/[\\/]/).includes('..')) {
    throw new Error('Unsafe artifact path');
  }
  const root = resolve(output);
  if (await realpath(root) !== root) throw new Error('Unsafe artifact path');
  const files = new Map();
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!/^[a-zA-Z0-9_.-]+$/.test(entry.name) || entry.isSymbolicLink()) {
        throw new Error('Unsafe artifact path');
      }
      const path = prefix + entry.name;
      const local = resolve(directory, entry.name);
      if (entry.isDirectory()) await visit(local, path + '/');
      else if (entry.isFile()) files.set(path, await readFile(local));
      else throw new Error('Unsafe artifact path');
    }
  }
  await visit(root);
  return files;
}

export async function verifyCreatorWebArtifact({ output = resolve(appRoot, 'dist'), expectedSha256, includeInventory = false }) {
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new Error('Expected artifact SHA-256 required');
  }
  const files = await readArtifact(output);
  const inventory = [...files.keys()].sort().map(path => [path, sha256(files.get(path))]);
  const digest = sha256(JSON.stringify(inventory));
  if (digest !== expectedSha256) throw new Error('Artifact SHA-256 mismatch');
  if (requiredFiles.some(path => !files.has(path))) throw new Error('Missing required artifact file');

  // Serve the verified bytes only, without a network request or a second disk read.
  const response = await worker.fetch(new Request('https://nelyon.app/creators/studio'), {
    ASSETS: {
      fetch(request) {
        const path = new URL(request.url).pathname.slice(1);
        if (path === 'business/index.html') return Response.redirect('https://nelyon.app/business', 307);
        if (path === 'business/shell') {
          return new Response(files.get('business/shell.html'), { headers: { 'Content-Type': 'text/html' } });
        }
        return files.has(path)
          ? new Response(files.get(path), { headers: { 'Content-Type': 'text/html' } })
          : new Response(null, { status: 404 });
      },
    },
  });
  const shell = Buffer.from(await response.arrayBuffer());
  if (response.status !== 200 || !shell.equals(files.get('business/shell.html'))
    || response.headers.get('Cache-Control') !== 'private, no-store'
    || response.headers.get('X-Robots-Tag') !== 'noindex, nofollow') {
    throw new Error('Invalid Creator Studio response');
  }
  const scripts = [];
  for (const [tag, kind] of shell.toString('utf8').matchAll(/<(script|link)\b[^>]*>/gi)) {
    const attribute = kind.toLowerCase() === 'script' ? 'src' : 'href';
    const references = [...tag.matchAll(/\s(src|href)\s*=\s*(["'])(.*?)\2/gi)];
    const path = references[0]?.[3];
    if (references.length !== 1 || references[0][1].toLowerCase() !== attribute
      || !/^\/(?:business\/assets\/[\w.-]+|(?:business\/)?favicon\.png)$/.test(path)
      || !files.has(path.slice(1))) throw new Error('Invalid Creator Studio asset reference');
    if (attribute === 'src') scripts.push(path);
  }
  const bundle = scripts.length === 1 && scripts[0].endsWith('.js') && files.get(scripts[0].slice(1)).toString('utf8');
  if (!bundle || !bundle.includes('/creators/studio')) throw new Error('Missing Creator Studio bundle');
  for (const extension of ['js', 'css']) {
    const pattern = new RegExp('^business/assets/CreatorStudio-[\\w-]+\\.' + extension + '$');
    const chunks = [...files.keys()].filter(path => pattern.test(path));
    if (chunks.length !== 1 || !bundle.includes(chunks[0].slice('business/'.length))) {
      throw new Error('Missing Creator Studio chunk');
    }
  }
  const verified = { sha256: digest, fileCount: inventory.length };
  if (!includeInventory) return verified;
  const entries = inventory.map(([path, hash]) => {
    const urlPath = path === 'index.html' ? '/' : path === 'business/shell.html' ? '/creators/studio'
      : '/' + path.replace(/\.html$/, '');
    const redirectTo = legacyRedirectLocation(urlPath);
    return { path, urlPath, bytes: files.get(path).length, sha256: hash, ...(redirectTo ? { redirectTo } : {}) };
  });
  return { ...verified, files: entries, readFiles: () => new Map(files) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await assemble();
  console.log(`Assembled Nelyon web artifact: ${result.output}`);
}
