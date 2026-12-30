/**
 * Browser-side microphone capture with real-time 16 kHz resampling, adaptive
 * energy VAD segmentation, pre-roll buffer (no clipped word starts), and
 * canonical 16 kHz mono PCM16 WAV encoding.
 */

const TARGET_SAMPLE_RATE = 16000
const PRE_ROLL_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 0.4) // 400ms pre-roll
const MIN_SPEECH_MS = 450
const SILENCE_SPLIT_MS = 950
const MAX_SEGMENT_MS = 14000
const SOFT_SPLIT_MS = 10000

/**
 * Downsample arbitrary sample rate mono Float32 PCM to 16 kHz via linear interpolation.
 * @param {Float32Array} input
 * @param {number} inputRate
 * @returns {Float32Array}
 */
export function resampleTo16k(input, inputRate) {
  if (inputRate === TARGET_SAMPLE_RATE) return new Float32Array(input)
  const ratio = inputRate / TARGET_SAMPLE_RATE
  const outLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const s0 = input[idx] || 0
    const s1 = input[Math.min(idx + 1, input.length - 1)] || 0
    out[i] = s0 + (s1 - s0) * frac
  }
  return out
}

/**
 * Encode 16 kHz mono Float32 samples into a canonical 44-byte header PCM16 WAV.
 * @param {Float32Array} samples
 * @returns {Uint8Array}
 */
export function encodeWav16k(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) bytes[offset + i] = str.charCodeAt(i)
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, TARGET_SAMPLE_RATE, true)
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Convert Uint8Array to canonical base64 without data URL prefix.
 */
export function bytesToBase64(bytes) {
  let binary = ''
  const step = 8192
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

function concatFloat32(chunks) {
  let total = 0
  for (const c of chunks) total += c.length
  const merged = new Float32Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.length
  }
  return merged
}

/**
 * Continuous microphone recorder that slices speech into low-latency WAV chunks.
 */
export class LiveMicRecorder {
  constructor({ deviceId = '', initialOffsetMs = 0, onChunk, onLevel, onError }) {
    this.deviceId = deviceId
    this.baseOffsetMs = initialOffsetMs
    this.onChunk = onChunk
    this.onLevel = onLevel
    this.onError = onError

    this.stream = null
    this.audioCtx = null
    this.source = null
    this.processor = null
    this.muteGain = null

    this.running = false
    this.paused = false
    this.recordedSamplesTotal = 0

    // VAD state
    this.noiseFloor = 0.006
    this.preRoll = new Float32Array(0)
    this.speechChunks = []
    this.speechSamples = 0
    this.speechStartMs = 0
    this.inSpeech = false
    this.silenceMs = 0
  }

  async start() {
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      throw new Error('MIC_UNAVAILABLE')
    }

