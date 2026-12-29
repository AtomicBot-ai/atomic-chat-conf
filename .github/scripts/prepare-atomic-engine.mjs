import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { engineCollections } from './model-catalog.mjs'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const config = (file) => read(new URL('../../' + file, import.meta.url))

const museRepo = 'AtomicChat/Muse-Glimmer-1.5-30B-GGUF'
const nanoRepo = 'AtomicChat/NemoChonk-Nano-95B-A7B-GGUF'
const museMetal = 'AtomicChat/Muse-Glimmer-1.5-30B-IQ4_XS'
const museCuda = 'AtomicChat/Muse-Glimmer-1.5-30B-GSQ-RCO-7460M-IQ2_XXS_XS'
const nanoIds = ['IQ2_M', 'Q4_K_M', 'MXFP4_MOE'].map(q => 'AtomicChat/NemoChonk-Nano-95B-A7B-Preview-' + q)
const assetNames = {
  'macos-arm64-metal': ['selector.bin', 'vocab.bin'],
  'linux-x86_64-cuda13': ['muse-rep.bin', 'selector.bin'],
  'windows-x86_64-cuda13': ['muse-rep.bin'],
}
const validPin = file => Number.isSafeInteger(file?.size) && file.size > 0 && /^[a-f0-9]{64}$/.test(file.sha256)

function museAssets(catalog, target) {
  const assets = catalog.models['chat:' + museRepo]?.variants['atomic-engine']?.muse_assets
  if (assets?.repo !== museRepo || !/^[a-f0-9]{40}$/.test(assets.revision) ||
      !Array.isArray(assets.files) || assets.files.length !== 3 || !assetNames[target])
    throw new Error('Invalid Muse assets for ' + target)
  const files = assetNames[target].map(name => {
    const file = assets.files.find(f => f.name === name)
    if (!validPin(file)) throw new Error('Invalid Muse asset: ' + name)
    return { name, size: file.size, sha256: file.sha256 }
  })
  return { repo: museRepo, revision: assets.revision, files }
}

// Only the native worker's exact layouts are eligible. A new Hub file needs its own review.
function textQuant(pin, files, selection) {
  const { runtime, context_length, tools } = selection
  const muse = runtime === 'muse-glimmer'
  const draftPath = muse ? 'dflash-Muse-Glimmer-1.5-30B-Q4_0.gguf' : 'dflash2/model.safetensors'
  const draft = selection.dflash2?.[draftPath]
  const name = pin.model_id.slice('AtomicChat/'.length)
  const expected = muse ? [name + '.gguf'] : pin.model_id === nanoIds[0] ? [name + '/' + name + '.gguf'] :
    ['00001', '00002'].map(part => name + '/' + name + '-' + part + '-of-00002.gguf')
  if (tools !== true || pin.model_repo !== (muse ? museRepo : nanoRepo) ||
      !(muse ? [museMetal, museCuda] : nanoIds).includes(pin.model_id) ||
      files.length !== expected.length || files.some((file, i) => file.path !== expected[i]) ||
      context_length !== (muse ? 32768 : 1048576) || !validPin(draft) || !/^[a-f0-9]{40}$/.test(draft.revision))
    throw new Error('Invalid ' + runtime + ' selection for ' + pin.model_id)
  return {
    ...pin, runtime, context_length, tools, reasoning: !muse, mtp: false,
    dflash2: { size: draft.size, sha256: draft.sha256, revision: draft.revision },
  }
}

function companion(card, path) {
  const file = card.files.find((f) => f.path === path)
  if (
    !file || file.model_id || !/^[\w-][\w.-]*\.gguf$/.test(path) ||
    !Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256)
  )
    throw new Error('Invalid Maya companion: ' + path)
  return [{ name: path, size: file.size, sha256: file.sha256 }]
}

function qwenDraft(catalog) {
  const repo = 'AtomicChat/Qwen4-35B-A3B-Uncensored-GSQ-RCO-GGUF'
  const card = catalog.models['chat:' + repo]
  const revision = card?.definition.revision
  const files = card?.variants['atomic-engine']?.dflash2
  const pin = (name) => {
    const file = files?.[name]
    if (!/^[a-f0-9]{40}$/.test(revision) || !file ||
        !Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256))
      throw new Error('Missing Qwen4 DFlash2 pin for ' + name)
    return { size: file.size, sha256: file.sha256 }
  }
  return {
    repo, revision,
    'config.json': pin('config.json'),
    'model.safetensors': pin('model.safetensors'),
    LICENSE: pin('LICENSE'),
  }
}

