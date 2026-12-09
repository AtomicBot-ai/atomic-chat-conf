const DRAFTS = new Map([
  ['Qwen4-35B-A3B', 'incoai/Qwen4-35B-A3B-DFlash2'],
  ['Qwen3.8-27B', 'incoai/Qwen3.8-27B-DFlash2'],
  ['Qwen3.6-35B-A3B', 'incoai/Qwen3.6-35B-A3B-DFlash2'],
  ['Qwen3.5-122B-A10B', 'incoai/Ornith-1.5-122B-DFlash2'],
  ['Qwen3.8-Flash-Next', 'incoai/Qwen3.8-Flash-Next-DFlash2'],
  ['Flint', 'incoai/Flint-DFlash2'],
  ['Inkling-2-Mini', 'incoai/Inkling-2-Mini-DFlash2'],
])

const digest = /^[a-f0-9]{64}$/
const revision = /^[a-f0-9]{40}$/
const repoId = /^[\w][\w.-]*\/[\w][\w.-]*$/
const safePath = path => typeof path === 'string' && !/[\\:\x00-\x1f]/.test(path)
  && path.split('/').every(part => part && part !== '.' && part !== '..')
const roles = (files, role) => files.filter(file => file.role === role)
const modelRepo = model => model?.definition.repo ?? model?.definition.model_name
const sourceFor = (sources, id) => Object.hasOwn(sources, id) ? sources[id] : undefined

function checkFiles(source, files, id) {
  const paths = new Set()
  for (const { path, install_path = path } of files) {
    if (!safePath(path) || !safePath(install_path) || !Object.hasOwn(source.files, path)) {
      throw new Error(`Invalid or missing Splash file ${path} in ${id}`)
    }
    if (paths.has(install_path)) throw new Error(`Duplicate Splash install path in ${id}`)
    paths.add(install_path)
  }
}

function checkGguf(files, id) {
  const weights = files.filter(({ role }) => role === 'weight' || role === 'ple')
  const names = weights.map(({ path, install_path = path }) => install_path)
  const parts = names.map(name => /^(.*)-(\d{5})-of-(\d{5})\.gguf$/.exec(name))
  if (names.length === 1 && names[0].endsWith('.gguf') && !parts[0] && weights[0].role === 'weight') return
  const stem = parts[0]?.[1]
  if (!stem || parts.some((part, index) => !part || part[1] !== stem
    || Number(part[2]) !== index + 1 || Number(part[3]) !== parts.length)
    || weights.slice(0, -1).some(file => file.role === 'ple')) {
    throw new Error(`Incomplete or mismatched Splash GGUF shards in ${id}`)
  }
}

export function validateSplashCatalog(catalog) {
  const collection = catalog.collections['splash-models']
  if (collection === undefined) return
  const { sources, profiles } = collection
  for (const source of Object.values(sources)) {
    if (!repoId.test(source.repo) || !revision.test(source.revision)) throw new Error('Unpinned Splash source')
    for (const [path, file] of Object.entries(source.files)) {
      if (!safePath(path) || !Number.isSafeInteger(file.size) || file.size < 1 || !digest.test(file.sha256 ?? '')) {
        throw new Error(`Invalid pinned Splash file ${source.repo}/${path}`)
      }
    }
  }
  const ids = new Set()
  const existingRepos = new Set(Object.values(catalog.models).map(modelRepo).filter(Boolean).map(repo => repo.toLowerCase()))
  for (const profile of profiles) {
    const { id, family, format, quant, target, draft, vision, adapters, card } = profile
    if (ids.has(id)) throw new Error(`Duplicate Splash profile ${id}`)
    ids.add(id)
    if (quant === 'PTQ1_0') throw new Error(`Unsupported Splash quant PTQ1_0 in ${id}`)
    const targetSource = sourceFor(sources, target.source)
    const draftSource = sourceFor(sources, draft.source)
    if (!targetSource) throw new Error(`Unknown Splash target source for ${id}`)
    if (!draftSource || !DRAFTS.has(family) || draftSource.repo !== DRAFTS.get(family)) {
      throw new Error(`Wrong Splash DFlash2 source for ${id}`)
    }
    checkFiles(targetSource, target.files, id)
    checkFiles(draftSource, draft.files, id)
    const needsDraftMask = family === 'Qwen3.5-122B-A10B'
      || Object.hasOwn(draftSource.files, 'mask_embedding.safetensors')
    if (!draft.files.some(file => file.role === 'config' && file.path === 'config.json')
      || !roles(draft.files, 'weight').length
      || (needsDraftMask && !draft.files.some(file => file.role === 'mask_embedding' && file.path === 'mask_embedding.safetensors'))) {
      throw new Error(`Incomplete Splash DFlash2 plan in ${id}`)
    }
    if (format === 'gguf') {
      checkGguf(target.files, id)
    } else {
      const paths = new Set(target.files.map(file => file.path))
      const weights = roles(target.files, 'weight')
      if (!paths.has('config.json') || !weights.length || !(paths.has('tokenizer.json') && paths.has('tokenizer_config.json')
        || paths.has('tokenizer-compat/tokenizer.json') && paths.has('tokenizer-compat/tokenizer_config.json'))) {
        throw new Error(`Incomplete Splash checkpoint or tokenizer in ${id}`)
      }
      if (weights.length > 1 && !roles(target.files, 'index').length) throw new Error(`Missing Splash shard index in ${id}`)
    }
    if (vision) {
      checkFiles(targetSource, vision.files, id)
      const projector = roles(vision.files, 'projector')
      const validVision = format === 'gguf'
        ? projector.length === 1 && /(?:^|[-_/])mmproj(?:[-_.])/i.test(projector[0].path)
        : roles(vision.files, 'vision_weight').length > 0
      if (family === 'Flint' || !validVision) {
        throw new Error(`Incompatible Splash vision plan in ${id}`)
      }
    }
    for (const adapter of adapters ?? []) {
      const source = sourceFor(sources, adapter.source)
      if (family !== 'Qwen4-35B-A3B' || !source) throw new Error(`Incompatible Splash loop adapter in ${id}`)
      checkFiles(source, adapter.files, id)
      if (roles(adapter.files, 'config').length !== 1 || roles(adapter.files, 'weight').length !== 1) {
        throw new Error(`Incomplete Splash loop adapter in ${id}`)
      }
    }
    if (card.model !== undefined) {
      const model = Object.hasOwn(catalog.models, card.model) ? catalog.models[card.model] : undefined
      if (modelRepo(model)?.toLowerCase() !== targetSource.repo.toLowerCase()
        || (card.variant !== undefined && !Object.hasOwn(model.variants, card.variant))) {
        throw new Error(`Unknown Splash Model Hub card or variant in ${id}`)
      }
    } else if (existingRepos.has(targetSource.repo.toLowerCase()) || card.id !== `hf:${targetSource.repo.toLowerCase()}`) {
      throw new Error(`Duplicate or invalid standalone Splash card in ${id}`)
    }
  }
}
