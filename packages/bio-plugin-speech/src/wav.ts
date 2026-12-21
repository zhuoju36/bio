import { SpeechError } from './errors.ts'

/** 解析出来的规范 WAV 元信息。 */
export interface WavInfo {
  readonly sampleRate: number
  readonly channels: number
  readonly bitsPerSample: number
  readonly durationSeconds: number
}

export interface WavLimits {
  readonly maxDurationSeconds: number
  readonly maxBytes: number
}

function ascii(view: DataView, offset: number, length: number): string {
  let text = ''
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index))
  }
  return text
}

/**
 * 校验浏览器生成的规范 WAV：RIFF/WAVE、PCM、单声道、16 kHz、16-bit。
 *
 * 只接受这一种格式是有意的：客户端用 WebAudio 统一重采样，服务端不必
 * 依赖 ffmpeg；任何其它格式都在发请求前拒绝，而不是把解码问题带到供应商。
 */
export function validateWav(bytes: Uint8Array, limits: WavLimits): WavInfo {
  if (bytes.byteLength > limits.maxBytes) {
    throw new SpeechError(
      'invalid-audio',
      413,
      `录音超过 ${Math.round(limits.maxBytes / 1024 / 1024)} MB 上限。`,
    )
  }
  if (bytes.byteLength < 44) {
    throw new SpeechError('invalid-audio', 400, '录音不是完整的 WAV 文件。')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (ascii(view, 0, 4) !== 'RIFF' || ascii(view, 8, 4) !== 'WAVE') {
    throw new SpeechError('invalid-audio', 400, '录音不是有效的 WAV 文件（缺少 RIFF/WAVE）。')
  }

  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | undefined
  let dataBytes: number | undefined
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(view, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (body + size > bytes.byteLength) {
      throw new SpeechError('invalid-audio', 400, 'WAV 分块长度越界。')
    }
    if (id === 'fmt ' && size >= 16) {
      const audioFormat = view.getUint16(body, true)
      if (audioFormat !== 1) {
        throw new SpeechError('invalid-audio', 400, '录音必须是 PCM 编码的 WAV。')
      }
      format = {
        audioFormat,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      dataBytes = size
    }
    offset = body + size + (size % 2)
  }

  if (format === undefined || dataBytes === undefined) {
    throw new SpeechError('invalid-audio', 400, 'WAV 缺少 fmt 或 data 分块。')
  }
  if (
    format.audioFormat !== 1 ||
    format.channels !== 1 ||
    format.sampleRate !== 16000 ||
    format.bitsPerSample !== 16
  ) {
    throw new SpeechError('invalid-audio', 400, '录音必须是单声道、16 kHz、16-bit PCM WAV。')
  }
  if (dataBytes <= 0 || dataBytes % 2 !== 0) {
    throw new SpeechError('invalid-audio', 400, '录音数据为空或长度不合法。')
  }

  const durationSeconds = dataBytes / (format.sampleRate * format.channels * 2)
  if (durationSeconds > limits.maxDurationSeconds) {
    throw new SpeechError(
      'invalid-audio',
      400,
      `录音超过 ${limits.maxDurationSeconds} 秒上限。`,
    )
  }
  return {
    sampleRate: format.sampleRate,
    channels: format.channels,
    bitsPerSample: format.bitsPerSample,
    durationSeconds,
  }
}