export function catalogQuants(catalog) {
  const quants = []
  for (const { model, variant, name } of engineCollections.flatMap(name =>
    (catalog.collections[name]?.entries ?? []).map(ref => ({ ...ref, name })))) {
    const card = catalog.models[model]
    const selection = card?.variants?.[variant]
    const paths = selection?.files
    const maya = selection?.runtime === 'maya-ds4'
    const text = ['muse-glimmer', 'nemochonk'].includes(selection?.runtime)
    if (text !== (name === 'atomic-engine-v5-models'))
      throw new Error('Incompatible engine collection for ' + model)
    if (selection?.runtime !== undefined && !maya && !text) throw new Error('Unknown runtime for ' + model)
    if ([museRepo, nanoRepo].includes(model.slice('chat:'.length)) && !text)
      throw new Error('Missing runtime for ' + model)
    if (text && (variant !== 'atomic-engine' || !/^[a-f0-9]{40}$/.test(card.definition?.revision) ||
        !Array.isArray(paths) || new Set(paths).size !== paths.length))
      throw new Error('Invalid text worker selection for ' + model)
    if (!model.startsWith('chat:') || card?.format !== 'gguf' || !paths?.length)
      throw new Error('Invalid Atomic Engine catalog variant: ' + model)
    const ids = new Set()
    for (const path of paths) {
      const file = card.files.find((f) => f.path === path)
      if (
        !file?.model_id ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isSafeInteger(file.size) ||
        file.size <= 0 ||
        (file.lazy_tensor_bytes !== undefined &&
          (!Number.isSafeInteger(file.lazy_tensor_bytes) ||
            file.lazy_tensor_bytes <= 0 ||
            file.lazy_tensor_bytes >= file.size))
      )
        throw new Error('Missing catalog pin for ' + path)
      ids.add(file.model_id)
    }
    for (const model_id of ids) {
      const files = card.files
        .filter((f) => f.model_id === model_id)
        .sort((a, b) => a.path.localeCompare(b.path))
      if (!files.every((f) => paths.includes(f.path))) throw new Error('Incomplete shard set for ' + model_id)
      const pin = {
        model_repo: model.slice('chat:'.length),
        // Released Hub clients use the sanitized CUDA id on the shared GGUF card.
        model_id: selection.runtime === 'muse-glimmer' && model_id === museCuda.replace('1.5', '1_5')
          ? museCuda : model_id,
        weights: files.map(({ size, sha256 }) => ({ size, sha256 })),
      }
      if (text) {
        quants.push(textQuant(pin, files, selection))
        continue
      }
      if (maya) {
        if (!Number.isSafeInteger(selection.context_length) || selection.context_length <= 0 ||
            selection.dspark === selection.projector)
          throw new Error('Invalid Maya selection for ' + model)
        quants.push({
          ...pin,
          runtime: selection.runtime,
          context_length: selection.context_length,
          tools: true,
          reasoning: true,
          mtp: false,
          dspark: companion(card, selection.dspark),
          projectors: companion(card, selection.projector),
        })
        continue
      }
      quants.push({
        ...pin,
        resident_weight_bytes: files.reduce(
          (total, file) => total + file.size - (file.lazy_tensor_bytes ?? 0),
          0
        ),
      })
    }
  }
  return quants
}

