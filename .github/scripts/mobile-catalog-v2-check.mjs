import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// These profile IDs are checked before OS filtering in 1.9.16. Keep this
// list frozen: new native profiles belong in extensions, even for iOS only.
const legacyProfiles = {
  inkling: [
    'AtomicChat/Inkling-2-Mini-GGUF/Inkling-2-Mini-AD-IQ1_S.gguf',
    'AtomicChat/Inkling-2-Mini-GGUF/Inkling-2-Mini-AD-IQ2_M.gguf',
    'AtomicChat/Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-AD-IQ2_XS.gguf',
  ],
  'lfm-audio': ['LiquidAI/LFM3-Audio-2B-GGUF', 'LiquidAI/LFM3-Omni-2B-GGUF'],
  edge0: ['Edge0/Edge0-8B-A1B-preview', 'Edge0/Edge0-35B-A3B-preview'],
  coreai: ['AtomicChat/Qwen3-0.6B-CoreAI-preview', 'AtomicChat/Qwen3-1.7B-CoreAI-preview', 'AtomicChat/Qwen3-4B-CoreAI-preview'],
}

for (const path of ['models/mobile-v2.json', 'models/mobile-v2-dev.json']) {
  const { models, collections, updated_at, extensions = {} } = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(new Date(updated_at).toISOString(), updated_at.replace(/(\d{2})Z$/, '$1.000Z'), path)
  const ids = new Set()
  const projectors = new Set()
  for (const [section, list] of Object.entries(collections)) {
    for (const os of ['ios', 'android']) {
      const keys = list[os]
      assert.equal(new Set(keys).size, keys.length, section)
      for (const key of keys) {
        assert(models[key]?.variants.some(v => v.platforms.includes(os)), [section, os, key].join(' '))
      }
    }
  }
  const slots = new Set()
  for (const [key, card] of Object.entries(extensions)) {
    assert(!Object.hasOwn(models, key), 'Duplicate card: ' + key)
    for (const [os, positions] of Object.entries(card.positions ?? {})) {
      assert(card.variants.some(v => v.platforms.includes(os)), key + ' unavailable on ' + os)
      for (const [section, rank] of Object.entries(positions)) {
        const slot = [os, section, rank].join(' ')
        assert(!slots.has(slot), 'Duplicate position: ' + slot)
        slots.add(slot)
      }
    }
  }
  for (const [key, card] of Object.entries({ ...models, ...extensions })) {
    for (const v of card.variants) {
      const { id, engine, source, projector } = v
      if (Object.hasOwn(models, key) && !['llama', 'mlx', 'coreml-diffusion'].includes(engine)) {
        assert(legacyProfiles[engine]?.includes(id), 'Move this profile to extensions: ' + id)
      }
      assert(!ids.has(id) && !id.startsWith('local/'), id)
      ids.add(id)
      const icon = v.iconUrl ?? card.iconUrl
      if (!/^[a-z][\w-]*$/i.test(icon)) {
        const url = new URL(icon)
        assert(url.protocol === 'https:' && !url.username && !url.password, id)
      }
      assert.equal(new Set(v.platforms).size, v.platforms.length, id)
      if (['mlx', 'edge0', 'coreai', 'coreml-diffusion'].includes(engine)) {
        assert.deepEqual(v.platforms, ['ios'], id)
      }
      const { files, repository } = source
      assert.equal(new Set(files.map(f => f.name.toLowerCase())).size, files.length, id)
      for (const file of files) {
        assert(!/^atomic-.*\.json$/i.test(file.name), id)
        assert(file.sha256 ? !file.gitBlob : engine === 'mlx' && file.gitBlob && file.size <= 32 * 1024 ** 2, id)
      }
      if (/UD-Q2_K_XL\.gguf$/i.test(id)) assert(v.forceCpu, id)
      if (engine === 'inkling' && id.startsWith('AtomicChat/Qwen4-')) {
        assert.equal(files.length, 2, id)
        assert.equal(repository, id.slice(0, id.lastIndexOf('/')), id)
        assert(files[0].name.endsWith('-00001-of-00002.gguf'), id)
        assert.equal(files[1].name, files[0].name.replace(/-00001-of-00002\.gguf$/, '-00002-of-00002.gguf'), id)
        if (id === 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF/Qwen4-35B-A3B-Uncensored-AD-IQ2_XS.gguf') {
          assert.deepEqual(v.platforms, ['ios'], id)
          assert(files[0].name.startsWith('Qwen4-35B-A3B-Uncensored-'), id)
        }
      } else if (['llama', 'inkling'].includes(engine)) {
        assert.equal(files.length, 1, id)
        assert.equal(repository + '/' + files[0].name, id)
        assert(id.endsWith('.gguf'), id)
      }
      if (engine === 'mlx') {
        assert.equal(repository, id)
        assert(files.some(f => f.name === 'config.json') && files.some(f => /\.(safetensors|model)$/.test(f.name)), id)
      }
      if (v.features?.vision && engine !== 'mlx') assert(projector, id)
      if (projector) {
        assert(engine === 'llama' && projector.id.endsWith('.gguf'), id)
        projectors.add(projector.id)
      }
    }
  }
  assert(ids.size || path.endsWith('-dev.json'), path)
  for (const id of projectors.keys()) assert(!ids.has(id), id)
  console.log(path, ids.size, 'variants verified')
}
