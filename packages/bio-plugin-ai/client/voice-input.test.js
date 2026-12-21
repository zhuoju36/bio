import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeWav16, isVoiceCaptureSupported, VOICE_SAMPLE_RATE } from './voice-input.js'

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
