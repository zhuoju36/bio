/**
 * 拖放来源纯逻辑测试（M3）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import {
  dropSourceForFile,
  droppedSourceForOpen,
  firstDroppedFile,
  hasFileDrag,
} from '../public/file-drop.js'

test('拖放错误文案：英文 locale 下为英文，切回中文恢复', async () => {
  setLocale('en-US')
  try {
    await assert.rejects(() => dropSourceForFile(null), /not a file/u)
    await assert.rejects(
      () => dropSourceForFile({ name: 'a.bin' }),
      /cannot read the contents/u,
    )
  } finally {
    setLocale('zh-CN')
  }
  await assert.rejects(() => dropSourceForFile(null), /拖放的不是文件/u)
})

function fakeFile(name: string, text: string): unknown {
  return {
    name,
    async arrayBuffer() {
      return new TextEncoder().encode(text).buffer
    },
  }
}

test('hasFileDrag：只认 dataTransfer.types 含 Files', () => {
  assert.equal(hasFileDrag({ dataTransfer: { types: ['Files'] } }), true)
  assert.equal(hasFileDrag({ dataTransfer: { types: ['text/plain'] } }), false)
  assert.equal(hasFileDrag({}), false)
  assert.equal(hasFileDrag(null), false)
})

test('firstDroppedFile：取第一个文件，空列表 / 无事件返回 null', () => {
  const file = fakeFile('a.json', '{}')
  assert.equal(firstDroppedFile({ dataTransfer: { files: [file] } }), file)
  assert.equal(firstDroppedFile({ dataTransfer: { files: [] } }), null)
  assert.equal(firstDroppedFile({}), null)
  assert.equal(firstDroppedFile(null), null)
})

test('dropSourceForFile：localFiles + pathForFile → path；否则上传字节', async () => {
  const file = fakeFile('a.json', '{"x":1}')
  assert.deepEqual(
    await dropSourceForFile(file, {
      localFiles: true,
      pathForFile: () => '/home/a.json',
    }),
    { kind: 'path', name: 'a.json', path: '/home/a.json' },
  )
  // 没有本机能力：即便壳给了路径也不接受，退回上传。
  const uploaded = await dropSourceForFile(file, {
    localFiles: false,
    pathForFile: () => '/home/a.json',
  })
  assert.equal(uploaded.kind, 'upload')
  if (uploaded.kind === 'upload') {
    assert.equal(new TextDecoder().decode(uploaded.bytes), '{"x":1}')
  }
  // 取路径抛异常 / 空串 → 上传。
  for (const pathForFile of [
    () => {
      throw new Error('old electron')
    },
    () => '',
  ]) {
    const fallback = await dropSourceForFile(file, { localFiles: true, pathForFile })
    assert.equal(fallback.kind, 'upload')
  }
})

test('droppedSourceForOpen：文件命令可消费的来源', () => {
  assert.deepEqual(droppedSourceForOpen({ kind: 'path', path: ' /x/a.json ', name: 'a.json' }), {
    kind: 'path',
    path: '/x/a.json',
    name: 'a.json',
  })
  assert.deepEqual(
    droppedSourceForOpen({ kind: 'upload', name: 'a.json', bytes: new TextEncoder().encode('{}') }),
    { kind: 'upload', name: 'a.json', text: '{}' },
  )
  assert.equal(droppedSourceForOpen({ kind: 'path', path: '' }), null)
  assert.equal(droppedSourceForOpen(null), null)
})
