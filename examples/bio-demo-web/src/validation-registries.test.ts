import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructSpecializationRegistry } from '@building-in-one/bio-struct-analysis'

import { validationRegistriesFromContext } from './validation-registries.ts'

test('特化注册表探测：缺失/undefined/畸形形状都返回 undefined，不抛异常', () => {
  assert.equal(validationRegistriesFromContext(undefined), undefined)
  assert.equal(validationRegistriesFromContext(null), undefined)
  assert.equal(validationRegistriesFromContext({}), undefined)
  assert.equal(validationRegistriesFromContext({ structSpecializations: undefined }), undefined)
  assert.equal(
    validationRegistriesFromContext({ structSpecializations: { has: () => true } }),
    undefined,
    '缺 findGroupKind/groupKinds 的半个注册表不能传下去',
  )
  const throwing = {
    get structSpecializations(): never {
      throw new Error('服务读取失败')
    },
  }
  assert.equal(validationRegistriesFromContext(throwing), undefined)
})

test('特化注册表探测：真实注册表原样传给校验器', () => {
  const specializations = new StructSpecializationRegistry()
  const registries = validationRegistriesFromContext({ structSpecializations: specializations })
  assert.equal(registries?.specializations, specializations)
})
