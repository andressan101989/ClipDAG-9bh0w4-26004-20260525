import { admin } from '../_shared/mediaAuth.ts';
import { timingSafeEqual } from '../_shared/messagePush.ts';
import { getObjectBytes, putObjectIfAbsent } from '../_shared/r2.ts';
import { processScheduledPublicationBatch } from './worker.ts';

const MAX_REQUEST_BYTES = 1024;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SIGNATURE = /^[0-9a-f]{64}$/;
const SIGNATURE_DOMAIN = 'nelyon:process-scheduled-publications:b2:';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
async function hmacSha256(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value))),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  // Preserve the existing service-role caller and add the canonical Vault ->
  // pg_net wake path. The dispatch secret remains the authority; bearer and
  // apikey must also be the same gateway credential. Never decode JWT roles.
  const authorization = req.headers.get('authorization') ?? '';
  const apiKey = req.headers.get('apikey') ?? '';
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const dispatchSecret = Deno.env.get('CALL_DISPATCH_SECRET') ?? '';
  const serviceAuthorized = serviceRole.length > 0
    && timingSafeEqual(authorization, `Bearer ${serviceRole}`);
  const cronCredentialAuthorized = apiKey.length > 0
    && timingSafeEqual(authorization, `Bearer ${apiKey}`)
    && dispatchSecret.length >= 32;
  if (!serviceAuthorized && !cronCredentialAuthorized) {
    return json({ error: 'unauthorized' }, 401);
  }
  let body: Record<string, unknown> = {};
  try {
    if (Number(req.headers.get('content-length')) > MAX_REQUEST_BYTES) return json({ error: 'request_too_large' }, 413);
    let text = '';
    const reader = req.body?.getReader();
    if (reader) {
      const decoder = new TextDecoder();
      let bytes = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_REQUEST_BYTES) {
            try { await reader.cancel(); } catch { /* Preserve the sanitized overflow response. */ }
            return json({ error: 'request_too_large' }, 413);
          }
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } finally { reader.releaseLock(); }
    }
    if (text.trim()) {
      const parsed = JSON.parse(text);
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') return json({ error: 'invalid_request' }, 400);
      body = parsed as Record<string, unknown>;
    }
  } catch { return json({ error: 'invalid_request' }, 400); }
  const cronRequest = !serviceAuthorized && cronCredentialAuthorized;
  const requestId = cronRequest && typeof body.request_id === 'string' && REQUEST_ID.test(body.request_id)
    ? body.request_id : null;
  const bodyKeys = Object.keys(body);
  if ((cronRequest && (requestId === null || bodyKeys.length !== 1 || bodyKeys[0] !== 'request_id'
      || req.headers.get('x-scheduled-publications-request-id') !== requestId))
      || (!cronRequest && bodyKeys.length)) {
    return json({ error: 'invalid_request' }, 400);
  }
  if (requestId !== null) {
    const suppliedSignature = req.headers.get('x-scheduled-publications-signature') ?? '';
    if (!SIGNATURE.test(suppliedSignature)) return json({ error: 'unauthorized' }, 401);
    try {
      const expectedSignature = await hmacSha256(dispatchSecret, `${SIGNATURE_DOMAIN}${requestId}`);
      if (!timingSafeEqual(suppliedSignature, expectedSignature)) return json({ error: 'unauthorized' }, 401);
    } catch { return json({ error: 'unauthorized' }, 401); }
  }
  const db = admin();
  if (requestId !== null) {
    let data, error;
    try {
      ({ data, error } = await db.rpc('begin_publication_scheduler_tick_b2_v1', { p_request_id: requestId }));
    } catch { return json({ error: 'scheduled_publication_unavailable' }, 503); }
    if (error?.message === 'publication_scheduler_tick_invalid') return json({ error: 'invalid_dispatch' }, 409);
    if (error || data?.request_id !== requestId || data?.status !== 'running') {
      return json({ error: 'scheduled_publication_unavailable' }, 503);
    }
  }
  let counters;
  try {
    counters = await processScheduledPublicationBatch({
      db,
      objects: {
        get: (bucket, key, options) => getObjectBytes(bucket, key, options.maxBytes, options),
        putIfAbsent: putObjectIfAbsent,
      },
    });
  } catch {
    if (requestId !== null) {
      try {
        await db.rpc('complete_publication_scheduler_tick_b2_v1', {
          p_request_id: requestId, p_counters: null, p_error_code: 'worker_unavailable',
        });
      } catch { /* The next canonical wake expires the still-running tick. */ }
    }
    return json({ error: 'scheduled_publication_unavailable' }, 503);
  }
  if (requestId !== null) {
    const expectedStatus = counters.claimed === 0 ? 'completed_empty' : 'completed_activity';
    let data, error;
    try {
      ({ data, error } = await db.rpc('complete_publication_scheduler_tick_b2_v1', {
        p_request_id: requestId, p_counters: counters, p_error_code: null,
      }));
    } catch { return json({ error: 'scheduled_publication_unavailable' }, 503); }
    if (error || data?.request_id !== requestId || data?.status !== expectedStatus) {
      return json({ error: 'scheduled_publication_unavailable' }, 503);
    }
  }
  return json(counters);
});
