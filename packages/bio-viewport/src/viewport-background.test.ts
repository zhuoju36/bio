/**
 * 视口背景应用 helper 的契约测试（假 scene / renderer / 容器，无 WebGL）。
 *
 * 覆盖：default 恢复各视图现状、自定义纯色覆盖、旧纹理释放、tone 属性、
 * 清屏色/容器底色/重绘请求同步、相同偏好空操作、释放幂等、缺省端口不崩。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import { VIEWPORT_BACKGROUND_TONE_ATTRIBUTE } from './viewport-background-preference.ts'
import {
  type ViewportBackgroundDefaults,
  createViewportBackgroundController,
} from './viewport-background.ts'

interface DisposableTexture {
  isTexture: true
  dispose(): void
}

function createFakeRoot() {
  const attributes = new Map<string, string>()
  return {
    attributes,
    setAttribute(name: string, value: string): void {
      attributes.set(name, value)
    },
  }
}

function createFakeRenderer() {
  const calls: { color: unknown; alpha: number | undefined }[] = []
  return {
    calls,
    setClearColor(color: unknown, alpha?: number): void {
      calls.push({ color, alpha })
    },
  }
}

/** 每次返回一张可释放的新纹理（模拟结构视口的渐变 CanvasTexture）。 */
function createTextureFactory() {
  const created: DisposableTexture[] = []
  let disposed = 0
  return {
    created,
    get disposed() {
      return disposed
    },
    factory: (): DisposableTexture => {
      const texture: DisposableTexture = {
        isTexture: true,
        dispose(): void {
          disposed += 1
        },
      }
      created.push(texture)
      return texture
    },
  }
}

test('apply(default)：恢复默认背景、清屏色、容器底色、tone 与首帧请求', () => {
  const scene = { background: null as unknown }
  const renderer = createFakeRenderer()
  const container = { style: { backgroundColor: '' } }
  const root = createFakeRoot()
  const textures = createTextureFactory()
  let renders = 0
  const defaults: ViewportBackgroundDefaults = {
    createSceneBackground: textures.factory,
    clearColor: 0x0b1015,
    cssBackground: '#0b1015',
    tone: 'dark',
  }
  const controller = createViewportBackgroundController({
    scene,
    renderer,
    container,
    root,
    defaults,
    requestRender: () => {
      renders += 1
    },
  })

  const tone = controller.apply('default')
  assert.equal(tone, 'dark')
  assert.equal(controller.tone, 'dark')
  assert.equal(controller.preference, 'default')
  assert.equal(textures.created.length, 1)
  assert.equal(scene.background, textures.created[0])
  assert.equal(renderer.calls.length, 1)
  assert.equal(renderer.calls[0]?.color, 0x0b1015)
  assert.equal(renderer.calls[0]?.alpha, 1)
  assert.equal(container.style.backgroundColor, '#0b1015')
  assert.equal(root.attributes.get(VIEWPORT_BACKGROUND_TONE_ATTRIBUTE), 'dark')
  assert.equal(renders, 1)
})

