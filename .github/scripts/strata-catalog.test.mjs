import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateStrataModel, projectStrata } from './strata-catalog.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const catalog = () => read('models/catalog.json')
const candidate = read('backends/strata-manifest.candidate.json')
const sample = family => Object.values(catalog().models).find(m => m.kind === 'strata' && m.definition.family === family)

test('strata-catalog: three complete recipes cover every candidate host variant', () => {
  const models = projectStrata(catalog(), candidate).models
  assert.deepEqual(new Set(models.map(d => d.family)), new Set(['qwen38', 'qwen36', 'deepseek41']))
  for (const v of candidate.variants) {
    for (const family of v.families) assert.ok(models.some(d => d.family === family && d.compatible_variants.includes(v.id)), `${v.id}/${family}`)
  }
  for (const d of models) {
    assert.equal(d.qualification.status, 'upstream-supported')
    assert.equal(d.requirements.requires_core_check, true)
    assert.deepEqual(d.requirements.disk_components, ['sources', 'derivatives', 'temporary', 'previous-installation'])
  }
})

test('strata-catalog: every file matches independently retained pinned source evidence', () => {
  const evidence = read('.github/fixtures/strata/model-source-evidence.json')
  for (const d of projectStrata(catalog()).models) for (const f of d.files) {
    const source = d.sources.find(s => s.id === f.source)
    const record = evidence.files.find(e => e.source.repo === source.repo && e.source.revision === source.revision && e.source_path === f.source_path)
    assert.ok(record, f.source_path)
    assert.equal(f.size, record.size)
    assert.equal(f.sha256, record.sha256)
    if (record.hub_lfs_sha256) assert.equal(f.sha256, record.hub_lfs_sha256)
  }
})

test('strata-catalog: Qwen4 covers every published target and rejects unsupported hosts', () => {
  const data = catalog()
  const item = Object.values(data.models).find(m => m.kind === 'strata-qwen4-v2')
  const descriptor = item.definition
  const manifest = read('backends/strata-manifest.v2.json')
  const variants = new Set(manifest.releases
    .filter(r => r.preparation_abi === descriptor.preparation_abi)
    .flatMap(r => r.variants)
    .filter(v => v.families.includes('qwen4'))
    .map(v => v.id))
  assert.deepEqual(new Set(descriptor.compatible_variants), variants)
  assert.deepEqual(variants, new Set(['macos-arm64-metal', 'windows-x64-cuda13', 'linux-x64-cuda13']))

  assert.deepEqual(projectStrata(data).models.filter(d => d.family === 'qwen4'), [descriptor])
  const alternate = structuredClone(item)
  alternate.definition.profile_id = descriptor.variant_id
  alternate.definition.variant_id = 'qwen4-alternate'
  alternate.variants = { 'qwen4-alternate': { family: 'qwen4' } }
  assert.doesNotThrow(() => validateStrataModel(alternate))

  descriptor.compatible_variants.push('linux-x64-cuda12')
  assert.throws(() => validateStrataModel(item), /Qwen4 recipe, profile or host/)
})

test('strata-catalog: missing weight shards and drafter inputs cannot become an install plan', () => {
  for (const family of ['qwen38', 'deepseek41']) {
    let model = sample(family), d = model.definition
    const missing = d.inputs.weights.pop()
    d.files = d.files.filter(f => f.path !== missing)
    d.requirements.download_bytes = d.files.reduce((n, f) => n + f.size, 0)
    assert.throws(() => validateStrataModel(model), /weight shard/)
    model = sample(family); d = model.definition
    d.files = d.files.filter(f => f.path !== d.inputs.drafter)
    d.requirements.download_bytes = d.files.reduce((n, f) => n + f.size, 0)
    assert.throws(() => validateStrataModel(model), /drafter input/)
  }
  const model = sample('qwen36'); delete model.definition.inputs.drafter_embedded_in
  assert.throws(() => validateStrataModel(model), /weights input/)
})

