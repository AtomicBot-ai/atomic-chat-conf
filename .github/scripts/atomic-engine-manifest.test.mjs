import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { prepareAtomicEngine } from './prepare-atomic-engine.mjs'

const json = (path) => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'))
const repo = 'AtomicChat/Qwen4-35B-A3B-GGUF'
const uncensored = 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF'
const catalog = json('models/catalog.json')
const { releases } = json('backends/atomic-engine-manifest.json')
const allowed = new Map(
  catalog.collections['atomic-engine-models'].entries.map(({ model, variant }) => [
    model,
    catalog.models[model].variants[variant].files,
  ])
)
const pin = ({ size, sha256 }) => ({ size, sha256 })

test('Atomic Engine references the existing Qwen4 chat card and every released quant matches its files', () => {
  assert.ok(allowed.has('chat:' + repo))
  for (const [id, paths] of allowed) {
    const card = catalog.models[id]
    assert.ok(id.startsWith('chat:') && card?.format === 'gguf', id)
    assert.ok(paths.length && new Set(paths).size === paths.length)
    for (const path of paths) {
      const file = card.files.find((f) => f.path === path)
      assert.ok(file?.model_id && file.size > 0 && /^[a-f0-9]{64}$/.test(file.sha256), path)
      assert.ok(
        card.files.filter((f) => f.model_id === file.model_id).every((f) => paths.includes(f.path)),
        path
      )
    }
  }
  assert.equal(new Set(releases.map((r) => r.tag)).size, releases.length)
  for (const release of releases) {
    assert.equal(new Set(release.variants.map((v) => v.target)).size, release.variants.length)
    for (const variant of release.variants) {
      if (!/\.(zip|tar\.gz)$/.test(variant.engine.name)) assert.equal(variant.engine.name, variant.executable)
      assert.ok(variant.args.includes('{weights}') && variant.args.includes('{context}'))
      if (variant.target.includes('cuda')) assert.match(variant.minimum_driver, /^\d+(?:\.\d+)*$/)
      assert.equal(new Set(variant.quants.map((q) => q.model_id)).size, variant.quants.length)
      for (const quant of variant.quants) {
        const id = 'chat:' + quant.model_repo
        assert.ok(allowed.has(id), id)
        const weights = catalog.models[id].files
          .filter((f) => f.model_id === quant.model_id)
          .sort((a, b) => a.path.localeCompare(b.path))
        assert.ok(weights.length, quant.model_id)
        assert.ok(
          weights.every((f) => allowed.get(id).includes(f.path)),
          quant.model_id
        )
        assert.deepEqual(quant.weights, weights.map(pin), quant.model_id)
        if (quant.resident_weight_bytes !== undefined)
          assert.equal(
            quant.resident_weight_bytes,
            weights.reduce((sum, f) => sum + f.size - (f.lazy_tensor_bytes ?? 0), 0)
          )
      }
    }
  }
})

