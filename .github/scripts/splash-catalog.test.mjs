import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { validateSplashCatalog } from './splash-catalog.mjs'

const original = JSON.parse(readFileSync('models/catalog.json', 'utf8'))
const collection = catalog => catalog.collections['splash-models']
const profile = (catalog, id) => collection(catalog).profiles.find(candidate => candidate.id === id)

test('keeps linked quants distinct and permits a standalone Model Hub card', () => {
  validateSplashCatalog(original)
  const q4 = profile(original, 'qwen36-gguf')
  const q6 = profile(original, 'qwen36-gguf-q6')
  assert.equal(q4.card.model, q6.card.model)
  assert.deepEqual([q4.card.variant, q6.card.variant], ['Q4_K_M', 'Q6_K'])
  assert.notDeepEqual(q4.target.files, q6.target.files)
  const standalone = profile(original, 'inkling-original')
  assert.equal(standalone.card.id, 'hf:thinkingmachines/inkling-2-mini')
  assert.ok(standalone.card.title)
  const duplicate = structuredClone(original)
  profile(duplicate, 'qwen36-gguf').card = { id: 'hf:atomicchat/qwen3.6-35b-a3b-gguf', title: 'Qwen3.6' }
  assert.throws(() => validateSplashCatalog(duplicate), /standalone Splash card/)
})

test('requires a complete ordered GGUF shard set and preserves both PLE choices', () => {
  const bf16 = profile(original, 'qwen4-shared-ple-bf16')
  const q8 = profile(original, 'qwen4-shared-ple-q8')
  const bf16Table = bf16.target.files.at(-1)
  const q8Table = q8.target.files.at(-1)
  assert.equal(bf16Table.role, 'ple')
  assert.equal(bf16Table.install_path, q8Table.install_path)
  assert.notEqual(bf16Table.path, q8Table.path)
  assert.equal(bf16.recommended, true)
  assert.equal(q8.recommended, false)
  assert.equal(bf16.card.id, q8.card.id)
  assert.ok(collection(original).sources[bf16.target.source].files[bf16Table.path].size
    > collection(original).sources[q8.target.source].files[q8Table.path].size)
  const missing = structuredClone(original)
  profile(missing, 'qwen4-shared-ple-q8').target.files.shift()
  assert.throws(() => validateSplashCatalog(missing), /Incomplete or mismatched Splash GGUF shards/)
})

test('rejects PTQ1_0 and a DFlash2 from another family', () => {
  assert.equal(profile(original, 'bonsai2').quant, 'PQ2_0')
  assert.equal(profile(original, 'bonsai25').quant, 'PQ2_0')
  const wrongQuant = structuredClone(original)
  profile(wrongQuant, 'bonsai25').quant = 'PTQ1_0'
  assert.throws(() => validateSplashCatalog(wrongQuant), /Unsupported Splash quant PTQ1_0/)
  const wrongDraft = structuredClone(original)
  profile(wrongDraft, 'bonsai2').draft = profile(wrongDraft, 'flint-gguf').draft
  assert.throws(() => validateSplashCatalog(wrongDraft), /Wrong Splash DFlash2 source/)
})

test('requires the known draft mask, tokenizer-compat pair and pinned projector', () => {
  const missingMask = structuredClone(original)
  const ornith = profile(missingMask, 'ornith-gguf')
  ornith.draft.files = ornith.draft.files.filter(file => file.role !== 'mask_embedding')
  assert.throws(() => validateSplashCatalog(missingMask), /Incomplete Splash DFlash2/)
  const missingTokenizer = structuredClone(original)
  const modelopt = profile(missingTokenizer, 'qwen4-modelopt')
  modelopt.target.files = modelopt.target.files.filter(file => file.path !== 'tokenizer-compat/tokenizer_config.json')
  assert.throws(() => validateSplashCatalog(missingTokenizer), /Incomplete Splash checkpoint or tokenizer/)
  const wrongProjector = structuredClone(original)
  profile(wrongProjector, 'inkling-gguf').vision.files = profile(wrongProjector, 'bonsai2').vision.files
  assert.throws(() => validateSplashCatalog(wrongProjector), /Invalid or missing Splash file/)
})

test('only accepts pinned model files and can share the Strata draft', () => {
  const profileDraft = profile(original, 'flash-strata-target').draft
  const source = collection(original).sources[profileDraft.source]
  const strata = Object.values(original.models).flatMap(model => model.definition.sources ?? [])
  assert.ok(strata.some(entry => entry.repo === source.repo && entry.revision === source.revision))
  const missingHash = structuredClone(original)
  delete collection(missingHash).sources[profileDraft.source].files[profileDraft.files[0].path].sha256
  assert.throws(() => validateSplashCatalog(missingHash), /Invalid pinned Splash file/)
})