    try {
      this.stream = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(this.deviceId ? { deviceId: { exact: this.deviceId } } : {}),
        },
        video: false,
      })
    } catch (error) {
      if (error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')) {
        throw new Error('MIC_DENIED')
      }
      throw error
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext
    this.audioCtx = new AudioCtx()
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume()
    }

    this.source = this.audioCtx.createMediaStreamSource(this.stream)
    // ScriptProcessorNode works reliably across Electron & browsers without external worklet URLs.
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1)
    this.muteGain = this.audioCtx.createGain()
    this.muteGain.gain.value = 0

    this.running = true
    this.paused = false

    const track = this.stream.getAudioTracks()[0]
    if (track) {
      track.onended = () => {
        if (this.running && typeof this.onError === 'function') {
          this.onError(new Error('Microphone stream ended unexpectedly'))
        }
      }
    }

    this.processor.onaudioprocess = (ev) => {
      if (!this.running || this.paused) return
      const input = ev.inputBuffer.getChannelData(0)
      const resampled = resampleTo16k(input, this.audioCtx.sampleRate)
      this.processFrame(resampled)
    }

    this.source.connect(this.processor)
    this.processor.connect(this.muteGain)
    this.muteGain.connect(this.audioCtx.destination)
  }

  currentElapsedMs() {
    return this.baseOffsetMs + Math.round((this.recordedSamplesTotal / TARGET_SAMPLE_RATE) * 1000)
  }

  processFrame(samples) {
    const frameMs = (samples.length / TARGET_SAMPLE_RATE) * 1000
    let sumSq = 0
    for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i]
    const rms = Math.sqrt(sumSq / samples.length)

    if (typeof this.onLevel === 'function') {
      const normalized = Math.min(1, rms * 10)
      this.onLevel(normalized, this.currentElapsedMs())
    }

    const threshold = Math.max(0.012, this.noiseFloor * 2.6)
    const isVoice = rms >= threshold

    if (!this.inSpeech) {
      // Smoothly track ambient noise floor while idle
      this.noiseFloor = this.noiseFloor * 0.94 + Math.min(rms, 0.04) * 0.06
      // Maintain rolling pre-roll buffer so word beginnings are preserved
      const combined = new Float32Array(this.preRoll.length + samples.length)
      combined.set(this.preRoll, 0)
      combined.set(samples, this.preRoll.length)
      this.preRoll = combined.length > PRE_ROLL_SAMPLES
        ? combined.subarray(combined.length - PRE_ROLL_SAMPLES)
        : combined

      if (isVoice) {
        this.inSpeech = true
        this.silenceMs = 0
        const preRollMs = Math.round((this.preRoll.length / TARGET_SAMPLE_RATE) * 1000)
        this.speechStartMs = Math.max(0, this.currentElapsedMs() - preRollMs)
        this.speechChunks = [new Float32Array(this.preRoll), samples]
        this.speechSamples = this.preRoll.length + samples.length
        this.preRoll = new Float32Array(0)
      }
    } else {
      this.speechChunks.push(samples)
      this.speechSamples += samples.length
      if (isVoice) {
        this.silenceMs = 0
      } else {
        this.silenceMs += frameMs
      }

      const speechMs = (this.speechSamples / TARGET_SAMPLE_RATE) * 1000
      const shouldFlush =
        (this.silenceMs >= SILENCE_SPLIT_MS && speechMs >= MIN_SPEECH_MS)
        || (speechMs >= SOFT_SPLIT_MS && rms < threshold * 1.15)
        || speechMs >= MAX_SEGMENT_MS

      if (shouldFlush) {
        this.flushCurrentSpeech()
      }
    }

    this.recordedSamplesTotal += samples.length
  }

  flushCurrentSpeech() {
    if (!this.inSpeech || this.speechChunks.length === 0) return
    const merged = concatFloat32(this.speechChunks)
    const startMs = this.speechStartMs
    const durationMs = Math.round((merged.length / TARGET_SAMPLE_RATE) * 1000)
    const endMs = startMs + durationMs

    this.speechChunks = []
    this.speechSamples = 0
    this.inSpeech = false
    this.silenceMs = 0

    if (durationMs < 350) return
    const wavBytes = encodeWav16k(merged)
    if (typeof this.onChunk === 'function') {
      this.onChunk({
        audioBase64: bytesToBase64(wavBytes),
        startMs,
        endMs,
        durationMs,
      })
    }
  }

  pause() {
    if (!this.running || this.paused) return
    this.flushCurrentSpeech()
    this.paused = true
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        try { track.enabled = false } catch {}
      }
    }
    if (this.audioCtx && typeof this.audioCtx.suspend === 'function' && this.audioCtx.state === 'running') {
      try { void this.audioCtx.suspend().catch(() => {}) } catch {}
    }
    if (typeof this.onLevel === 'function') this.onLevel(0, this.currentElapsedMs())
  }

  async resume() {
    if (!this.running || !this.paused) return
    const tracks = this.stream ? this.stream.getAudioTracks() : []
    const hasLiveTrack = tracks.some((t) => t && t.readyState === 'live')
    if (!hasLiveTrack) {
      throw new Error('MIC_STREAM_ENDED')
    }
    for (const track of tracks) {
      try { track.enabled = true } catch {}
    }
    if (this.audioCtx && typeof this.audioCtx.resume === 'function' && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume()
    }
    this.paused = false
  }

  async stop() {
    this.running = false
    this.paused = false
    this.flushCurrentSpeech()
    if (typeof this.onLevel === 'function') this.onLevel(0, this.currentElapsedMs())
    try { this.processor?.disconnect() } catch {}
    try { this.source?.disconnect() } catch {}
    try { this.muteGain?.disconnect() } catch {}
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop() } catch {}
      }
    }
    if (this.audioCtx) {
      try { await this.audioCtx.close() } catch {}
    }
    this.stream = null
    this.audioCtx = null
    this.source = null
    this.processor = null
    this.muteGain = null
  }
}

/**
 * List available audio input devices (best-effort).
 */
export async function listMicrophones() {
  try {
    if (!navigator?.mediaDevices?.enumerateDevices) return []
    const devices = await navigator.mediaDevices.enumerateDevices()
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${idx + 1}`,
      }))
  } catch {
    return []
  }
}
