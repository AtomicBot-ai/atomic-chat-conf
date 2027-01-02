import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { catalogQuants, prepareAtomicEngine } from './prepare-atomic-engine.mjs'

const json = (path) => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'))
const repo = 'AtomicChat/Qwen4-35B-A3B-GGUF'
const uncensored = 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF'
const rco = 'AtomicChat/Qwen4-35B-A3B-Uncensored-GSQ-RCO-GGUF'
const muse = 'AtomicChat/Muse-Glimmer-1.5-30B-GGUF'
const nano = 'AtomicChat/NemoChonk-Nano-95B-A7B-GGUF'
const deepseek = [
  'AtomicChat/DeepSeek-V4.1-Flash-1214-GSQ-RCO-GGUF',
  'AtomicChat/DeepSeek-V4.1-Flash-1214-Uncensored-GSQ-RCO-GGUF',
]
const catalog = json('models/catalog.json')
// Replay releases through r24 against their original single-file Qwen4 pins.
const single = json('.github/fixtures/atomic-engine-qwen4-uncensored-single.json')
const releaseCatalog = structuredClone(catalog)
const originalQwen = releaseCatalog.models['chat:' + uncensored]
originalQwen.definition.revision = single.revision
originalQwen.files = single.files
originalQwen.variants['atomic-engine'].files = single.files.map(f => f.path)
// The author replaced shards 4–7 in place. Replay immutable r7 against its original card.
const r7Catalog = structuredClone(releaseCatalog)
r7Catalog.models['chat:' + deepseek[1]] = json('.github/fixtures/atomic-engine-r7-uncensored.json')
const { releases, extra_quants = [], extra_weight_layouts = [] } = json('backends/atomic-engine-manifest.json')
const legacyEntries = catalog.collections['atomic-engine-models'].entries
const v5Entries = catalog.collections['atomic-engine-v5-models'].entries
const allowed = new Map(
  [...legacyEntries, ...v5Entries].map(({ model, variant }) => [
    model,
    catalog.models[model].variants[variant].files,
  ])
)
const pin = ({ size, sha256 }) => ({ size, sha256 })

test('r7 Metal accepts both complete Qwen4 Uncensored IQ2_XS splits alongside the original GGUF', () => {
  const tag = 'atomic-v0.1.66-r7'
  const model_id = 'AtomicChat/Qwen4-35B-A3B-Uncensored-AD-IQ2_XS'
  const snapshots = json('.github/fixtures/atomic-engine-r7-qwen4-iq2-xs.json')
  const layouts = extra_weight_layouts.filter((l) => l.tag === tag && l.model_id === model_id)
  assert.deepEqual(layouts, snapshots.map(({ files, revision }) => ({
    tag,
    targets: revision === catalog.models['chat:' + uncensored].definition.revision
      ? ['macos-arm64-metal', 'windows-x86_64-cuda13', 'linux-x86_64-cuda13']
      : ['macos-arm64-metal'],
    model_id,
    weights: files.map(pin),
  })))
  const seen = new Set()
  for (const layout of extra_weight_layouts) {
    const release = releases.find((r) => r.tag === layout.tag)
    for (const target of layout.targets) {
      const variant = release?.variants.find((v) => v.target === target)
      const quant = variant?.quants.find((q) => q.model_id === layout.model_id)
      assert.ok(quant && !quant.runtime, layout.model_id)
      assert.notDeepEqual(layout.weights, quant.weights)
      assert.ok(layout.weights.reduce((sum, p) => sum + p.size, 0) >= (quant.resident_weight_bytes ?? 0))
      const key = [layout.tag, target, layout.model_id, ...layout.weights.map((p) => p.sha256)].join('/')
      assert.ok(!seen.has(key), key)
      seen.add(key)
    }
  }
})