test('prepares r2-compatible launch options and complete quant pins from matching release assets', () => {
  const [r1] = releases.filter((r) => r.tag === 'atomic-v0.1.66-r1')
  const revision = 'a'.repeat(40)
  const index = {
    schema_version: 1,
    tag: 'atomic-v0.1.66-r2',
    artifacts: r1.variants.map((v) => ({
      target: v.target,
      engine_version: '0.1.66',
      source_revision: revision,
      filename: v.engine.name,
      executable_paths: [v.executable],
      size: 12,
      sha256: 'b'.repeat(64),
    })),
  }
  const prepare = (index) => prepareAtomicEngine(index, revision, catalog, { releases: [r1] })
  const candidate = prepare(index)
  const common = ['--model', '{weights}', '--max-context', '{context}']
  for (const v of candidate.variants) {
    const metal = v.target.endsWith('-metal')
    assert.deepEqual(v.args, metal ? [...common, '--qwen4-metal-fast'] : common)
    assert.deepEqual(v.mtp_args, metal ? ['--qwen4-mtp', '--window', '2', '--lookup', '0'] : [])
    assert.deepEqual(v.mtp_off_args, ['--no-draft'])
    assert.ok(v.quants.every((q) => q.context_length === 131072))
    assert.deepEqual(
      v.quants.map((q) => q.model_id),
      [
        ...['IQ2_XS', 'IQ3_S', 'Q4_K_M-Compact'].map((s) => 'AtomicChat/Qwen4-35B-A3B-AD-' + s),
        ...['IQ2_XS', 'IQ3_S', 'Q4_K_M-Compact'].map((s) => 'AtomicChat/Qwen4-35B-A3B-AD-' + s + '-MTP-v2'),
        ...['IQ2_XS', 'IQ3_S', 'Q4_K_M'].map((s) => 'AtomicChat/Qwen4-35B-A3B-Uncensored-AD-' + s),
      ]
    )
    for (const q of v.quants)
      assert.deepEqual(
        q.weights,
        catalog.models['chat:' + q.model_repo].files.filter((f) => f.model_id === q.model_id).map(pin)
      )
  }
  const r2 = {
    ...r1,
    tag: index.tag,
    variants: r1.variants.map((v) => v.target.startsWith('windows')
      ? { ...v, gpu_architectures: ['sm_86', 'sm_89', 'sm_120'] }
      : v),
  }
  const next = prepareAtomicEngine({ ...index, tag: 'atomic-v0.1.66-r3' }, revision, catalog, { releases: [r2, r1] })
  for (const previous of r2.variants) {
    const variant = next.variants.find((v) => v.target === previous.target)
    assert.deepEqual(variant.gpu_architectures, previous.gpu_architectures)
    assert.equal(variant.minimum_driver, previous.minimum_driver)
    assert.ok(variant.quants.some((q) => q.model_id === 'AtomicChat/Qwen4-35B-A3B-Uncensored-AD-Q4_K_M'))
  }
  assert.throws(() => prepare({ ...index, tag: r1.tag }))
  assert.throws(() => prepare({ ...index, artifacts: [] }))
  assert.throws(() =>
    prepare({ ...index, artifacts: index.artifacts.map((a) => ({ ...a, source_revision: 'c'.repeat(40) })) })
  )
  const expanded = structuredClone(catalog)
  const secondRepo = 'AtomicChat/Another-Qwen4-GGUF'
  const model = 'chat:' + secondRepo
  const model_id = 'AtomicChat/Another-Qwen4-IQ2'
  const file = { model_id, size: 12, sha256: 'c'.repeat(64), path: 'part-a.gguf' }
  const shard = { ...file, path: 'part-b.gguf', size: 7 }
  expanded.models[model] = {
    format: 'gguf',
    files: [shard, file],
    variants: { 'atomic-engine': { files: [shard.path, file.path] } },
  }
  expanded.collections['atomic-engine-models'].entries.push({ model, variant: 'atomic-engine' })
  const prepareExpanded = () => prepareAtomicEngine(index, revision, expanded, { releases: [r1] })
  const quant = prepareExpanded().variants[0].quants.find((q) => q.model_id === model_id)
  assert.equal(quant.model_repo, secondRepo)
  assert.deepEqual(quant.weights, [pin(file), pin(shard)])
  assert.equal(quant.resident_weight_bytes, 19)
  shard.lazy_tensor_bytes = 8
  assert.throws(prepareExpanded, /Missing catalog pin/)
  delete shard.lazy_tensor_bytes
  expanded.models[model].variants['atomic-engine'].files.pop()
  assert.throws(prepareExpanded, /Incomplete shard set/)
})

test('discovery weights have immutable downloads and grant no release eligibility', () => {
  assert.deepEqual([...allowed.keys()], ['chat:' + repo, 'chat:' + uncensored])
  const entries = catalog.collections['atomic-engine-discovery'].entries
  for (const { model, variant } of entries) {
    const card = catalog.models[model]
    assert.equal(card.format, 'gguf')
    assert.equal(card.kind, 'chat')
    const selection = card.variants[variant]
    const files = variant === 'default' ? card.files : selection.files.map((path) => card.files.find((f) => f.path === path))
    assert.ok((selection.summary ?? card.definition.summary) && card.definition.title)
    assert.ok(files.length > 0)
    assert.match(card.definition.revision, /^[a-f0-9]{40}$/)
    for (const file of files) {
      assert.match(file.path, /\.gguf$/i)
      assert.match(file.sha256, /^[a-f0-9]{64}$/)
      assert.ok(file.size > 0)
    }
    assert.ok(!allowed.has(model))
  }
  assert.equal(new Set(entries.map(({ model }) => model)).size, entries.length)
})

test('r3 adds both Uncensored weights to each target while earlier releases retain the original card', () => {
  for (const { tag, variants } of releases) {
    for (const { quants } of variants) {
      const files = quants.filter((q) => q.model_repo === uncensored).map((q) => q.model_id)
      if (tag === 'atomic-v0.1.66-r3')
        assert.deepEqual(files, ['IQ2_XS', 'IQ3_S'].map((s) => 'AtomicChat/Qwen4-35B-A3B-Uncensored-AD-' + s))
      else if (['atomic-v0.1.66-r1', 'atomic-v0.1.66-r2'].includes(tag)) assert.deepEqual(files, [])
    }
  }
})

test('every release from r4 offers the Uncensored Q4_K_M on each target', () => {
  const historical = new Set(['atomic-v0.1.66-r1', 'atomic-v0.1.66-r2', 'atomic-v0.1.66-r3'])
  const modelId = 'AtomicChat/Qwen4-35B-A3B-Uncensored-AD-Q4_K_M'
  for (const { tag, variants } of releases) {
    if (historical.has(tag)) continue
    for (const { target, quants } of variants) {
      assert.ok(quants.some((q) => q.model_repo === uncensored && q.model_id === modelId), tag + ' ' + target)
    }
  }
})
