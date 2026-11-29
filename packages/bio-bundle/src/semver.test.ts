import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  compareSemver,
  isValidSemverRange,
  parseSemver,
  satisfiesSemverRange,
} from './semver.ts'

test('semver：解析合法版本与预发布标识', () => {
  assert.deepEqual(parseSemver('0.1.0'), { major: 0, minor: 1, patch: 0, prerelease: [] })
  assert.deepEqual(parseSemver('12.34.56-beta.2'), {
    major: 12,
    minor: 34,
    patch: 56,
    prerelease: ['beta', '2'],
  })
  assert.deepEqual(parseSemver('1.0.0+build.7'), { major: 1, minor: 0, patch: 0, prerelease: [] })
})

test('semver：拒绝非法版本', () => {
  for (const input of ['', 'v1.0.0', '1.0', '1.0.0.0', '01.0.0', '1.0.0-', '1.0.0+', 'a.b.c']) {
    assert.equal(parseSemver(input), null, JSON.stringify(input))
  }
})

test('semver：预发布版本小于同号正式版', () => {
  const release = parseSemver('1.0.0')
  const beta = parseSemver('1.0.0-beta.1')
  const alpha = parseSemver('1.0.0-alpha.10')
  assert.ok(release !== null && beta !== null && alpha !== null)
  assert.equal(compareSemver(release, beta), 1)
  assert.equal(compareSemver(beta, release), -1)
  assert.equal(compareSemver(alpha, beta), -1)
  assert.equal(compareSemver(parseSemver('1.0.0')!, parseSemver('1.0.0')!), 0)
})

test('semver：^ 按最左非零位取上界', () => {
  assert.equal(satisfiesSemverRange('1.2.3', '^1.2.0'), true)
  assert.equal(satisfiesSemverRange('1.9.9', '^1.2.0'), true)
  assert.equal(satisfiesSemverRange('2.0.0', '^1.2.0'), false)
  assert.equal(satisfiesSemverRange('0.2.5', '^0.2.3'), true)
  assert.equal(satisfiesSemverRange('0.3.0', '^0.2.3'), false)
  assert.equal(satisfiesSemverRange('0.0.3', '^0.0.3'), true)
  assert.equal(satisfiesSemverRange('0.0.4', '^0.0.3'), false)
})

test('semver：~ 比较符、精确版本与 *', () => {
  assert.equal(satisfiesSemverRange('1.2.9', '~1.2.3'), true)
  assert.equal(satisfiesSemverRange('1.3.0', '~1.2.3'), false)
  assert.equal(satisfiesSemverRange('0.1.2', '>=0.1.0 <0.2.0'), true)
  assert.equal(satisfiesSemverRange('0.2.0', '>=0.1.0 <0.2.0'), false)
  assert.equal(satisfiesSemverRange('0.1.0', '=0.1.0'), true)
  assert.equal(satisfiesSemverRange('0.1.1', '0.1.0'), false)
  assert.equal(satisfiesSemverRange('9.9.9', '*'), true)
})

test('semver：|| 任一备选满足即可', () => {
  assert.equal(satisfiesSemverRange('0.3.0', '^0.1.0 || ^0.3.0'), true)
  assert.equal(satisfiesSemverRange('0.2.0', '^0.1.0 || ^0.3.0'), false)
})

test('semver：非法区间和非法版本返回 false / 非法区间标识', () => {
  for (const range of ['', '>=' , 'not-a-range', '^x.y.z', '>=1.0.0 ||']) {
    assert.equal(isValidSemverRange(range), false, range)
    assert.equal(satisfiesSemverRange('1.0.0', range), false, range)
  }
  assert.equal(isValidSemverRange('>=0.1.0 <0.2.0'), true)
  assert.equal(satisfiesSemverRange('not-a-version', '>=0.1.0'), false)
})
