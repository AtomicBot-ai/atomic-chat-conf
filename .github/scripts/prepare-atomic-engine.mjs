import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const config = (file) => read(new URL('../../' + file, import.meta.url))

function catalogQuants(catalog) {
  const quants = []
  for (const { model, variant } of catalog.collections['atomic-engine-models'].entries) {
    const card = catalog.models[model]
    const paths = card?.variants?.[variant]?.files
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
      quants.push({
        model_repo: model.slice('chat:'.length),
        model_id,
        weights: files.map(({ size, sha256 }) => ({ size, sha256 })),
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

  // Production publishes the newest qualified support matrix first.
  const template = previous.releases[0]
  if (!template) throw new Error('Missing published Atomic Engine release template')
  const pins = catalogQuants(catalog)
  const variants = template.variants.map((base) => {
    const rows = index.artifacts.filter((a) => a.target === base.target)
    const asset = rows[0]
    const windows = base.target.startsWith('windows')
    const filename = 'atomic-engine-' + version + '-' + base.target + (windows ? '.zip' : '.tar.gz')
    if (
      rows.length !== 1 ||
      asset.engine_version !== version ||
      asset.filename !== filename ||
      asset.source_revision !== revision ||
      !asset.executable_paths?.includes(base.executable) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      !/^[a-f0-9]{64}$/.test(asset.sha256)
    )
      throw new Error('Incomplete or mismatched release asset for ' + base.target)
    const metal = base.target === 'macos-arm64-metal'
    return {
      ...base,
      engine: { name: filename, size: asset.size, sha256: asset.sha256 },
      args: ['--model', '{weights}', '--max-context', '{context}', ...(metal ? ['--qwen4-metal-fast'] : [])],
      mtp_args: metal ? ['--qwen4-mtp', '--window', '2', '--lookup', '0'] : [],
      mtp_off_args: ['--no-draft'],
      quants: pins.map((pin) => ({ ...base.quants[0], ...pin, context_length: 131072 })),
    }
  })
  return { tag: index.tag, minimum_core_version: template.minimum_core_version, adapter_version: 2, variants }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, revision] = process.argv.slice(2)
  if (!file || !revision)
    throw new Error('Usage: prepare-atomic-engine.mjs <upstream-manifest.json> <tag-commit>')
  const candidate = prepareAtomicEngine(
    read(file),
    revision,
    config('models/catalog.json'),
    config('backends/atomic-engine-manifest.json')
  )
  console.log(JSON.stringify(candidate, null, 2))
}
