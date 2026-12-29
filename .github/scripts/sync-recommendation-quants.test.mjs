import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkGlimmerHeader, syncQuants } from './sync-recommendation-quants.mjs'

const old = 'a'.repeat(40)
const head = 'b'.repeat(40)
const lastModified = '2026-12-21T13:56:50.000Z'
const hash = 'c'.repeat(64)
const file = (path) => ({ rfilename: path, lfs: { size: 100, sha256: hash } })
const model = {
  kind: 'chat',
  format: 'gguf',
  definition: { model_name: 'owner/R', revision: old },
  metadata: { lastModified: '2026-12-19T00:22:18.000Z', likes: 18 },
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
    return { sha: head, siblings, lastModified }
  }
  const result = await syncQuants(catalog, get, assert.fail)
  assert.deepEqual(requested, ['owner/R'])
  assert.equal(result.added, 3)
  assert.equal(result.catalog.models.R.definition.revision, head)
  assert.deepEqual(result.catalog.models.R.metadata, { lastModified, likes: 18 })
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

test('repairs a stale Hub date only for the pinned commit, without changing files', async () => {
  const sync = (input, sha, date) => syncQuants(input, async () => ({
    sha, lastModified: date, siblings: [file('q4.gguf')]
  }), assert.fail)
  for (const [sha, date] of [[head, lastModified], [old, undefined], [old, 'invalid']]) {
    assert.deepEqual((await sync(catalog, sha, date)).catalog, catalog)
  }
  const result = await sync(catalog, old, lastModified)
  assert.equal(result.refreshed, 1)
  assert.equal(result.added, 0)
  assert.notEqual(result.catalog.updated_at, catalog.updated_at)
  assert.deepEqual(result.catalog.models.R, { ...model, metadata: { lastModified, likes: 18 } })
  assert.equal((await sync(result.catalog, old, lastModified)).refreshed, 0)
})

test('Glimmer 1.5 sync adds weights but waits for vision support before adding projectors', async () => {
  const input = structuredClone(catalog)
  input.models.R.definition.model_name = 'AtomicChat/Muse-Glimmer-1.5-30B-GGUF'
  input.models.R.definition.categories = ['general', 'reasoning']
  const get = async () => ({ sha: head, siblings: [file('q4.gguf'), file('q8.gguf'), file('mmproj-BF16.gguf')] })
  const text = await syncQuants(input, get, assert.fail, undefined, async () => true)
  assert.deepEqual(text.catalog.models.R.files.map(f => f.path), ['q4.gguf', 'q8.gguf'])
  text.catalog.models.R.definition.categories.push('vision')
  const vision = await syncQuants(text.catalog, get, assert.fail, undefined, async () => true)
  assert.deepEqual(vision.catalog.models.R.files.map(f => f.path), ['q4.gguf', 'q8.gguf', 'mmproj-BF16.gguf'])
})

test('Glimmer Uncensored skips incomplete uploads, standard copies and adapters, then accepts a repaired quant', async () => {
  const standard = 'AtomicChat/Muse-Glimmer-1.5-30B-GGUF'
  const edited = 'AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF'
  const input = structuredClone(catalog)
  input.collections.recommended = { recommendations: [] }
  input.models['chat:' + standard] = input.models.other
  const prefix = 'Muse-Glimmer-1.5-30B-Uncensored-'
  const pinned = prefix + 'Q4_K_M.gguf'
  const next = prefix + 'IQ4_XS.gguf'
  input.models.R.definition.model_name = edited
  input.models.R.files = [{ path: pinned, size: 100, sha256: 'a'.repeat(64) }]
  const siblings = [
    { rfilename: pinned, lfs: { size: 100, sha256: 'a'.repeat(64) } },
    file('standard/Muse-Glimmer-1.5-30B-Standard-Q4_K_M.gguf'),
    file(prefix + 'Q3_K_M.gguf'),
    { rfilename: prefix + 'LoRA.gguf', lfs: { size: 100, sha256: 'b'.repeat(64) } },
    { rfilename: next, lfs: { size: 100, sha256: 'd'.repeat(64) } }
  ]
  const header = Buffer.alloc(24)
  const check = (repo, revision, pin) => checkGlimmerHeader(repo, revision, pin, async (url, opts) => {
    assert.equal(url, `https://huggingface.co/${edited}/resolve/${head}/${next}`)
    assert.equal(opts.headers.Range, 'bytes=0-23')
    return new Response(header, { status: 206, headers: { 'Content-Range': 'bytes 0-23/100' } })
  })
  const sync = (source) => syncQuants(source, async () => ({ sha: head, siblings }), assert.fail, undefined, check)
  assert.deepEqual((await sync(input)).catalog, input)
  header.write('GGUF')
  header.writeUInt32LE(3, 4)
  header.writeBigUInt64LE(731n, 8)
  header.writeBigUInt64LE(41n, 16)
  siblings.at(-1).lfs.sha256 = 'e'.repeat(64)
  const { catalog: published } = await sync(input)
  assert.deepEqual(published.models.R.files.map(f => f.path), [pinned, next])
  assert.deepEqual((await sync(published)).catalog, published)
})

