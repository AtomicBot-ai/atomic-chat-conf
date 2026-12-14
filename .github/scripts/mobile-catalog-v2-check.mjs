import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const icons = 'https://raw.githubusercontent.com/AtomicBot-ai/atomic-chat-conf/main/models/icons/'

for (const path of ['models/mobile-v2.json', 'models/mobile-v2-dev.json']) {
  const { models, collections, updated_at } = JSON.parse(readFileSync(path, 'utf8'))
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
  for (const card of Object.values(models)) {
    for (const v of card.variants) {
      const { id, engine, source, projector } = v
      assert(!ids.has(id) && !id.startsWith('local/'), id)
      ids.add(id)
      const icon = v.iconUrl ?? card.iconUrl
      if (!/^[a-z][\w-]*$/i.test(icon)) {
        const url = new URL(icon)
        assert(url.protocol === 'https:' && !url.username && !url.password, id)
        if (icon.startsWith(icons)) {
          const name = icon.slice(icons.length)
          assert(/^[a-z0-9_-]+\.png$/i.test(name), icon)
          const png = readFileSync('models/icons/' + name)
          assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', icon)
        }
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
        files.forEach((f, i) => assert(f.name.endsWith(`-0000${i + 1}-of-00002.gguf`), id))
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
