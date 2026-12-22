import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blobToWav,
  createBrowserVoiceCapture,
  encodeWav16,
  isVoiceCaptureSupported,
  VOICE_SAMPLE_RATE,
} from './voice-input.js'

function ascii(view, offset, length) {
  let text = ''
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index))
  }
  return text
}

test('WAV 编码：16 kHz 单声道 PCM、头字段与长度正确、样本削波', () => {
  const wav = encodeWav16(new Float32Array([0, 0.5, -0.5, 2, -2, Number.NaN]))
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  assert.equal(ascii(view, 0, 4), 'RIFF')
  assert.equal(ascii(view, 8, 4), 'WAVE')
  assert.equal(ascii(view, 12, 4), 'fmt ')
  assert.equal(view.getUint16(20, true), 1, 'PCM')
  assert.equal(view.getUint16(22, true), 1, '单声道')
  assert.equal(view.getUint32(24, true), VOICE_SAMPLE_RATE)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(ascii(view, 36, 4), 'data')
  assert.equal(view.getUint32(40, true), 12)
  assert.equal(wav.byteLength, 56)
  assert.equal(view.getInt16(44, true), 0)
  assert.equal(view.getInt16(46, true), 16384)
  assert.equal(view.getInt16(48, true), -16383)
  assert.equal(view.getInt16(50, true), 32767)
  assert.equal(view.getInt16(52, true), -32767)
  assert.equal(view.getInt16(54, true), 0)
})

test('浏览器能力探测：缺 API 或非安全上下文时明确不可用', () => {
  assert.equal(isVoiceCaptureSupported({}), false)
  const supported = {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: () => {} } },
    MediaRecorder: class {},
    Blob: class {},
    AudioContext: class {},
    OfflineAudioContext: class {},
  }
  assert.equal(isVoiceCaptureSupported(supported), true)
  assert.equal(isVoiceCaptureSupported({ ...supported, isSecureContext: false }), false)
  assert.equal(
    isVoiceCaptureSupported({ ...supported, OfflineAudioContext: undefined }),
    false,
  )
})


function recordingScope(options = {}) {
  const tracks = []
  const recorders = []
  let calls = 0
  const makeStream = () => {
    const track = {
      stopCalls: 0,
      stop() {
        this.stopCalls += 1
      },
    }
    tracks.push(track)
    return { getTracks: () => [track], track }
  }
  class FakeMediaRecorder {
    static isTypeSupported() {
      return false
    }
    constructor(stream, recorderOptions) {
      this.stream = stream
      this.mimeType = 'audio/webm'
      this.state = 'inactive'
      this.listeners = new Map()
      this.recorderOptions = recorderOptions
      recorders.push(this)
    }
    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? []
      list.push(listener)
      this.listeners.set(type, list)
    }
    emit(type, event = {}) {
      for (const listener of this.listeners.get(type) ?? []) listener(event)
    }
    start() {
      this.state = 'recording'
    }
    stop() {
      this.state = 'inactive'
      this.emit('stop')
    }
  }
  const scope = {
    isSecureContext: true,
    navigator: {
      mediaDevices: {
        getUserMedia: () => {
          calls += 1
          if (options.getUserMedia !== undefined) return options.getUserMedia(calls, makeStream)
          return Promise.resolve(makeStream())
        },
      },
    },
    MediaRecorder: FakeMediaRecorder,
    Blob: class {},
    AudioContext: class {},
    OfflineAudioContext: class {},
  }
  return { scope, tracks, recorders }
}

test('录音：阻止重入 start；取消等待中的启动后可重新开始且释放旧流', async () => {
  let resolveFirst
  const firstPermission = new Promise((resolve) => {
    resolveFirst = resolve
  })
  let pendingStream
  const { scope, tracks } = recordingScope({
    getUserMedia: (call, makeStream) => {
      if (call === 1) {
        pendingStream = makeStream()
        return firstPermission.then(() => pendingStream)
      }
      return Promise.resolve(makeStream())
    },
  })
  const capture = createBrowserVoiceCapture({ scope })

  const firstStart = capture.start()
  await assert.rejects(capture.start(), /录音已开始/, 'start 重入必须直接拒绝')
  await capture.cancel()
  resolveFirst()
  await assert.rejects(firstStart, /录音已取消/, '取消后旧的 getUserMedia 结果不得挂到新会话')
  assert.equal(tracks[0].stopCalls, 1, '旧流必须被释放')

  await capture.start()
  await capture.cancel()
  assert.equal(tracks[1].stopCalls, 1)
})

test('录音：MediaRecorder error 立即释放音轨并让 finish 报错', async () => {
  const { scope, tracks, recorders } = recordingScope()
  const capture = createBrowserVoiceCapture({ scope })
  await capture.start()
  const recorder = recorders[0]
  assert.ok(recorder)
  const failure = new Error('麦克风被拔出')
  recorder.emit('error', { error: failure })
  assert.equal(tracks[0].stopCalls, 1, 'error 事件必须立即停止音轨')

  await assert.rejects(capture.finish(), /麦克风被拔出/)
  assert.equal(tracks[0].stopCalls, 1)
})

test('录音：没有音频片段时给出可读的空 buffer 错误', async () => {
  const { scope, tracks } = recordingScope()
  const capture = createBrowserVoiceCapture({ scope })
  await capture.start()
  await assert.rejects(capture.finish(), /没有录到声音（录音数据为空）/)
  assert.equal(tracks[0].stopCalls, 1)
})

function wavScope({ decodedSeconds = 3, sampleRate = VOICE_SAMPLE_RATE } = {}) {
  const decoded = new Float32Array(Math.round(decodedSeconds * sampleRate))
  decoded.fill(0.25)
  class FakeAudioContext {
    async decodeAudioData() {
      return {
        numberOfChannels: 1,
        length: decoded.length,
        sampleRate,
        getChannelData: () => decoded,
      }
    }
    createBuffer(channels, length, rate) {
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: () => new Float32Array(length),
      }
    }
    async close() {}
  }
  class FakeOfflineAudioContext {
    constructor(channels, frameCount, rate) {
      this.frameCount = frameCount
      this.rate = rate
    }
    createBufferSource() {
      return { buffer: null, connect() {}, start() {} }
    }
    async startRendering() {
      const rendered = new Float32Array(this.frameCount)
      rendered.fill(0.25)
      return { getChannelData: () => rendered }
    }
  }
  return { AudioContext: FakeAudioContext, OfflineAudioContext: FakeOfflineAudioContext }
}

test('blobToWav：按 maxDurationSeconds 截断采样点数', async () => {
  const blob = { arrayBuffer: async () => new ArrayBuffer(16) }
  const scope = wavScope({ decodedSeconds: 3 })
  const wav = await blobToWav(blob, scope, 2)
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const expectedFrames = 2 * VOICE_SAMPLE_RATE
  assert.equal(view.getUint32(40, true), expectedFrames * 2)
  assert.equal(wav.byteLength, 44 + expectedFrames * 2)
})

test('blobToWav：空录音数据给出可读错误', async () => {
  const blob = { arrayBuffer: async () => new ArrayBuffer(0) }
  await assert.rejects(blobToWav(blob, wavScope(), 2), /没有录到声音（录音数据为空）/)
})
