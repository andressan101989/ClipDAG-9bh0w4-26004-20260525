export const WORKERS_AI_PROVIDER = 'cloudflare_workers_ai'
export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo'
export const MAX_AUDIO_BYTES = 20_000_000

export class AudioPipelineError extends Error {
  constructor(code, { status = 502, retryable = false, providerCalled = false } = {}) {
    super(code)
    this.name = 'AudioPipelineError'
    this.code = code
    this.status = status
    this.retryable = retryable
    this.providerCalled = providerCalled
  }
}

export function validateStreamAudioUrl(value, uid, customerCode) {
  let url
  try { url = new URL(String(value ?? '')) } catch { throw new AudioPipelineError('stream_audio_url_invalid') }
  const code = String(customerCode ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//iu, '')
    .replace(/\/$/u, '')
    .replace(/^customer-/iu, '')
    .replace(/\.cloudflarestream\.com$/iu, '')
  const expectedHost = `customer-${code}.cloudflarestream.com`
  if (!code || !uid || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) throw new AudioPipelineError('stream_audio_url_untrusted_scheme')
  if (url.hostname.toLowerCase() !== expectedHost) throw new AudioPipelineError('stream_audio_url_untrusted_host')
  let pathname
  try { pathname = decodeURIComponent(url.pathname) } catch { throw new AudioPipelineError('stream_audio_url_untrusted_path') }
  const parts = pathname.split('/').filter(Boolean)
  const returnedIdentity = parts[0] ?? ''
  const requestedIdentity = String(uid ?? '').trim()
  const canonicalDerivativeIdentity = /^[0-9a-f]{32}$/iu.test(returnedIdentity)
  if (parts.length !== 3 || (returnedIdentity.toLowerCase() !== requestedIdentity.toLowerCase() && !canonicalDerivativeIdentity)) {
    throw new AudioPipelineError('stream_audio_url_untrusted_identity')
  }
  if (!['downloads', 'dl'].includes(parts[1]?.toLowerCase())) throw new AudioPipelineError('stream_audio_url_untrusted_path')
  if (parts[2]?.toLowerCase() !== 'audio.m4a') throw new AudioPipelineError('stream_audio_url_untrusted_format')
  return url.toString()
}

const SIGNED_STREAM_TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const STREAM_DELIVERY_PROOF_PATTERN = /^[A-Za-z0-9_-]{1,4096}$/

function signedStreamAudio(value) {
  let url
  try { url = new URL(String(value ?? '')) } catch { throw new AudioPipelineError('stream_audio_url_invalid') }
  if (url.protocol !== 'https:' || !/^customer-[a-z0-9-]{3,128}\.cloudflarestream\.com$/iu.test(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash) {
    throw new AudioPipelineError('stream_audio_url_untrusted_scheme')
  }
  let pathname
  try { pathname = decodeURIComponent(url.pathname) } catch { throw new AudioPipelineError('stream_audio_url_untrusted_path') }
  const parts = pathname.split('/').filter(Boolean)
  if (parts.length !== 3 || !SIGNED_STREAM_TOKEN_PATTERN.test(parts[0] ?? '') ||
      !['downloads', 'dl'].includes(parts[1]?.toLowerCase()) || parts[2]?.toLowerCase() !== 'audio.m4a') {
    throw new AudioPipelineError('stream_audio_url_untrusted_path')
  }
  return { url, token: parts[0] }
}

export function validateSignedStreamAudioUrl(value, signedAudioUrl) {
  const expected = signedStreamAudio(signedAudioUrl)
  const candidate = signedStreamAudio(value)
  if (candidate.url.origin !== expected.url.origin || candidate.token !== expected.token) {
    throw new AudioPipelineError('stream_audio_url_untrusted_identity')
  }
  return candidate.url.toString()
}

export function validateStreamAudioDeliveryRedirect(value, expectedIdentity, expectedUrl, { allowQueryless = false } = {}) {
  const rawValue = String(value ?? '')
  let url, expected
  try {
    url = new URL(rawValue)
    expected = new URL(String(expectedUrl ?? ''))
  } catch {
    throw new AudioPipelineError('stream_audio_url_invalid')
  }
  if (rawValue.includes('#') || rawValue.includes('\\') || url.toString() !== rawValue) {
    throw new AudioPipelineError('stream_audio_url_untrusted_scheme')
  }
  const authority = rawValue.match(/^https:\/\/([^/?#]+)(?:\/|$)/u)?.[1] ?? ''
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) {
    throw new AudioPipelineError('stream_audio_url_untrusted_scheme')
  }
  if (!authority || authority.includes('@') || authority.includes(':')) {
    throw new AudioPipelineError('stream_audio_url_untrusted_scheme')
  }
  if (url.origin !== expected.origin) throw new AudioPipelineError('stream_audio_url_untrusted_host')
  const identity = String(expectedIdentity ?? '').trim()
  if (!identity || !url.pathname.startsWith(`/${identity}/`)) throw new AudioPipelineError('stream_audio_url_untrusted_identity')
  if (url.pathname !== `/${identity}/dl/audio.m4a`) throw new AudioPipelineError('stream_audio_url_untrusted_path')
  if (!url.search) {
    if (allowQueryless) return url.toString()
    throw new AudioPipelineError('stream_audio_url_untrusted_proof')
  }
  const pairs = url.search.slice(1).split('&').map(value => {
    const separator = value.indexOf('=')
    return separator < 1 ? null : { key: value.slice(0, separator), value: value.slice(separator + 1) }
  })
  const proof = pairs.find(item => item?.key === 'p')
  const signature = pairs.find(item => item?.key === 's')
  if (pairs.length !== 2 || pairs.some(item => !item || !['p', 's'].includes(item.key)) ||
      pairs.filter(item => item?.key === 'p').length !== 1 || pairs.filter(item => item?.key === 's').length !== 1 ||
      !STREAM_DELIVERY_PROOF_PATTERN.test(proof?.value ?? '') || !STREAM_DELIVERY_PROOF_PATTERN.test(signature?.value ?? '')) {
    throw new AudioPipelineError('stream_audio_url_untrusted_proof')
  }
  return url.toString()
}

export function validateStreamAudioTargetType(value) {
  if (value !== 'video' && value !== 'creator_premium' && value !== 'story') {
    throw new AudioPipelineError('stream_audio_target_type_invalid', { status: 422 })
  }
  return value
}

function streamAudioProviderError(error) {
  const issue = error && typeof error === 'object' ? error : {}
  const code = typeof issue.code === 'string' ? issue.code : ''
  const status = Number(issue.httpStatus ?? issue.status ?? 502)
  if (code === 'stream_provider_temporarily_unavailable') {
    return new AudioPipelineError('stream_audio_temporarily_unavailable', {
      status: Number.isFinite(status) ? status : 503,
      retryable: true,
      providerCalled: true,
    })
  }
  if (code === 'stream_configuration_missing') {
    return new AudioPipelineError('stream_audio_configuration_missing', { status: 503 })
  }
  return new AudioPipelineError('stream_audio_provider_rejected', {
    status: Number.isFinite(status) ? status : 502,
    retryable: false,
    providerCalled: true,
  })
}

export async function loadStreamAudioDescriptor({ uid, streamFetchImpl }) {
  if (typeof uid !== 'string' || !uid || typeof streamFetchImpl !== 'function') {
    throw new AudioPipelineError('stream_audio_download_configuration_invalid', { status: 503 })
  }
  let downloads
  try {
    downloads = await streamFetchImpl(`/${uid}/downloads`, { method: 'GET' })
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'stream_not_found') downloads = { result: {} }
    else throw streamAudioProviderError(error)
  }
  let audio = downloads?.result && typeof downloads.result === 'object' && downloads.result.audio && typeof downloads.result.audio === 'object'
    ? downloads.result.audio
    : {}
  if (!audio.status) {
    let created
    try {
      created = await streamFetchImpl(`/${uid}/downloads/audio`, { method: 'POST' })
    } catch (error) {
      throw streamAudioProviderError(error)
    }
    audio = created?.result && typeof created.result === 'object' && created.result.audio && typeof created.result.audio === 'object'
      ? created.result.audio
      : {}
  }
  const status = String(audio.status ?? '')
  if (status === 'inprogress') {
    throw new AudioPipelineError('stream_audio_inprogress', { status: 425, retryable: true, providerCalled: true })
  }
  if (status !== 'ready' || typeof audio.url !== 'string') {
    throw new AudioPipelineError('stream_audio_generation_failed', { providerCalled: true })
  }
  return audio
}

export async function selectStreamAudioDownloadRoute({ targetType, uid, customerCode, providerUrl, createPrivateGrant, signedReel = false }) {
  const canonicalTargetType = validateStreamAudioTargetType(targetType)
  const canonicalProviderUrl = validateStreamAudioUrl(providerUrl, uid, customerCode)
  if (signedReel && canonicalTargetType !== 'video') throw new AudioPipelineError('stream_audio_target_type_invalid', { status: 422 })
  if (canonicalTargetType === 'video' && !signedReel) {
    const canonicalIdentity = new URL(canonicalProviderUrl).pathname.split('/').filter(Boolean)[0]
    return {
      access: 'public',
      url: canonicalProviderUrl,
      validateRedirect: value => validateStreamAudioDeliveryRedirect(value, canonicalIdentity, canonicalProviderUrl, { allowQueryless: true }),
    }
  }

  if (typeof createPrivateGrant !== 'function') {
    throw new AudioPipelineError('stream_audio_private_signer_missing', { status: 503 })
  }
  const signedDownload = await createPrivateGrant({ cloudflareUid: uid, customerCode })
  const signedAudioUrl = validateSignedStreamAudioUrl(signedDownload?.audioUrl, signedDownload?.audioUrl)
  if (new URL(signedAudioUrl).origin !== new URL(canonicalProviderUrl).origin) {
    throw new AudioPipelineError('stream_audio_url_untrusted_host')
  }
  return {
    access: signedReel ? 'signed_reel_private' : canonicalTargetType === 'story' ? 'story_private' : 'premium_private',
    url: signedAudioUrl,
    validateRedirect: value => validateStreamAudioDeliveryRedirect(value, uid, signedAudioUrl),
  }
}

export async function downloadStreamAudioBytes({ route, fetchImpl = globalThis.fetch }) {
  if (!route || typeof route.url !== 'string' || typeof route.validateRedirect !== 'function' || typeof fetchImpl !== 'function') {
    throw new AudioPipelineError('stream_audio_download_configuration_invalid', { status: 503 })
  }
  let current = route.url
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const response = await fetchImpl(current, { redirect: 'manual' }).catch(() => {
      throw new AudioPipelineError('stream_audio_network_error', { retryable: true })
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      if (!location || redirect === 3) throw new AudioPipelineError('stream_audio_redirect_rejected')
      current = route.validateRedirect(location)
      continue
    }
    if (!response.ok) {
      const transient = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500
      throw new AudioPipelineError(transient ? 'stream_audio_temporarily_unavailable' : 'stream_audio_fetch_rejected', {
        status: response.status,
        retryable: transient,
      })
    }
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_AUDIO_BYTES) throw new AudioPipelineError('stream_audio_too_large')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) throw new AudioPipelineError('stream_audio_too_large')
    return bytes
  }
  throw new AudioPipelineError('stream_audio_redirect_rejected')
}

export function retryPolicy(status) {
  const value = Number(status)
  return { retryable: value === 408 || value === 425 || value === 429 || value >= 500 }
}

export function bytesToBase64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)))
  }
  return btoa(binary)
}

function finiteNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function parseVttSegments(value) {
  if (typeof value !== 'string') return []
  const segments = []
  const lines = value.replace(/\r/gu, '').split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\d{2}):(\d{2}):(\d{2}(?:\.\d{3})?)\s+-->\s+(\d{2}):(\d{2}):(\d{2}(?:\.\d{3})?)/u)
    if (!match) continue
    const start = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
    const end = Number(match[4]) * 3600 + Number(match[5]) * 60 + Number(match[6])
    const text = String(lines[index + 1] ?? '').trim().slice(0, 1000)
    if (text && Number.isFinite(start) && Number.isFinite(end) && end >= start) segments.push({ start, end, text })
    if (segments.length >= 500) break
  }
  return segments
}

export function normalizeWhisperResult(payload) {
  const result = payload && typeof payload === 'object' && payload.result && typeof payload.result === 'object' ? payload.result : payload
  if (!result || typeof result !== 'object') throw new AudioPipelineError('workers_ai_invalid_response', { providerCalled: true })
  const info = result.transcription_info && typeof result.transcription_info === 'object' ? result.transcription_info : result
  const text = typeof info.text === 'string' ? info.text.trim() : typeof result.text === 'string' ? result.text.trim() : ''
  const rawSegments = Array.isArray(result.segments) ? result.segments : Array.isArray(info.segments) ? info.segments : []
  const segments = rawSegments.slice(0, 500).flatMap(segment => {
    if (!segment || typeof segment !== 'object') return []
    const start = finiteNumber(segment.start), end = finiteNumber(segment.end)
    const segmentText = typeof segment.text === 'string' ? segment.text.trim().slice(0, 1000) : ''
    return start !== null && end !== null && end >= start && segmentText ? [{ start, end, text: segmentText }] : []
  })
  const normalizedSegments = segments.length ? segments : parseVttSegments(result.vtt ?? info.vtt)
  const language = typeof info.language === 'string' ? info.language.trim().slice(0, 32) :
    typeof result.language === 'string' ? result.language.trim().slice(0, 32) : null
  const statedCount = Number(info.word_count ?? result.word_count)
  const wordCount = Number.isInteger(statedCount) && statedCount >= 0 ? statedCount : (text ? text.split(/\s+/u).length : 0)
  return { text: text.slice(0, 100000), wordCount, segments: normalizedSegments, detectedLanguage: language || null, noSpeech: text.length === 0 }
}

export function timecodeForMatch(match, segments) {
  const terms = Array.isArray(match?.matched_terms) ? match.matched_terms.map(value => String(value).normalize('NFKC').toLocaleLowerCase('und')) : []
  if (!terms.length || !Array.isArray(segments)) return { ...match, timecode_start: null, timecode_end: null }
  const segment = segments.find(value => value && typeof value === 'object' && typeof value.text === 'string' &&
    terms.some(term => value.text.normalize('NFKC').toLocaleLowerCase('und').includes(term)))
  return { ...match, timecode_start: segment ? finiteNumber(segment.start) : null, timecode_end: segment ? finiteNumber(segment.end) : null }
}

export function makeProbeWav() {
  const sampleRate = 16000, samples = 1600, dataLength = samples * 2
  const buffer = new ArrayBuffer(44 + dataLength), view = new DataView(buffer)
  const write = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)))
  write(0, 'RIFF'); view.setUint32(4, 36 + dataLength, true); write(8, 'WAVE'); write(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, dataLength, true)
  return new Uint8Array(buffer)
}
