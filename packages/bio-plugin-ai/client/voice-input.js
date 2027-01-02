/**
 * 语音输入的浏览器侧录音与 WAV 编码。
 *
 * 这层只负责“麦克风 → 16 kHz 单声道 16-bit PCM WAV”，不调用 ASR 服务、也不
 * 操作 AI 面板 DOM；面板持有状态机与请求。单独成模块是为了让浏览器 API
 * 的失败（权限 / 无设备 / 解码失败）有清晰边界，也方便未来其它输入入口复用。
 */

import { t } from './i18n.js'

export const VOICE_SAMPLE_RATE = 16000
export const VOICE_MAX_SECONDS = 120

/** 是否具备录音、解码与重采样所需的浏览器 API（安全上下文也是必要条件）。 */
export function isVoiceCaptureSupported(scope = globalThis) {
  try {
    if (scope?.isSecureContext === false) return false
    const mediaDevices = scope?.navigator?.mediaDevices
    const AudioCtx = scope?.AudioContext ?? scope?.webkitAudioContext
    const OfflineCtx = scope?.OfflineAudioContext ?? scope?.webkitOfflineAudioContext
    return (
      typeof mediaDevices?.getUserMedia === 'function' &&
      typeof scope?.MediaRecorder === 'function' &&
      typeof scope?.Blob === 'function' &&
      typeof AudioCtx === 'function' &&
      typeof OfflineCtx === 'function'
    )
  } catch {
    return false
  }
}

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index))
  }
}

/**
 * 把 [-1, 1] 的浮点样本编码为 16-bit 单声道 WAV。
 *
 * 导出为纯函数，测试无需浏览器即可覆盖头字段、长度与削波。
 */
export function encodeWav16(samples, sampleRate = VOICE_SAMPLE_RATE) {
  const frames = samples.length
  const dataBytes = frames * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataBytes, true)
  for (let index = 0; index < frames; index += 1) {
    const raw = Number.isFinite(samples[index]) ? samples[index] : 0
    const clamped = Math.max(-1, Math.min(1, raw))
    view.setInt16(44 + index * 2, Math.round(clamped * 0x7fff), true)
  }
  return new Uint8Array(buffer)
}

function pickMimeType(scope) {
  const Recorder = scope.MediaRecorder
  if (typeof Recorder?.isTypeSupported !== 'function') return ''
  for (const mime of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    try {
      if (Recorder.isTypeSupported(mime)) return mime
    } catch {
      // 某些浏览器在非安全上下文会让 isTypeSupported 抛错；继续试下一个。
    }
  }
  return ''
}

function stopTracks(stream) {
  try {
    for (const track of stream?.getTracks?.() ?? []) track.stop?.()
  } catch {
    // 释放麦克风失败不应遮蔽原始错误。
  }
}

