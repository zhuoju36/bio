import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDefaultPvProject, derivePvProject } from '@building-in-one/bio-pv-core'
import * as THREE from 'three'

import {
  createPvSceneProvider,
  PV_CONTENT_NAME,
  PV_GROUP_NAME,
  PV_MODULES_NAME,
  PV_ROOFS_NAME,
  PV_SCENE_PROVIDER_ID,
} from '../scene-provider.js'

function createSession() {
  const listeners = new Set()
  let project = createDefaultPvProject()
  let derived = derivePvProject(project)
  return {
    getProject: () => project,
    getDerived: () => derived,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setProject(next) {
      project = next
      derived = derivePvProject(next)
      for (const listener of [...listeners]) listener()
    },
  }
}

test('场景 provider：按会话中的已校验项目建屋面 / 组件，并在项目变化后重建', () => {
  const session = createSession()
  const scene = new THREE.Scene()
  const ownership = {
    added: [],
    released: [],
    add(resource) {
      this.added.push(resource)
    },
    release(resource) {
      this.released.push(resource)
    },
  }
  let renders = 0
  const provider = createPvSceneProvider({ session })
  assert.equal(provider.id, PV_SCENE_PROVIDER_ID)
  provider.build({
    scene,
    units: { length: 'mm' },
    ownership,
    requestRender: () => {
      renders += 1
    },
  })
  const root = scene.getObjectByName(PV_GROUP_NAME)
  assert.ok(root)
  const content = root.getObjectByName(PV_CONTENT_NAME)
  assert.ok(content)
  assert.ok(content.getObjectByName(PV_ROOFS_NAME))
  const modules = content.getObjectByName(PV_MODULES_NAME)
  assert.ok(modules)
  const mesh = modules.getObjectByName('bio-plugin-pv-layout.modules.mesh')
  assert.equal(mesh.geometry.getAttribute('position').count, 18 * 6)
  assert.equal(provider.stats().moduleCount, 18)
  assert.ok(provider.stats().previewScale > 0)
  assert.equal(ownership.added.length > 0, true)
  assert.ok(renders >= 1)

  const next = createDefaultPvProject()
  const changed = structuredClone(next)
  changed.arrays[0].columns = 4
  session.setProject(changed)
  assert.equal(provider.stats().moduleCount, 12)
  const rebuilt = root.getObjectByName(PV_CONTENT_NAME)
  const rebuiltMesh = rebuilt
    .getObjectByName(PV_MODULES_NAME)
    .getObjectByName('bio-plugin-pv-layout.modules.mesh')
  assert.equal(rebuiltMesh.geometry.getAttribute('position').count, 12 * 6)
  assert.equal(ownership.released.length > 0, true)

  provider.dispose()
  assert.equal(scene.getObjectByName(PV_GROUP_NAME), undefined)
})
