import test from 'node:test'
import assert from 'node:assert/strict'
import { collect } from './sync-pi-packages.mjs'

test('collects all pages, filters the exact keyword and ranks by monthly downloads', async () => {
  const names = ['small', 'other', 'large']
  const result = await collect(async offset => ({
    total: 3, objects: [{ package: { name: names[offset], version: '1.0.0', keywords: offset === 1 ? [] : ['pi-package'] }, downloads: { monthly: offset } }],
  }))
  assert.deepEqual(result.map(p => p.name), ['large', 'small'])
  await assert.rejects(collect(async () => ({total: 1, objects: []})), /Incomplete/)
})