export async function blobToWav(blob, scope, maxDurationSeconds = VOICE_MAX_SECONDS) {
  const AudioCtx = scope.AudioContext ?? scope.webkitAudioContext
  const OfflineCtx = scope.OfflineAudioContext ?? scope.webkitOfflineAudioContext
  const arrayBuffer = await blob.arrayBuffer()
  if (arrayBuffer.byteLength === 0) {
    throw new Error(t('ai.voice.error.empty-recording'))
  }
  const audioCtx = new AudioCtx()
  let decoded
  let mono
  try {
    decoded = await audioCtx.decodeAudioData(arrayBuffer)
    if (decoded === null || typeof decoded !== 'object') {
      throw new Error(t('ai.voice.error.decode'))
    }
    const channels = Math.max(1, decoded.numberOfChannels ?? 1)
    mono = audioCtx.createBuffer(1, decoded.length, decoded.sampleRate)
    const output = mono.getChannelData(0)
    for (let channel = 0; channel < channels; channel += 1) {
      const data = decoded.getChannelData(channel)
      const gain = 1 / channels
      for (let index = 0; index < output.length; index += 1) {
        output[index] += (data[index] ?? 0) * gain
      }
    }
  } finally {
    try {
      await audioCtx.close?.()
    } catch {
      // 关闭临时解码上下文失败不改变录音结果。
    }
  }
  if (mono === undefined) throw new Error(t('ai.voice.error.decode'))

  // 自动停止计时器可能与录音收尾有几毫秒抖动；按 maxDurationSeconds 在最前
  // 端截断采样点数，保证送出的 WAV 时长不超过服务端上限。
  const safeMaxSeconds =
    Number.isFinite(maxDurationSeconds) && maxDurationSeconds > 0
      ? maxDurationSeconds
      : VOICE_MAX_SECONDS
  const maxFrames = Math.max(1, Math.floor(safeMaxSeconds * VOICE_SAMPLE_RATE))
  const wantedFrames = Math.max(1, Math.ceil((mono.duration || 0) * VOICE_SAMPLE_RATE))
  const frameCount = Math.min(wantedFrames, maxFrames)
  const offline = new OfflineCtx(1, frameCount, VOICE_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = mono
  source.connect(offline.destination)
  source.start(0)
  const rendered = await offline.startRendering()
  let samples = rendered.getChannelData(0)
  if (samples.length === 0) throw new Error(t('ai.voice.error.no-speech'))
  if (samples.length > maxFrames) samples = samples.subarray(0, maxFrames)
  return encodeWav16(samples, VOICE_SAMPLE_RATE)
}

/**
 * 浏览器录音控制器。
 *
 * 每次录音创建一条新 capture；`finish()` 停止麦克风并返回 WAV 字节，`cancel()`
 * 丢弃本次录音并释放轨道。两条路径都必须能处理用户中途关面板/切页。
 */
export function createBrowserVoiceCapture({
  scope = globalThis,
  maxDurationSeconds = VOICE_MAX_SECONDS,
} = {}) {
  let stream = null
  let recorder = null
  let chunks = []
  let stopResolve = null
  let stopReject = null
  let stopPromise = null
  let recorderError = null
  let cancelled = false
  let starting = false
  let finishing = false
  /** 每次 start 递增；cancel 或新一轮 start 会让旧异步链路失效。 */
  let sessionToken = 0

  const ensureRecorder = () => {
    if (recorder === null) throw new Error(t('ai.voice.error.not-started'))
    return recorder
  }

  const resetStop = () => {
    stopPromise = null
    stopResolve = null
    stopReject = null
  }

  return {
    async start() {
      if (!isVoiceCaptureSupported(scope)) {
        throw new Error(t('ai.voice.error.unsupported'))
      }
      // 阻止重入：已有录音 / 正在申请麦克风时不再发起第二条流。
      if (starting || recorder !== null || stream !== null || stopPromise !== null) {
        throw new Error(t('ai.voice.error.already-started'))
      }
      const token = ++sessionToken
      starting = true
      cancelled = false
      recorderError = null
      chunks = []
      let acquired = null
      try {
        acquired = await scope.navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        })
      } catch (error) {
        if (token === sessionToken) starting = false
        throw error
      }
      // 等待授权期间被取消或已被新一轮 start 取代：释放这条流，绝不挂到共享状态。
      if (token !== sessionToken || cancelled) {
        stopTracks(acquired)
        if (token === sessionToken) starting = false
        throw new Error(t('ai.voice.error.cancelled'))
      }
      starting = false
      stream = acquired
      try {
        const mimeType = pickMimeType(scope)
        const options = mimeType === '' ? undefined : { mimeType }
        recorder = options === undefined ? new scope.MediaRecorder(stream) : new scope.MediaRecorder(stream, options)
        stopPromise = new Promise((resolve, reject) => {
          stopResolve = resolve
          stopReject = reject
        })
        // 取消时 finish() 可能根本没人 await；给同一个 promise 挂一个空的
        // 拒绝处理器，避免浏览器把它报成 unhandledrejection / pageerror。
        // finish() 仍然 await 原 promise，并照常拿到拒绝。
        stopPromise.catch(() => {})
        recorder.addEventListener('dataavailable', (event) => {
          if (event?.data && event.data.size > 0) chunks.push(event.data)
        })
        recorder.addEventListener('stop', () => {
          stopResolve?.(undefined)
        })
        recorder.addEventListener('error', (event) => {
          recorderError = event?.error ?? new Error(t('ai.voice.error.recording-failed'))
          // MediaRecorder 出错会自己停止，但不会释放麦克风；这里立即停轨，
          // 不让下一次录音或错误路径继续占着输入设备。
          stopTracks(stream)
          stream = null
          stopReject?.(recorderError)
        })
        recorder.start()
      } catch (error) {
        stopTracks(stream)
        stream = null
        recorder = null
        resetStop()
        throw error
      }
    },

    async finish() {
      const active = ensureRecorder()
      if (cancelled) throw new Error(t('ai.voice.error.cancelled'))
      if (finishing) throw new Error(t('ai.voice.error.finishing'))
      finishing = true
      const token = sessionToken
      try {
        try {
          if (active.state !== 'inactive') active.stop()
          await stopPromise
        } finally {
          stopTracks(stream)
          stream = null
          recorder = null
          resetStop()
        }
        if (recorderError !== null) throw recorderError
        if (cancelled || token !== sessionToken) {
          throw new Error(t('ai.voice.error.cancelled'))
        }
        if (chunks.length === 0) {
          throw new Error(t('ai.voice.error.empty-recording'))
        }
        const blob = new scope.Blob(chunks, { type: active.mimeType || 'audio/webm' })
        if (blob.size === 0) {
          throw new Error(t('ai.voice.error.empty-recording'))
        }
        const wav = await blobToWav(blob, scope, maxDurationSeconds)
        // 编码是异步的；期间若被取消，仍以“已取消”结束，不返回旧录音。
        if (cancelled || token !== sessionToken) {
          throw new Error(t('ai.voice.error.cancelled'))
        }
        return wav
      } finally {
        finishing = false
      }
    },

    async cancel() {
      cancelled = true
      sessionToken += 1
      starting = false
      const active = recorder
      recorder = null
      try {
        if (active !== null && active.state !== 'inactive') active.stop()
      } catch {
        // 已经停止的 recorder 不再 stop。
      }
      stopTracks(stream)
      stream = null
      chunks = []
      // 让一次尚未 resolve 的 finish 以“已取消”结束，而不是永远挂起。
      stopReject?.(new Error(t('ai.voice.error.cancelled')))
      resetStop()
    },

    dispose() {
      return this.cancel()
    },
  }
}
