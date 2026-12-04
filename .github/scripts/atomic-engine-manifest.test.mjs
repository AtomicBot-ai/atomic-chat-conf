import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { prepareAtomicEngine } from './prepare-atomic-engine.mjs'

const json = (path) => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'))
const repo = 'AtomicChat/Qwen4-35B-A3B-GGUF'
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

test('prepares exact r2 launch options and three complete quant pins only from matching release assets', () => {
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
      ['IQ2_XS', 'IQ3_S', 'Q4_K_M-Compact'].map((suffix) => 'AtomicChat/Qwen4-35B-A3B-AD-' + suffix)
    )
    for (const q of v.quants)
      assert.deepEqual(
        q.weights,
        catalog.models['chat:' + repo].files.filter((f) => f.model_id === q.model_id).map(pin)
      )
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
