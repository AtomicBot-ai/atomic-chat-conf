import assert from 'node:assert/strict'
import { test } from 'node:test'
import { syncQuants } from './sync-recommendation-quants.mjs'

const old = 'a'.repeat(40)
const head = 'b'.repeat(40)
const hash = 'c'.repeat(64)
const file = (path) => ({ rfilename: path, lfs: { size: 100, sha256: hash } })
const model = {
  kind: 'chat',
  format: 'gguf',
  definition: { model_name: 'owner/R', revision: old },
  variants: { recommended: { quant: 'Q4_K_M' }, engine: { files: ['q4.gguf'] } },
  files: [{ path: 'q4.gguf', size: 100, sha256: hash, model_id: 'owner/legacy', lazy_tensor_bytes: 20 }]
}
const catalog = {
  updated_at: 'before',
  models: { R: model, other: structuredClone(model), mlx: { kind: 'chat', format: 'mlx' } },
  collections: {
    recommended: { recommendations: [], tiers: { small: [{ model: 'R', variant: 'recommended' }] } },
    'staff-picks': { entries: [{ model: 'R' }, { model: 'mlx' }] }
  }
}

test('syncs only selected GGUF models once, preserving choices and pinned file evidence', async () => {
  const shards = [1, 2].map((n) => file(`Q8/run-0000${n}-of-00002.gguf`))
  const siblings = [
    shards[1],
    file('MTP/mtp.gguf'),
    file('q4.gguf'),
    file('mmproj-F16.gguf'),
    file('README.md'),
    shards[0]
  ]
  const requested = []
  const get = async (repo) => {
    requested.push(repo)
    return { sha: head, siblings }
  }
  const result = await syncQuants(catalog, get, assert.fail)
  assert.deepEqual(requested, ['owner/R'])
  assert.equal(result.added, 3)
  assert.equal(result.catalog.models.R.definition.revision, head)
  assert.deepEqual(result.catalog.models.R.files, [
    ...model.files,
    ...[...shards, file('mmproj-F16.gguf')].map((f) => ({
      path: f.rfilename,
      size: 100,
      sha256: hash
    }))
  ])
  assert.deepEqual(result.catalog.models.R.variants, model.variants)
  assert.deepEqual(result.catalog.collections, catalog.collections)
  assert.deepEqual(result.catalog.models.other, model)
  assert.equal(model.definition.revision, old)
  const again = await syncQuants(result.catalog, get, assert.fail)
  assert.equal(again.added, 0)
  assert.deepEqual(again.catalog, result.catalog)
})

test('an unrelated HF commit and a partially published or changed file plan preserve the previous catalog', async () => {
  const pinned = file('q4.gguf')
  for (const [siblings, expectedWarnings] of [
    [[pinned, file('README.md')], 0],
    [[pinned, file('model-00002-of-00002.gguf')], 1],
    [[file('new.gguf')], 1],
    [[{ ...pinned, lfs: { size: 100, sha256: 'd'.repeat(64) } }, file('new.gguf')], 1],
    [[pinned, { rfilename: 'new.gguf', size: 100 }], 1],
    [[pinned, file('../new.gguf')], 1]
  ]) {
    const warnings = []
    const result = await syncQuants(
      catalog,
      async () => ({ sha: head, siblings }),
      (msg) => warnings.push(msg)
    )
    assert.equal(warnings.length, expectedWarnings)
    assert.deepEqual(result.catalog, catalog)
  }
})

test('one unavailable repository does not block a healthy staff pick', async () => {
  const both = structuredClone(catalog)
  both.models.other.definition.model_name = 'owner/S'
  both.collections['staff-picks'].entries.push({ model: 'other' })
  const warnings = []
  const result = await syncQuants(
    both,
    async (repo) => {
      if (repo === 'owner/R') throw new Error('HTTP 503')
      return { sha: head, siblings: [file('new.gguf'), file('q4.gguf')] }
    },
    (msg) => warnings.push(msg)
  )
  assert.equal(warnings.length, 1)
  assert.deepEqual(result.catalog.models.R, model)
  assert.equal(result.catalog.models.other.definition.revision, head)
})