test('ignores unrelated commits and partial new uploads, rejects unsafe metadata', async () => {
  const pinned = file('q4.gguf')
  for (const [siblings, expectedWarnings] of [
    [[pinned, file('README.md')], 0],
    [[pinned, file('model-00002-of-00002.gguf')], 0],
    [[file('mmproj-F16.gguf')], 1],
    [[file('q4-00002-of-00002.gguf')], 1],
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

test('standalone and split GGUFs with the same Hub ID keep the pinned layout, defaulting to standalone', async () => {
  const single = 'quality.gguf'
  const split = ['quality-00001-of-00002.gguf', 'quality-00002-of-00002.gguf']
  for (const [pinned, expected] of [
    [[], [single]],
    [[single], []],
    [split, []]
  ]) {
    const input = structuredClone(catalog)
    input.models.R.files.push(...pinned.map((path) => ({ path, size: 100, sha256: hash })))
    const siblings = [single, 'q4.gguf', ...split].map(file)
    const result = await syncQuants(input, async () => ({ sha: head, siblings }), assert.fail)
    assert.deepEqual(
      result.catalog.models.R.files.slice(input.models.R.files.length).map((f) => f.path),
      expected
    )
  }
})

test('Maya staff picks keep their qualified shards, DSpark and projector during automatic sync', async () => {
  const input = structuredClone(catalog)
  input.collections.recommended = { recommendations: [] }
  input.collections['staff-picks'].entries = [{ model: 'R', variant: 'atomic-engine' }]
  input.models.R.variants['atomic-engine'] = {
    runtime: 'maya-ds4', files: ['q4.gguf'], dspark: 'DSpark.gguf', projector: 'mmproj.gguf'
  }
  input.models.R.files.push(...['DSpark.gguf', 'mmproj.gguf'].map(path => ({ path, ...file(path).lfs })))
  const result = await syncQuants(input, assert.fail, assert.fail)
  assert.deepEqual(result.catalog, input)
  assert.equal(result.refreshed, 0)
})

test('an adapter 5 weight shared with a recommendation retains its qualified pin', async () => {
  const input = structuredClone(catalog)
  input.collections['atomic-engine-v5-models'] = { entries: [{ model: 'R', variant: 'engine' }] }
  const result = await syncQuants(input, async (_, revision) => revision
    ? { sha: old, siblings: [file('q4.gguf')] }
    : { sha: head, siblings: [file('replacement.gguf')], lastModified }, assert.fail)
  assert.deepEqual(result.catalog.models.R, model)
})

test('a replaced Atomic Engine weight retains the verified release pin while another model advances', async () => {
  const input = structuredClone(catalog)
  input.collections['atomic-engine-models'] = { entries: [{ model: 'R', variant: 'engine' }] }
  input.models.other.definition.model_name = 'owner/S'
  input.collections['staff-picks'].entries.push({ model: 'other' })
  const get = async (repo, revision) => {
    if (revision) {
      assert.equal(repo, 'owner/R')
      assert.equal(revision, old)
      return { sha: old, siblings: [file('q4.gguf')] }
    }
    const siblings = repo === 'owner/R' ? [file('replacement.gguf')] : [file('q4.gguf'), file('new.gguf')]
    return { sha: head, siblings, lastModified }
  }
  const result = await syncQuants(input, get, assert.fail)
  assert.deepEqual(result.catalog.models.R, model)
  assert.equal(result.catalog.models.other.definition.revision, head)
  for (const invalidPin of [
    { sha: head, siblings: [file('q4.gguf')] },
    { sha: old, siblings: [] },
    { sha: old, siblings: [{ ...file('q4.gguf'), lfs: { size: 100, sha256: 'd'.repeat(64) } }] }
  ]) {
    const warnings = []
    await syncQuants(
      input,
      (repo, revision) => (revision ? invalidPin : get(repo)),
      (msg) => warnings.push(msg)
    )
    assert.equal(warnings.length, 1)
  }
})

test('re-discovers a recommended quant across splits, resharding, merges and replacements', async () => {
  const name = 'weights-Q4_K_M'
  const single = name + '.gguf'
  const input = structuredClone(catalog)
  input.models.R.files = [{ ...model.files[0], path: single, model_id: 'owner/original-Q4_K_M' }]
  const projector = 'mmproj-F16.gguf'
  input.models.R.files.push({ path: projector, size: 100, sha256: hash })
  const refs = input.collections.recommended.tiers.small
  refs[0].projector_variant = 'vision'
  input.models.R.variants.vision = { quant: 'F16' }
  let current = input
  let evidence = {
    models: [
      { repo: 'owner/R', revision: old, quants: [{ pin: 'Q4_K_M', files: [] }], projectors: [{ pin: 'F16' }] }
    ]
  }
  for (const [step, count] of [2, 3, 1, 1].entries()) {
    const paths =
      count === 1
        ? [single]
        : Array.from({ length: count }, (_, i) => `${name}-0000${i + 1}-of-0000${count}.gguf`)
    const sha = String(step + 1).repeat(40)
    const siblings = [
      file(projector),
      ...paths
        .map((path) => ({
          rfilename: path,
          lfs: { size: 50 + step, sha256: String(step).repeat(64) }
        }))
        .reverse()
    ]
    const get = async () => ({ sha, siblings })
    const result = await syncQuants(current, get, assert.fail, evidence)
    const weights = result.catalog.models.R.files.filter((f) => f.path !== projector)
    assert.equal(result.refreshed, 1)
    assert.deepEqual(
      weights.map((f) => f.path),
      paths
    )
    assert.ok(weights.every((f) => f.model_id === 'owner/original-Q4_K_M' && !('lazy_tensor_bytes' in f)))
    assert.equal(result.catalog.models.R.definition.revision, sha)
    const [proof] = result.evidence.models
    assert.deepEqual(
      proof.quants[0].files,
      weights.map(({ path, size, sha256 }) => ({ path, size, sha256 }))
    )
    assert.equal(proof.revision, sha)
    assert.equal(proof.projectors[0].sha256, hash)
    const again = await syncQuants(result.catalog, get, assert.fail, result.evidence)
    assert.equal(again.refreshed, 0)
    assert.deepEqual(again.catalog, result.catalog)
    current = result.catalog
    evidence = result.evidence
  }

  for (const siblings of [[file(projector), file('another.gguf')], [file(single)]]) {
    const warnings = []
    const result = await syncQuants(
      current,
      async () => ({ sha: head, siblings }),
      (message) => warnings.push(message),
      evidence
    )
    assert.match(warnings[0], /selected (projector|quant).*disappeared/)
    assert.deepEqual(result.catalog, current)
    assert.deepEqual(result.evidence, evidence)
  }
})

test('applies pure removals and changed bytes without requiring a new path', async () => {
  const input = structuredClone(catalog)
  input.models.R.files.push({ path: 'retired.gguf', size: 100, sha256: hash })
  const result = await syncQuants(
    input,
    async () => ({ sha: head, siblings: [file('q4.gguf')] }),
    assert.fail
  )
  assert.equal(result.refreshed, 1)
  assert.equal(result.added, 0)
  assert.deepEqual(result.catalog.models.R.files, model.files)
  assert.notEqual(result.catalog.updated_at, input.updated_at)
})

test('refreshes the recommendation independently of the release card for the same repository', async () => {
  const input = structuredClone(catalog)
  input.collections['atomic-engine-models'] = { entries: [{ model: 'other', variant: 'engine' }] }
  const result = await syncQuants(
    input,
    async () => ({
      sha: head,
      siblings: [file('q4-00001-of-00002.gguf'), file('q4-00002-of-00002.gguf')]
    }),
    assert.fail
  )
  assert.equal(result.catalog.models.R.definition.revision, head)
  assert.deepEqual(result.catalog.models.other, model)
})

test('publishes the complete layout when HF also lists parts of a different generation', async () => {
  const shards = ['q4-00001-of-00002.gguf', 'q4-00002-of-00002.gguf']
  const result = await syncQuants(
    catalog,
    async () => ({
      sha: head,
      siblings: [...shards, 'q4-00001-of-00003.gguf'].reverse().map(file)
    }),
    assert.fail
  )
  assert.deepEqual(
    result.catalog.models.R.files.map((file) => file.path),
    shards
  )
})
