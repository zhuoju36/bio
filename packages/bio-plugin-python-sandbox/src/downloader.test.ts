import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  defaultPyodideBaseUrl,
  installPyodideRuntime,
  normalizePyodideBaseUrl,
  PYODIDE_BASE_URL_ENV,
} from './downloader.ts'

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

describe('installPyodideRuntime downloader & SHA-256 verification', () => {
  it('validates baseUrl protocol (allows https and local loopback, rejects plain remote http)', () => {
    assert.equal(
      normalizePyodideBaseUrl('https://mirror.example.com/pyodide'),
      'https://mirror.example.com/pyodide/',
    )
    assert.equal(
      normalizePyodideBaseUrl('http://127.0.0.1:8080/pyodide/'),
      'http://127.0.0.1:8080/pyodide/',
    )
    assert.throws(() => normalizePyodideBaseUrl('http://evil.example.com/pyodide'))
    assert.throws(() => normalizePyodideBaseUrl('file:///etc/passwd'))
    assert.equal(
      defaultPyodideBaseUrl('0.27.5', { [PYODIDE_BASE_URL_ENV]: 'https://cdn.local/py' }),
      'https://cdn.local/py/',
    )
  })

  it('downloads core assets + numpy wheel, verifies SHA-256 from pyodide-lock.json, and commits atomically', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bio-pyodide-dl-'))
    const targetDir = join(root, '0.27.5')
    try {
      const numpyContent = 'fake-numpy-wheel-binary-bytes'
      const numpySha = sha256(numpyContent)
      const lockJson = JSON.stringify({
        packages: {
          numpy: {
            file_name: 'numpy-2.0.2-cp312-cp312-pyodide.whl',
            sha256: numpySha,
          },
        },
      })
      const files: Record<string, string> = {
        'pyodide.mjs': 'export async function loadPyodide() {}',
        'pyodide.asm.js': '// asm js',
        'pyodide.asm.wasm': '\0asm\x01\x00\x00\x00',
        'python_stdlib.zip': 'PK\x03\x04stdlib',
        'pyodide-lock.json': lockJson,
        'numpy-2.0.2-cp312-cp312-pyodide.whl': numpyContent,
      }
      const stages: string[] = []
      const res = await installPyodideRuntime({
        version: '0.27.5',
        targetDir,
        baseUrl: 'https://mirror.example.com/pyodide/',
        includeNumpy: true,
        onProgress: (p) => stages.push(p.stage),
        fetchImpl: async (url) => {
          const name = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
          const body = files[name]
          if (body === undefined) {
            return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
          }
          const buf = Buffer.from(body, 'utf8')
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
          }
        },
      })

      assert.equal(res.ok, true)
      assert.equal(res.files.length, 6)
      assert.equal(res.status.ready, true)
      assert.equal(res.status.numpyAvailable, true)
      assert.ok(stages.includes('start'))
      assert.ok(stages.includes('downloading'))
      assert.ok(stages.includes('verifying'))
      assert.ok(stages.includes('committing'))
      assert.ok(stages.includes('done'))
      assert.equal(existsSync(join(targetDir, 'numpy-2.0.2-cp312-cp312-pyodide.whl')), true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects tampered numpy SHA-256 and leaves zero partial cache on failure', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bio-pyodide-dl-fail-'))
    const targetDir = join(root, '0.27.5')
    try {
      const lockJson = JSON.stringify({
        packages: {
          numpy: {
            file_name: 'numpy-2.0.2.whl',
            sha256: 'a'.repeat(64),
          },
        },
      })
      const files: Record<string, string> = {
        'pyodide.mjs': 'mjs',
        'pyodide.asm.js': 'js',
        'pyodide.asm.wasm': 'wasm',
        'python_stdlib.zip': 'zip',
        'pyodide-lock.json': lockJson,
        'numpy-2.0.2.whl': 'tampered-wheel',
      }
      await assert.rejects(
        () =>
          installPyodideRuntime({
            version: '0.27.5',
            targetDir,
            baseUrl: 'https://mirror.example.com/pyodide/',
            includeNumpy: true,
            fetchImpl: async (url) => {
              const name = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
              const buf = Buffer.from(files[name] ?? '', 'utf8')
              return {
                ok: true,
                status: 200,
                arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
              }
            },
          }),
        /SHA-256 校验失败/,
      )
      assert.equal(existsSync(targetDir), false, '失败后目标缓存目录不应被半残文件污染')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