/** Build a candidate for qualification from the engine's release index and the Hub file pins. */
export function prepareAtomicEngine(index, revision, catalog, previous) {
  const version = /^atomic-v(\d+\.\d+\.\d+)-r[1-9]\d*$/.exec(index.tag)?.[1]
  if (
    !version ||
    index.schema_version !== 1 ||
    !Array.isArray(index.artifacts) ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    previous.releases.some((r) => r.tag === index.tag)
  )
    throw new Error('Expected a new stable release index and its tag commit')

  // Skip partial hotfixes (e.g. Windows-only r10) even when an input archive is missing.
  const template = previous.releases.find(r => Object.keys(assetNames).every(target =>
    r.variants.some(v => v.target === target)))
  if (!template) throw new Error('Missing published Atomic Engine release template')
  const pins = catalogQuants(catalog)
  const v5 = index.tag === 'atomic-v0.1.66-r16' || template.adapter_version === 5
  const maya = template.adapter_version >= 3 ||
    index.artifacts.some((a) => a.executable_paths?.includes('maya-ds4') || a.executable_paths?.includes('maya-ds4.exe'))
  const variants = template.variants.map((base) => {
    const rows = index.artifacts.filter((a) => a.target === base.target)
    const asset = rows[0]
    const windows = base.target.startsWith('windows')
    const worker = maya && base.target.endsWith('-cuda13') ? (windows ? 'maya-ds4.exe' : 'maya-ds4') : undefined
    const filename = 'atomic-engine-' + version + '-' + base.target + (windows ? '.zip' : '.tar.gz')
    if (
      rows.length !== 1 ||
      asset.engine_version !== version ||
      asset.filename !== filename ||
      asset.source_revision !== revision ||
      !Array.isArray(asset.executable_paths) ||
      !asset.executable_paths.includes(base.executable) ||
      (worker && !asset.executable_paths.includes(worker)) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      !/^[a-f0-9]{64}$/.test(asset.sha256)
    )
      throw new Error('Incomplete or mismatched release asset for ' + base.target)
    const metal = base.target === 'macos-arm64-metal'
    const auto3 = index.tag === 'atomic-v0.1.66-r8' || base.mtp_args.includes('--spec-auto')
    // Keep each qualified Qwen context limit, including the smaller MTP-v2 windows.
    const qwen = base.quants.filter((q) => !q.runtime)
    const qwenPins = pins.filter((pin) => !pin.runtime)
    // Keep the published order when the Hub groups shards differently.
    const order = new Map(qwen.map((q, i) => [q.model_id, i]))
    qwenPins.sort((a, b) =>
      (order.get(a.model_id) ?? qwen.length) - (order.get(b.model_id) ?? qwen.length)
    )
    const quants = qwenPins.map((pin) => {
      const prior = qwen.find((q) => q.model_id === pin.model_id)
      return { ...(prior ?? qwen[0]), ...pin, context_length: maya && prior ? prior.context_length : 131072 }
    })
    if (worker) {
      quants.push(...pins.filter((pin) => pin.runtime === 'maya-ds4'))
      // Keep r7 installations of the two superseded DeepSeek Uncensored downloads usable.
      for (const q of base.quants) {
        if (q.runtime === 'maya-ds4' && !quants.some((pin) => pin.model_id === q.model_id) &&
            quants.some((pin) => pin.model_repo === q.model_repo &&
              pin.model_id === q.model_id.replace('-GSQ-RCO-', '-GSQ-RCO-v2-')))
          quants.push(q)
      }
    }
    if (!v5 && template.adapter_version === 4) {
      // Preserve the older Nano pins verbatim, including their revision-less draft.
      quants.push(...base.quants.filter(q => q.runtime === 'nemochonk'))
    }
    if (v5) {
      const ids = metal ? [museMetal, nanoIds[0]] : [museCuda, ...nanoIds]
      for (const id of ids) {
        const matches = pins.filter(pin => pin.model_id === id)
        if (matches.length !== 1 || !['muse-glimmer', 'nemochonk'].includes(matches[0].runtime))
          throw new Error('Missing or duplicate catalog selection for ' + id)
        const quant = { ...matches[0] }
        if (windows && quant.runtime === 'muse-glimmer') delete quant.dflash2
        quants.push(quant)
      }
    }
    return {
      ...base,
      ...(v5 ? { muse_assets: museAssets(catalog, base.target) } : {}),
      ...(worker ? { maya_executable: worker } : {}),
      ...(auto3 && base.target.endsWith('-cuda13') ? { dflash2: qwenDraft(catalog) } : {}),
      engine: { name: filename, size: asset.size, sha256: asset.sha256 },
      args: ['--model', '{weights}', '--max-context', '{context}', ...(metal ? ['--qwen4-metal-fast'] : [])],
      // Core uses a separate command for Maya and substitutes --no-draft when MTP is off.
      mtp_args: metal ? ['--qwen4-mtp', '--window', '2', '--lookup', '0'] : auto3 ? ['--spec-auto'] : [],
      mtp_off_args: ['--no-draft'],
      quants,
    }
  })
  return {
    tag: index.tag,
    minimum_core_version: v5 && template.adapter_version < 5 ? '0.26.10' :
      maya && template.adapter_version === 2 ? '0.26.0' : template.minimum_core_version,
    adapter_version: v5 ? 5 : template.adapter_version === 4 ? 4 : maya ? 3 : 2,
    variants,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...args] = process.argv.slice(2)
  const catalog = config('models/catalog.json')
  if (file === '--extra-quants') {
    const pins = catalogQuants(catalog)
    const quants = args.map((id) => pins.find((q) => q.model_id === id))
    if (!args.length || new Set(args).size !== args.length || quants.includes(undefined))
      throw new Error('Expected distinct model IDs from the Atomic Engine catalog')
    if (quants.some(q => ['muse-glimmer', 'nemochonk'].includes(q.runtime)))
      throw new Error('Muse and Nano require a target-specific adapter 5 release')
    console.log(JSON.stringify(quants, null, 2))
  } else {
    const [revision] = args
    if (!file || !revision)
      throw new Error('Usage: prepare-atomic-engine.mjs <upstream-manifest.json> <tag-commit> | --extra-quants <model-id>...')
    const candidate = prepareAtomicEngine(read(file), revision, catalog, config('backends/atomic-engine-manifest.json'))
    console.log(JSON.stringify(candidate, null, 2))
  }
}