test('strata-catalog: paths, case collisions and mutable/incomplete sources are refused', () => {
  for (const path of ['../escape', '/absolute', 'C:/weights', 'a\\b', 'a//b', 'a/%2e%2e/b']) {
    const model = sample('qwen38'); model.definition.files[0].path = path
    assert.throws(() => validateStrataModel(model), /file plan/)
  }
  for (const mutate of [d => d.sources[0].revision = 'main', d => delete d.files[0].sha256, d => d.files[1].path = d.files[0].path.toUpperCase(), d => d.files[0].source = 'missing', d => d.files[0].size = -1]) {
    const model = sample('qwen38'); mutate(model.definition)
    assert.throws(() => validateStrataModel(model), /file plan|immutable/)
  }
})

test('strata-catalog: Qwen3.6/Metal and DeepSeek/SYCL are rejected before acquisition', () => {
  for (const [family, variant] of [['qwen36', 'macos-arm64-metal'], ['qwen36', 'linux-x64-sycl'], ['deepseek41', 'linux-x64-sycl'], ['deepseek41', 'linux-x64-cuda12']]) {
    const model = sample(family); model.definition.compatible_variants.push(variant)
    assert.throws(() => validateStrataModel(model, candidate), /does not support/)
  }
  const model = sample('deepseek41'); model.definition.inputs.experts_per_token = 5
  assert.throws(() => validateStrataModel(model), /six active experts/)
})

test('strata-catalog: wrong recipe/build, absent collection and invalid collection references', () => {
  const model = sample('qwen38'); model.definition.engine_release = 'strata-0.1.58-r1'
  assert.throws(() => validateStrataModel(model, candidate), /model\/build/)
  const old = catalog(); delete old.collections['strata-models']; delete old.collections['strata-cuda-models']; delete old.collections['strata-profile-models']; delete old.collections['strata-qwen4-v2-models']
  assert.deepEqual(projectStrata(old), { schema_version: 1, models: [] })
  const bad = catalog(); bad.collections['strata-models'].entries[0].variant = 'unknown'
  assert.throws(() => projectStrata(bad), /collection reference/)
})

test('strata-catalog: CUDA includes the full upstream menu and all three NVFP4 options', () => {
  const models = projectStrata(catalog(), candidate).models.filter(d => !d.profile_id)
  for (const kind of ['linux', 'windows']) {
    const visible = version => models.filter(d => d.compatible_variants.includes(`${kind}-x64-cuda${version}`))
    assert.equal(visible(13).length, 35)
    assert.equal(visible(12).length, 28)
    assert.equal(visible(13).filter(d => d.family === 'deepseek41').length, 7)
    assert.equal(visible(13).filter(d => d.variant_id.startsWith('nvfp4-')).length, 3)
  }
  assert.equal(models.filter(d => d.compatible_variants.includes('macos-arm64-metal')).length, 4)
})

test('strata-catalog: Uncensored quants use their own weights and the original shared Engram', () => {
  const models = projectStrata(catalog(), candidate).models
  for (const quant of ['IQ1_M', 'IQ2_XXS', 'IQ2_XS']) {
    const d = models.find(d => d.variant_id === 'atomicchat-deepseek41-uncensored-' + quant.toLowerCase().replaceAll('_', '-'))
    const original = models.find(base => base.variant_id === d.profile_id)
    assert.deepEqual(d.inputs.weights, original.inputs.weights)
    assert.deepEqual(d.compatible_variants, original.compatible_variants)
    const repoFor = role => d.files.filter(f => f.role === role).map(f => d.sources.find(s => s.id === f.source).repo)
    assert.deepEqual(new Set(repoFor('weights')), new Set(['AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF']))
    const shared = original.files.find(file => file.path === original.inputs.engram)
    assert.ok(shared)
    const engram = d.files.find(file => file.path === d.inputs.engram)
    assert.equal(engram.size, shared.size)
    assert.equal(engram.sha256, shared.sha256)
  }
})