test('apply(custom)：纯色覆盖 scene/renderer/容器，浅色背景切 tone，旧纹理释放', () => {
  const scene = { background: null as unknown }
  const renderer = createFakeRenderer()
  const container = { style: { backgroundColor: '' } }
  const root = createFakeRoot()
  const textures = createTextureFactory()
  let renders = 0
  const controller = createViewportBackgroundController({
    scene,
    renderer,
    container,
    root,
    defaults: {
      createSceneBackground: textures.factory,
      clearColor: 0x0d1218,
      cssBackground: '#0d1218',
      tone: 'dark',
    },
    requestRender: () => {
      renders += 1
    },
  })
  controller.apply('default')

  const lightTone = controller.apply('#F0F0F0')
  assert.equal(lightTone, 'light')
  assert.equal(controller.preference, '#f0f0f0')
  assert.ok(scene.background instanceof THREE.Color)
  assert.equal((scene.background as THREE.Color).getHexString(), 'f0f0f0')
  assert.equal(renderer.calls.at(-1)?.color, '#f0f0f0')
  assert.equal(container.style.backgroundColor, '#f0f0f0')
  assert.equal(root.attributes.get(VIEWPORT_BACKGROUND_TONE_ATTRIBUTE), 'light')
  assert.equal(textures.disposed, 1, '切到纯色时必须释放旧的渐变纹理')
  assert.equal(renders, 2)

  const darkTone = controller.apply('#101010')
  assert.equal(darkTone, 'dark')
  assert.equal(renderer.calls.at(-1)?.color, '#101010')
  assert.equal(root.attributes.get(VIEWPORT_BACKGROUND_TONE_ATTRIBUTE), 'dark')

  // 回到 default：重新构造默认背景，并恢复清屏色/容器底色/tone。
  const before = textures.created.length
  assert.equal(controller.apply('default'), 'dark')
  assert.equal(textures.created.length, before + 1)
  assert.equal(scene.background, textures.created.at(-1))
  assert.equal(renderer.calls.at(-1)?.color, 0x0d1218)
  assert.equal(container.style.backgroundColor, '#0d1218')
  assert.equal(root.attributes.get(VIEWPORT_BACKGROUND_TONE_ATTRIBUTE), 'dark')
})

test('apply：相同偏好重复调用是空操作（不重建纹理、不重复请求重绘）', () => {
  const scene = { background: null as unknown }
  const textures = createTextureFactory()
  let renders = 0
  const controller = createViewportBackgroundController({
    scene,
    container: { style: { backgroundColor: '' } },
    defaults: {
      createSceneBackground: textures.factory,
      clearColor: 0x0b1015,
      cssBackground: '#0b1015',
      tone: 'dark',
    },
    requestRender: () => {
      renders += 1
    },
  })
  controller.apply('default')
  controller.apply('default')
  controller.apply('#000000')
  controller.apply('#000000')
  assert.equal(textures.created.length, 1)
  assert.equal(renders, 2)
})

test('apply：renderer/container/root 缺省时不崩；非法偏好回退 default', () => {
  const scene = { background: null as unknown }
  const defaults: ViewportBackgroundDefaults = {
    createSceneBackground: () => null,
    clearColor: 0x0b1015,
    cssBackground: '#0b1015',
    tone: 'dark',
  }
  const controller = createViewportBackgroundController({ scene, defaults })
  assert.doesNotThrow(() => controller.apply('#F0F0F0'))
  assert.equal(controller.tone, 'light')
  // `#${string}` 放行非法后缀；应用到场景前必须规范化回 default。
  assert.doesNotThrow(() => controller.apply('#not-a-color'))
  assert.equal(controller.preference, 'default')
  assert.equal(controller.tone, 'dark')
  assert.equal(scene.background, null)
})

test('dispose：释放当前背景、解引用并幂等；之后 apply 不再生效', () => {
  const scene = { background: null as unknown }
  const textures = createTextureFactory()
  const controller = createViewportBackgroundController({
    scene,
    container: { style: { backgroundColor: '' } },
    defaults: {
      createSceneBackground: textures.factory,
      clearColor: 0x0b1015,
      cssBackground: '#0b1015',
      tone: 'dark',
    },
  })
  controller.apply('default')
  assert.equal(textures.disposed, 0)
  controller.dispose()
  assert.equal(scene.background, null)
  assert.equal(textures.disposed, 1)
  controller.dispose()
  assert.equal(textures.disposed, 1, '重复 dispose 不能重复释放')
  controller.apply('#F0F0F0')
  assert.equal(scene.background, null, 'dispose 后 apply 必须失效')
  assert.equal(controller.tone, 'dark')
})

test('替换已被外部预置的背景纹理时也会释放（旧渐变不泄漏）', () => {
  const preexisting = createTextureFactory()
  const scene = { background: preexisting.factory() as unknown }
  const controller = createViewportBackgroundController({
    scene,
    defaults: {
      createSceneBackground: preexisting.factory,
      clearColor: 0x0b1015,
      cssBackground: '#0b1015',
      tone: 'dark',
    },
  })
  controller.apply('default')
  assert.equal(preexisting.disposed, 1)
})