test('Qwen4 Uncensored downloads use complete pinned splits without replacing installed single files', () => {
  const id = 'chat:' + uncensored
  const card = catalog.models[id]
  assert.equal(card.definition.revision, 'f1b1e0298dcd581a42a7c82878a447ac0750cea4')
  assert.deepEqual(allowed.get(id), card.files.map(f => f.path))
  const current = catalogQuants(catalog).filter(q => q.model_repo === uncensored)
  assert.deepEqual(current.map(q => q.model_id), single.files.map(f => f.model_id))
  for (const { model_id, weights } of current) {
    const files = card.files.filter(f => f.model_id === model_id)
    const stem = model_id.slice('AtomicChat/'.length)
    assert.deepEqual(files.map(f => f.path), ['00001', '00002'].map(n => stem + '-' + n + '-of-00002.gguf'))
    assert.deepEqual(weights, files.map(pin))
    for (const { tag, variants } of releases) {
      for (const { target, quants } of variants) {
        const quant = quants.find(q => q.model_id === model_id)
        if (!quant || isDeepStrictEqual(quant.weights, weights)) continue
        const alternatives = extra_weight_layouts.filter(l =>
          l.tag === tag && l.model_id === model_id && l.targets.includes(target)
        )
        assert.ok(alternatives.some(l => isDeepStrictEqual(l.weights, weights)), [tag, target, model_id].join(' '))
      }
    }
  }
})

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
        // The two pre-v2 Uncensored downloads remain valid for existing installations.
        const historical = quant.model_repo === deepseek[1] &&
          r7Catalog.models[id].files.some((f) => f.model_id === quant.model_id)
        const singleFile = quant.model_repo === uncensored && quant.weights.length === 1
        const source = historical ? r7Catalog : singleFile ? releaseCatalog : catalog
        const sharedId = quant.runtime === 'muse-glimmer' && variant.target.endsWith('-cuda13')
          ? quant.model_id.replace('1.5', '1_5') : quant.model_id
        const weights = source.models[id].files
          .filter((f) => f.model_id === sharedId)
          .sort((a, b) => a.path.localeCompare(b.path))
        assert.ok(weights.length, quant.model_id)
        assert.ok(
          weights.every((f) => source.models[id].variants['atomic-engine'].files.includes(f.path)),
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
  const beforeRco = structuredClone(catalog)
  const collection = beforeRco.collections['atomic-engine-models']
  collection.entries = collection.entries.filter((ref) => ref.model !== 'chat:' + rco)
  const prepare = (index) => prepareAtomicEngine(index, revision, beforeRco, { releases: [r1] })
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
  assert.deepEqual(legacyEntries.map(ref => ref.model), [rco, repo, uncensored, ...deepseek].map(id => 'chat:' + id))
  assert.deepEqual(v5Entries, [muse, nano].map(id => ({ model: 'chat:' + id, variant: 'atomic-engine' })))
  const leaked = structuredClone(catalog)
  leaked.collections['atomic-engine-models'].entries.push(v5Entries[0])
  assert.throws(() => catalogQuants(leaked), /Incompatible engine collection/)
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

test('r7 retains the Qwen4 matrix and selects both DeepSeek cards only on CUDA 13', () => {
  const r7 = releases.find((r) => r.tag === 'atomic-v0.1.66-r7')
  const r5 = releases.find((r) => r.tag === 'atomic-v0.1.66-r5')
  assert.equal(r7.adapter_version, 3)
  assert.equal(r7.minimum_core_version, '0.26.0')
  assert.equal(r7.variants.length, r5.variants.length)
  for (const v of r7.variants) {
    const previous = r5.variants.find((base) => base.target === v.target)
    const { engine, maya_executable, quants, ...common } = v
    assert.deepEqual({ ...common, engine: previous.engine, quants: quants.filter((q) => !q.runtime) }, previous)
    const maya = quants.filter((q) => q.runtime === 'maya-ds4')
    if (!v.target.endsWith('-cuda13')) {
      assert.equal(maya_executable, undefined)
      assert.deepEqual(maya, [])
      continue
    }
    assert.equal(maya_executable, v.target.startsWith('windows-') ? 'maya-ds4.exe' : 'maya-ds4')
    assert.equal(maya.length, 4)
    for (const model of deepseek) {
      const card = r7Catalog.models['chat:' + model]
      assert.match(card.definition.revision, /^[a-f0-9]{40}$/)
      const selection = card.variants['atomic-engine']
      for (const quant of ['IQ2_XS', 'Q2_K-Fast']) {
        const id = model.slice(0, -'-GGUF'.length) + '-' + quant
        const q = maya.find((item) => item.model_id === id)
        assert.equal(q.model_repo, model)
        assert.equal(q.context_length, 1048576)
        assert.deepEqual([q.tools, q.reasoning, q.mtp], [true, true, false])
        const prefix = model.includes('Uncensored') ? '' : quant + '/'
        const names = Array.from({ length: 7 }, (_, i) =>
          prefix + 'DeepSeek-V4.1-Flash-1214-GSQ-RCO-' + quant + '-0000' + (i + 1) + '-of-00007.gguf'
        )
        assert.deepEqual(card.files.filter((f) => f.model_id === id).map((f) => f.path), names)
        assert.ok(names.every((path) => selection.files.includes(path)))
        for (const [field, path] of [['dspark', selection.dspark], ['projectors', selection.projector]]) {
          const file = card.files.find((f) => f.path === path)
          assert.ok(!file.model_id && !selection.files.includes(path))
          assert.deepEqual(q[field], [{ name: path, ...pin(file) }])
        }
      }
    }
    for (const i of [0, 1]) assert.notDeepEqual(maya[i].weights, maya[i + 2].weights)
  }
})

test('extra quants match the catalog and extend existing targets without overriding model IDs', () => {
  const pins = catalogQuants(catalog)
  const ids = new Map()
  for (const { tag, targets, quants } of extra_quants) {
    const release = releases.find((r) => r.tag === tag)
    assert.ok(release, tag)
    for (const target of targets) {
      const variant = release.variants.find((v) => v.target === target)
      assert.ok(variant, target)
      const key = tag + '/' + target
      const used = ids.get(key) ?? new Set(variant.quants.map((q) => q.model_id))
      for (const q of quants) {
        assert.ok(!used.has(q.model_id), key + ' ' + q.model_id)
        used.add(q.model_id)
        if (q.runtime === 'maya-ds4')
          assert.ok(release.adapter_version === 3 && target.endsWith('-cuda13') && variant.maya_executable)
        assert.deepEqual(q, pins.find((p) => p.model_id === q.model_id), q.model_id)
      }
      ids.set(key, used)
    }
  }
  for (const os of ['windows', 'linux']) {
    const used = ids.get('atomic-v0.1.66-r7/' + os + '-x86_64-cuda13')
    for (const model of deepseek) {
      const card = catalog.models['chat:' + model]
      for (const quant of ['IQ1_M', 'IQ2_XXS', 'IQ2_XS', 'Q2_K-Fast']) {
        const updated = model === deepseek[1] && ['IQ2_XS', 'Q2_K-Fast'].includes(quant)
        const id = model.slice(0, -5) + (updated ? '-v2-' : '-') + quant
        assert.ok(used?.has(id), id)
        const files = card.files.filter((f) => f.model_id === id)
        const prefix = model === deepseek[0] ? quant + '/' : ''
        assert.deepEqual(files.map((f) => f.path), Array.from({ length: 7 }, (_, i) =>
          prefix + 'DeepSeek-V4.1-Flash-1214-GSQ-RCO-' + quant + '-0000' + (i + 1) + '-of-00007.gguf'
        ))
        if (updated) {
          const previousId = model.slice(0, -5) + '-' + quant
          assert.ok(used.has(previousId))
          const original = r7Catalog.models['chat:' + model].files.filter((f) => f.model_id === previousId)
          assert.deepEqual(files.slice(0, 3).map(pin), original.slice(0, 3).map(pin))
          for (let i = 3; i < 7; i++) assert.notEqual(files[i].sha256, original[i].sha256)
        }
      }
    }
  }
})

test('prepares adapter 3 from r5 and refuses missing CUDA workers or companion pins', () => {
  const r7 = releases.find((r) => r.tag === 'atomic-v0.1.66-r7')
  const previous = { releases: releases.slice(releases.indexOf(r7) + 1) }
  const revision = 'a'.repeat(40)
  const index = {
    schema_version: 1,
    tag: r7.tag,
    artifacts: r7.variants.map((v) => ({
      target: v.target,
      engine_version: '0.1.66',
      source_revision: revision,
      filename: v.engine.name,
      executable_paths: [v.executable, v.maya_executable].filter(Boolean),
      ...pin(v.engine),
    })),
  }
  // The generator includes later Hub additions. Replay only the original r7 selection.
  const replay = prepareAtomicEngine(index, revision, r7Catalog, previous)
  for (const variant of replay.variants) {
    const original = r7.variants.find((v) => v.target === variant.target)
    variant.quants = variant.quants.filter((q) => original.quants.some((pin) => pin.model_id === q.model_id))
  }
  assert.deepEqual(replay, r7)
  const broken = structuredClone(catalog)
  broken.models['chat:' + deepseek[0]].variants['atomic-engine'].projector = 'missing.gguf'
  assert.throws(() => prepareAtomicEngine(index, revision, broken, previous), /Invalid Maya companion/)
  index.artifacts.find((a) => a.target.startsWith('windows-')).executable_paths.pop()
  assert.throws(() => prepareAtomicEngine(index, revision, catalog, previous), /mismatched release asset/)
})

test('r10 changes only the Windows archive and preserves all targets for the next full build', () => {
  const r9 = releases.find((r) => r.tag === 'atomic-v0.1.66-r9')
  const tag = 'atomic-v0.1.66-r10'
  const r10 = releases.find((r) => r.tag === tag)
  const windows = r9.variants.find((v) => v.target === 'windows-x86_64-cuda13')
  const engine = r10.variants[0].engine
  assert.equal(engine.name, windows.engine.name)
  assert.notEqual(engine.sha256, windows.engine.sha256)
  assert.deepEqual(r10, { ...r9, tag, variants: [{ ...windows, engine }] })

  const revision = 'a'.repeat(40)
  const next = prepareAtomicEngine({
    schema_version: 1,
    tag: 'atomic-v0.1.66-r11',
    artifacts: r9.variants.map((v) => ({
      target: v.target,
      engine_version: '0.1.66',
      source_revision: revision,
      filename: v.engine.name,
      executable_paths: [v.executable, v.maya_executable].filter(Boolean),
      ...pin(v.engine),
    })),
  }, revision, catalog, { releases: [r10, r9] })
  assert.deepEqual(next.variants.map((v) => v.target), r9.variants.map((v) => v.target))
})

test('r9 adds Linux SM 8.6 and 8.9 while retaining the r8 archives and model support', () => {
  const r8 = releases.find((r) => r.tag === 'atomic-v0.1.66-r8')
  const tag = 'atomic-v0.1.66-r9'
  const expected = structuredClone(r8)
  expected.tag = tag
  const linux = expected.variants.find((v) => v.target === 'linux-x86_64-cuda13')
  assert.deepEqual(linux.gpu_architectures, ['sm_120'])
  linux.gpu_architectures = ['sm_86', 'sm_89', 'sm_120']
  assert.deepEqual(releases.find((r) => r.tag === tag), expected)
  assert.deepEqual(
    extra_weight_layouts.filter((l) => l.tag === tag),
    extra_weight_layouts.filter((l) => l.tag === r8.tag).map((l) => ({ ...l, tag }))
  )
})

test('r8 selects Auto 3 only for CUDA drafting and adds the twelve standalone RCO weights', () => {
  const tag = 'atomic-v0.1.66-r8'
  const r7 = releases.find((r) => r.tag === 'atomic-v0.1.66-r7')
  const revision = 'a'.repeat(40)
  const candidate = prepareAtomicEngine({
    schema_version: 1, tag,
    artifacts: r7.variants.map((v) => ({
      target: v.target, engine_version: '0.1.66', source_revision: revision,
      filename: v.engine.name, executable_paths: [v.executable, v.maya_executable].filter(Boolean),
      size: 12, sha256: 'b'.repeat(64),
    })),
  }, revision, releaseCatalog, { releases: [r7] })
  const card = catalog.models['chat:' + rco]
  const names = ['IQ1_S', 'IQ2_XXS', 'IQ2_S', 'Q2_K_XL', 'IQ2_XS', 'IQ3_XXS',
    'IQ3_S', 'IQ4_XS', 'Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0']
  const files = names.map((q) => 'Qwen4-35B-A3B-Uncensored-v6-' + q + '-RCO.gguf')
  assert.equal(card.definition.revision, '9c018838153a5b5ab77fc301b913c11acef6533e')
  const selection = card.variants['atomic-engine'].files
  assert.equal(selection[0], 'Qwen4-35B-A3B-Uncensored-v6-IQ2_XS-RCO.gguf')
  assert.deepEqual([...selection].sort(), [...files].sort())
  assert.deepEqual(card.files.map((f) => f.path), files)
  const draft = card.variants['atomic-engine'].dflash2
  assert.equal(draft.LICENSE.sha256, '233865af62bb52d7674c43c1478f1744c9022aee9561085296fdfbc7d1b384ea')
  assert.equal(draft['model.safetensors'].sha256, '50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d')
  assert.equal(draft['config.json'].sha256, '62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f')
  for (const release of [candidate, ...releases.filter((r) => r.tag === tag)]) {
    assert.equal(release.adapter_version, 3)
    assert.equal(release.variants.length, 3)
    for (const v of release.variants) {
      const previous = r7.variants.find((p) => p.target === v.target)
      const cuda = v.target.endsWith('-cuda13')
      assert.deepEqual(v.args, previous.args)
      assert.deepEqual(v.mtp_args, cuda ? ['--spec-auto'] : previous.mtp_args)
      assert.deepEqual(v.mtp_off_args, ['--no-draft'])
      const weights = v.quants.filter((q) => q.model_repo === rco)
      assert.equal(weights.length, files.length)
      assert.deepEqual(v.dflash2, cuda
        ? { repo: rco, revision: card.definition.revision, ...draft }
        : undefined)
      for (const [i, f] of card.files.entries()) {
        const id = 'AtomicChat/Qwen4-35B-A3B-Uncensored-v6-RCO-' + names[i]
        assert.equal(f.model_id, id)
        const q = weights.find((item) => item.model_id === id)
        assert.deepEqual(q.weights, [pin(f)])
        assert.equal(q.resident_weight_bytes, f.size - 11520258048)
        assert.equal(q.mtp, true)
      }
      const extras = extra_quants.filter((g) => g.tag === r7.tag && g.targets.includes(v.target))
      for (const old of [...previous.quants, ...extras.flatMap((g) => g.quants)])
        assert.deepEqual(v.quants.find((q) => q.model_id === old.model_id), old)
      assert.equal(v.quants.some((q) => q.runtime === 'maya-ds4'), cuda)
    }
  }
})

const r16Index = json('.github/fixtures/atomic-engine-r16.json')
const revision = 'b3c5b043fa7b7940de4203ecb454c61761e75ebe'
const previous = { releases: releases.slice(releases.findIndex(r => r.tag === r16Index.tag) + 1) }

test('r16 regenerates from the package index and preserves the full r9 matrix and split layouts', () => {
  const release = releases.find(r => r.tag === r16Index.tag)
  const base = releases.find(r => r.tag === 'atomic-v0.1.66-r9')
  assert.deepEqual(prepareAtomicEngine(r16Index, revision, releaseCatalog, previous), release)
  assert.equal(release.adapter_version, 5)
  assert.equal(release.minimum_core_version, '0.26.10')
  assert.deepEqual(release.variants.map(v => v.target), base.variants.map(v => v.target))
  assert.deepEqual(extra_weight_layouts.filter(l => l.tag === release.tag),
    extra_weight_layouts.filter(l => l.tag === base.tag).map(l => ({ ...l, tag: release.tag })))
  const assets = catalog.models['chat:' + muse].variants['atomic-engine'].muse_assets
  assert.equal(assets.repo, muse)
  assert.equal(assets.revision, '2c196a1998a5cc4555840d64655386d1014014ea')
  assert.deepEqual(assets.files.map(f => f.size), [6412, 6544, 282636])
  assert.equal(catalog.models['chat:' + nano].definition.revision, '2c976a2ae843a4847bb681f62ece2e378c495f6e')
  assert.equal(catalog.models['chat:' + muse].definition.revision, '619390072127e77440c743b493326064e7d00146')
  for (const { target, engine, muse_assets, quants, ...rest } of release.variants) {
    const prior = base.variants.find(v => v.target === target)
    const metal = target.endsWith('-metal')
    const windows = target.startsWith('windows-')
    const original = quants.filter(q => !q.runtime || q.runtime === 'maya-ds4')
    assert.deepEqual({ target, engine: prior.engine, quants: original, ...rest }, prior)
    const names = metal ? ['selector.bin', 'vocab.bin'] : windows ? ['muse-rep.bin'] : ['muse-rep.bin', 'selector.bin']
    assert.deepEqual(muse_assets, { ...assets, files: names.map(name => assets.files.find(f => f.name === name)) })
    const glimmer = quants.filter(q => q.runtime === 'muse-glimmer')
    const id = 'AtomicChat/Muse-Glimmer-1.5-30B-' + (metal ? 'IQ4_XS' : 'GSQ-RCO-7460M-IQ2_XXS_XS')
    assert.deepEqual(glimmer.map(q => q.model_id), [id])
    const [q] = glimmer
    assert.deepEqual([q.model_repo, q.context_length, q.reasoning, q.tools, q.mtp], [muse, 32768, false, true, false])
    assert.deepEqual(q.dflash2, windows ? undefined : {
      size: 1573620736, sha256: 'ade49be1cfe1eb9c697431ebd0c86533529207ce19bebc8b98d1ecabe755611a',
      revision: '619390072127e77440c743b493326064e7d00146',
    })
    const nanos = quants.filter(q => q.runtime === 'nemochonk')
    const suffixes = metal ? ['IQ2_M'] : ['IQ2_M', 'Q4_K_M', 'MXFP4_MOE']
    assert.deepEqual(nanos.map(q => q.model_id), suffixes.map(suffix => 'AtomicChat/NemoChonk-Nano-95B-A7B-Preview-' + suffix))
    assert.deepEqual(nanos.map(q => q.weights.length), metal ? [1] : [1, 2, 2])
    for (const n of nanos) {
      assert.deepEqual([n.model_repo, n.context_length, n.reasoning, n.tools, n.mtp], [nano, 1048576, true, true, false])
      assert.deepEqual(n.dflash2, {
        size: 1843449008, sha256: '7c0a4ac72bc969c3dcef2f78ad68e23997580f71423c361c5f7cb50af8c071e1',
        revision: '2c976a2ae843a4847bb681f62ece2e378c495f6e',
      })
    }
  }
})

test('r16 rejects missing targets, unpinned assets, unsupported weights and incomplete splits', () => {
  const prepare = (data, index = r16Index) => prepareAtomicEngine(index, revision, data, previous)
  assert.throws(() => prepare(catalog, { ...r16Index, artifacts: r16Index.artifacts.slice(1) }), /mismatched release asset/)
  const mutate = (repo, change, error) => {
    const data = structuredClone(catalog)
    change(data.models['chat:' + repo].variants['atomic-engine'])
    assert.throws(() => prepare(data), error)
  }
  mutate(muse, v => { v.muse_assets.files[1].name = '../selector.bin' }, /Invalid Muse asset/)
  mutate(muse, v => { v.muse_assets.revision = 'main' }, /Invalid Muse assets/)
  mutate(muse, v => v.files.push('Muse-Glimmer-1.5-30B-IQ2_M.gguf'), /Invalid muse-glimmer/)
  mutate(muse, v => { delete v.dflash2 }, /Invalid muse-glimmer/)
  mutate(muse, v => { v.tools = false }, /Invalid muse-glimmer/)
  mutate(muse, v => { v.context_length = 4096 }, /Invalid muse-glimmer/)
  mutate(nano, v => { v.tools = false }, /Invalid nemochonk/)
  mutate(nano, v => { delete v.dflash2['dflash2/model.safetensors'].revision }, /Invalid nemochonk/)
  mutate(nano, v => v.files.pop(), /Incomplete shard set/)
  mutate(nano, v => v.files.shift(), /Missing or duplicate/)
})

test('DeepSeek R2 pins all eight current layouts and the shared DSpark on both CUDA targets', () => {
  const { deepseek_r2: r2 } = json('backends/atomic-engine-manifest.json')
  assert.deepEqual(r2, json('backends/atomic-engine-schema.json').properties.deepseek_r2.const)
  assert.equal(r2.worker, 'DS41_POLY 1 B40 VERIFY_SWAP')
  assert.equal(r2.archive, undefined)
  assert.equal(r2.uncensored.micro, true)
  assert.equal(r2.micro.sha256, '59d18299467d1a79f02b4c857a66101bbc2be816a7cee8ab4191d318d0196934')
  assert.equal(r2.micro_revision, '931c0558b3d0e441276e4f3b8ae09a1ed9370cf8')
  assert.equal(r2.uncensored.model_repo, deepseek[1])
  const additional = {}
  for (const repo of deepseek) {
    const card = catalog.models['chat:' + repo]
    const selection = card.variants['atomic-engine']
    const draft = card.files.find(f => f.path === selection.dspark)
    assert.equal(draft.sha256, 'd469e2c3f121d89beeb6967e9c4e487372a7d96654bcb6c5c3e7304d2322cb6c')
    const files = selection.files.map(path => card.files.find(f => f.path === path))
    for (const name of ['IQ2_XXS', 'IQ1_M', 'IQ2_XS', 'Q2_K-Fast']) {
      const v2 = repo === deepseek[1] && ['IQ2_XS', 'Q2_K-Fast'].includes(name)
      const id = repo.slice(0, -5) + (v2 ? '-v2-' : '-') + name
      const weights = files.filter(f => f.model_id === id).map(pin)
      assert.equal(weights.length, 7, id)
      const pins = [...weights, draft].map(f => f.sha256).join(',')
      const digest = createHash('sha256').update(pins).digest('hex')
      if (name !== 'IQ2_XXS') additional[id] = digest
      else if (repo === deepseek[0]) {
        assert.equal(r2.model_id, id)
        assert.equal(digest, '9904b1d5f067bd85f147feadf16423c0685f72f5f1094ed52fd4e4d7c806a008')
      } else {
        assert.equal(r2.uncensored.model_id, id)
        assert.equal(r2.uncensored.weights_sha256, digest)
      }
      for (const os of ['windows', 'linux']) {
        const variant = releases[0].variants.find(v => v.target === os + '-x86_64-cuda13')
        const quant = variant.quants.find(q => q.model_id === id)
        assert.equal(quant.runtime, 'maya-ds4') // Immutable release metadata.
        assert.equal(quant.model_repo, repo)
        assert.deepEqual(quant.weights, weights, id)
        assert.deepEqual(quant.dspark, [{ name: draft.path, ...pin(draft) }], id)
      }
    }
  }
  assert.deepEqual(r2.additional_weights, additional)
})

for (const [rev, previousRev, commit] of [
  ['r21', 'r16', '06df01ef3c6bdfedb77011958adbf7dbda9e1d6c'],
  ['r23', 'r21', '1e14e329f80d26abd27d14e924448c2380fd9716'],
  ['r24', 'r23', '7e54cce8b0fa5828986a49d7c2e3695857c7f4c6'],
]) {
  test(`${rev} preserves ${previousRev} layouts and the DeepSeek model window on both CUDA targets`, () => {
    const index = json(`.github/fixtures/atomic-engine-${rev}.json`)
    assert.equal(index.tag, 'atomic-v0.1.66-' + rev)
    const base = releases.find(r => r.tag === 'atomic-v0.1.66-' + previousRev)
    const candidate = prepareAtomicEngine(index, commit, releaseCatalog, { releases: [base] })
    const { deepseek_r2 } = json('backends/atomic-engine-manifest.json')
    assert.deepEqual(releases.find(r => r.tag === index.tag), candidate)
    assert.deepEqual(extra_weight_layouts.filter(l => l.tag === index.tag),
      extra_weight_layouts.filter(l => l.tag === base.tag).map(l => ({ ...l, tag: index.tag })))
    assert.equal(candidate.variants.length, base.variants.length)
    for (const variant of candidate.variants) {
      const prior = base.variants.find(v => v.target === variant.target)
      assert.deepEqual({ ...variant, engine: prior.engine }, prior)
      if (!variant.target.endsWith('-cuda13')) continue
      const quant = variant.quants.find(q => q.model_id === deepseek_r2.model_id)
      assert.equal(quant.context_length, 1048576)
      assert.equal(quant.dspark.length, 1)
    }
  })
}
