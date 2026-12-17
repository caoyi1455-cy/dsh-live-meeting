/**
 * Bridge to DeepSeek Harness's built-in `ctx.speechToText` service.
 *
 * Follows whatever STT providers are installed and configured in the user's
 * DSH profile (e.g., deepseek-asr, sensevoice-local, or any third-party STT
 * plugin) without hardcoding any proprietary endpoint or local binary.
 */
import { applyGlossary, parseGlossaryRules } from '../shared/glossary.js'

const MAX_CHUNK_BYTES = 4 * 1024 * 1024 // 4 MiB (~128 seconds at 16kHz PCM16)
const MAX_CHUNK_SECONDS = 120

/**
 * Validate canonical 16kHz mono PCM16 WAV bytes (mirrors DSH's validateWave).
 * @param {Buffer} data
 * @returns {number} duration in seconds
 */
export function validateCanonicalWave(data) {
  if (!Buffer.isBuffer(data) || data.length < 46 || data.length > MAX_CHUNK_BYTES) {
    throw new Error('Audio must be a canonical 16 kHz mono PCM16 WAV recording (<= 4 MB)')
  }
  if (
    data.toString('ascii', 0, 4) !== 'RIFF'
    || data.toString('ascii', 8, 12) !== 'WAVE'
    || data.toString('ascii', 12, 16) !== 'fmt '
    || data.readUInt32LE(16) !== 16
    || data.readUInt16LE(20) !== 1
    || data.readUInt16LE(22) !== 1
    || data.readUInt32LE(24) !== 16000
    || data.readUInt32LE(28) !== 32000
    || data.readUInt16LE(32) !== 2
    || data.readUInt16LE(34) !== 16
    || data.toString('ascii', 36, 40) !== 'data'
    || data.readUInt32LE(4) !== data.length - 8
    || data.readUInt32LE(40) !== data.length - 44
    || (data.length - 44) % 2 !== 0
  ) {
    throw new Error('Audio must be a canonical 16 kHz mono PCM16 WAV recording')
  }
  const seconds = (data.length - 44) / 32000
  if (seconds > MAX_CHUNK_SECONDS) {
    throw new Error(`Audio chunk exceeds ${MAX_CHUNK_SECONDS}s limit`)
  }
  return seconds
}

/**
 * Safely resolve optional `speechToText` service from Cordis context.
 */
export function resolveSpeechService(ctx) {
  try {
    const stt = ctx.get('speechToText')
    if (stt && typeof stt.snapshot === 'function' && typeof stt.transcribe === 'function') {
      return stt
    }
  } catch {
    // Service not mounted in this profile.
  }
  return null
}

/**
 * Return public provider roster and readiness status for the UI.
 */
export function getSttStatus(ctx) {
  const stt = resolveSpeechService(ctx)
  if (!stt) {
    return {
      available: false,
      providers: [],
      selection: null,
      reason: 'speech-service-missing',
    }
  }
  try {
    const snap = stt.snapshot()
    return {
      available: true,
      providers: Array.isArray(snap.providers) ? snap.providers : [],
      selection: snap.selection || null,
      reason: null,
    }
  } catch (error) {
    return {
      available: false,
      providers: [],
      selection: null,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Trigger preparation (e.g. model load/download) for a specific STT provider.
 */
export function prepareSttProvider(ctx, providerId) {
  const stt = resolveSpeechService(ctx)
  if (!stt) throw new Error('Speech-to-text service is not installed in this DSH profile')
  if (typeof stt.prepare !== 'function') throw new Error('Provider preparation is not supported')
  stt.prepare(providerId)
  return getSttStatus(ctx)
}

/**
 * Filter out pure punctuation / empty filler artifacts occasionally emitted on silence.
 * @param {string} text
 */
export function isMeaningfulTranscript(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return false
  const stripped = trimmed.replace(/[\s.,!?;:'"()[\]{}。，！？；：“”‘’（）【】…—\-_~`·]+/g, '')
  return stripped.length > 0
}

/**
 * Transcribe one 16kHz mono PCM16 WAV chunk via DSH's `speechToText` service
 * and apply the user's custom glossary replacement rules.
 */
export async function transcribeAudioChunk(ctx, wavBuffer, options = {}, signal) {
  const audioSeconds = validateCanonicalWave(wavBuffer)
  const stt = resolveSpeechService(ctx)
  if (!stt) {
    throw new Error('Speech-to-text service unavailable. Enable @deepseek-ai/dsh-experimental-voice-input-bundle in your DSH profile.')
  }

  const request = {
    audio: new Uint8Array(wavBuffer.buffer, wavBuffer.byteOffset, wavBuffer.byteLength),
    ...(options.providerId && options.providerId !== 'auto' ? { providerId: options.providerId } : {}),
    ...(options.language ? { language: options.language } : {}),
  }

  const spec = stt.resolve(request)
  const resolvedProviderId = spec?.provider?.info?.id || options.providerId || 'auto'

  const timeoutController = new AbortController()
  const timer = setTimeout(() => timeoutController.abort(), 60_000)
  const onAbort = () => timeoutController.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const result = await stt.transcribe(spec, timeoutController.signal)
    const rawText = String(result?.text || '').trim()
    const rules = parseGlossaryRules(options.glossaryText || '')
    const correctedText = applyGlossary(rawText, rules)
    return {
      rawText,
      text: correctedText,
      meaningful: isMeaningfulTranscript(correctedText),
      providerId: resolvedProviderId,
      audioSeconds: typeof result?.audioSeconds === 'number' ? result.audioSeconds : audioSeconds,
      inferenceSeconds: typeof result?.inferenceSeconds === 'number' ? result.inferenceSeconds : 0,
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
