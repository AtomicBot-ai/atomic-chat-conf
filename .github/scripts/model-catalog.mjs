// The only editable model data is models/catalog.json. Legacy files are projections.
import { validateFastflowlm, projectFastflowlm } from './fastflowlm-models.mjs'
import { validateStrataModel, projectStrata, strataCollections } from './strata-catalog.mjs'
import { validateSplashCatalog } from './splash-catalog.mjs'
export const COLLECTION_FIELDS = {
  audio: 'models', 'atomic-prism-models': 'families', 'staff-picks': 'picks', diffusion: 'families', embedding: 'models', decision: 'models',
  'litert-lm-models': 'models', 'geniex-models': 'models', 'foundry-local-models': 'models',
}
export const COMMIT = /^[0-9a-f]{40}$/
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// Hub shows the date of the selected HF commit, even when main has moved on.
export function updateChatLastModified(model, { sha, lastModified }) {
  if (model.kind !== 'chat' || model.definition.revision !== sha ||
      typeof lastModified !== 'string' || !Number.isFinite(Date.parse(lastModified))) return false
  const date = new Date(lastModified).toISOString()
  if (model.metadata?.lastModified === date) return false
  model.metadata ??= {}
  model.metadata.lastModified = date
  return true
}

export function validateCatalog(catalog, options) {
  if (!record(catalog) || catalog.schema_version !== 1 || !record(catalog.models) || !record(catalog.collections)) {
    throw new Error('Invalid Atomic Chat model catalog version or structure')
  }
  const checkSources = value => {
    if (Array.isArray(value)) return value.forEach(checkSources)
    if (!record(value)) return
    if (typeof value.repo === 'string' || typeof value.model_name === 'string') {
      if (!COMMIT.test(value.revision ?? '')) throw new Error(`Missing immutable revision for ${value.repo ?? value.model_name}`)
    }
    if (value.revision !== undefined && !COMMIT.test(value.revision)) throw new Error('Invalid model revision')
    Object.values(value).forEach(checkSources)
  }
  const flmVariants = new Set()
  for (const [id, model] of Object.entries(catalog.models)) {
    if (!id || !record(model) || typeof model.kind !== 'string' || typeof model.format !== 'string' || !record(model.variants) || !record(model.definition)) throw new Error(`Invalid model ${id}`)
    checkSources(model.definition)
    if (Object.values(strataCollections).includes(model.kind)) validateStrataModel(model)
    if (model.kind === 'fastflowlm') {
      validateFastflowlm(model, options)
      if (flmVariants.has(model.definition.variant_id)) throw new Error('Duplicate FastFlowLM variant_id')
      flmVariants.add(model.definition.variant_id)
    }
    if (model.kind === 'auxiliary' && model.definition.method === 'dspark') {
      const { target, repo, quant, target_sha256, target_size } = model.definition
      const repoId = /^[\w-][\w.-]*\/[\w-][\w.-]*$/
      if (!repoId.test(target) || !repoId.test(repo) || (model.definition.target_repo !== undefined && !repoId.test(model.definition.target_repo)) || !quant || !/^[a-f0-9]{64}$/.test(target_sha256)
          || !Number.isSafeInteger(target_size) || target_size <= 0 || model.format !== 'gguf'
          || model.files?.length !== 1 || !/^.+\.gguf(?:_file)?$/i.test(model.files[0].path)
          || !model.files[0].sha256 || !model.files[0].size) throw new Error(`Invalid DSpark file plan for ${id}`)
    }
    if (model.kind === 'chat' && (!Array.isArray(model.files) || model.files.length === 0)) throw new Error('Missing catalog file plan')
    if (Array.isArray(model.files)) for (const file of model.files) {
      if (file?.modelscope_revision !== undefined && (!COMMIT.test(file.modelscope_revision) ||
          !file.sha256 || model.definition.gated || model.definition.private ||
          /uncensored|abliterated/i.test([id, model.definition.model_name, model.definition.repo, file.path].join('/'))))
        throw new Error('Invalid ModelScope mirror pin')
      if (file?.lazy_tensor_bytes !== undefined && (model.kind !== 'chat' || model.format !== 'gguf' || !file.sha256 || !Number.isSafeInteger(file.lazy_tensor_bytes) || file.lazy_tensor_bytes <= 0 || file.lazy_tensor_bytes >= file.size)) throw new Error('Invalid lazy GGUF tensor bytes')
      if (!record(file) || typeof file.path !== 'string' || file.path.split(/[\\/]/).some(p => !p || p === '.' || p === '..') || !Number.isSafeInteger(file.size) || file.size < 0 || (file.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(file.sha256))) throw new Error('Invalid catalog file metadata')
    }
  }
  for (const name of ['recommended', ...Object.keys(COLLECTION_FIELDS)]) projectCollection(catalog, name)
  if (catalog.collections['atomic-engine-discovery']) projectCollection(catalog, 'atomic-engine-discovery')
  projectFastflowlm(catalog, options)
  projectStrata(catalog, options?.strataCandidate)
  validateSplashCatalog(catalog)
  return catalog
}

/** Restore the historical wire shape, including which entries did not expose revision. */
export function projectCollection(catalog, name, pinned = false) {
  if (name === 'strata-models') return projectStrata(catalog)
  if (name === 'fastflowlm-models') return projectFastflowlm(catalog)
  const collection = catalog.collections[name]
  if (!record(collection) || !record(collection.header)) throw new Error(`Missing model collection ${name}`)
  const atomic = name === 'atomic-engine-models' || name === 'atomic-engine-discovery'
  const model = (id, variant) => {
    const entry = catalog.models[id]
    if (!entry) throw new Error(`Unknown model reference ${id}`)
    if (typeof variant !== 'string' || !record(entry.variants[variant])) throw new Error(`Unknown model variant ${variant} of ${id}`)
    const expectedKind = name === 'recommended' || name === 'staff-picks' || atomic ? 'chat' : name === 'atomic-prism-models' ? 'prism' : name.replace(/-models$/, '')
    if (entry.kind !== expectedKind) throw new Error(`Invalid model kind in ${name}`)
    const data = structuredClone(entry.definition)
    if (!pinned) for (const path of entry.omit_revisions ?? []) {
      const parts = path.split('.')
      const key = parts.pop()
      const parent = parts.reduce((value, part) => value?.[part], data)
      if (parent) delete parent[key]
    }
    return data
  }
  if (name !== 'recommended') {
    if (!Array.isArray(collection.entries)) throw new Error(`Invalid entries of ${name}`)
    return { ...collection.header, [atomic ? 'models' : COLLECTION_FIELDS[name]]: collection.entries.map(ref => model(ref.model, ref.variant)) }
  }
  const recommendations = entries => entries.map(({ model: id, variant, projector_variant: projector, ...rest }) => {
    const data = model(id, variant)
    const variants = catalog.models[id].variants
    if (projector !== undefined) model(id, projector)
    return { model_name: data.model_name, ...(pinned ? { revision: data.revision } : {}), ...rest,
      ...(variants[variant].quant ? { quant: variants[variant].quant } : {}),
      ...(projector !== undefined ? { mmproj_quant: variants[projector].quant } : {}),
    }
  })
  return {
    ...collection.header,
    recommendations: recommendations(collection.recommendations),
    ...(collection.low_spec_recommendations ? { low_spec_recommendations: recommendations(collection.low_spec_recommendations) } : {}),
    ...(collection.tiers ? { tiers: Object.fromEntries(Object.entries(collection.tiers).map(([tier, entries]) => [tier, recommendations(entries)])) } : {}),
  }
}
