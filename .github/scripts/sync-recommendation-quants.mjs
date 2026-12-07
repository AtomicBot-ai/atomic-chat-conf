import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMMIT, validateCatalog } from './model-catalog.mjs'
import { canonicalJSON } from './runtime-descriptor-immutability.mjs'
import { withoutStrata } from './strata-legacy-catalog.mjs'

const catalogPath = new URL('../../models/catalog.json', import.meta.url)
const snapshotPath = new URL('../fixtures/strata/legacy-snapshot.json', import.meta.url)
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
const digest = (catalog) =>
  createHash('sha256')
    .update(canonicalJSON(withoutStrata(catalog)))
    .digest('hex')

function recommendedIds(collections) {
  const { recommendations, low_spec_recommendations = [], tiers = {} } = collections.recommended
  const refs = [
    ...recommendations,
    ...low_spec_recommendations,
    ...Object.values(tiers).flat(),
    ...collections['staff-picks'].entries
  ]
  return new Set(refs.map((ref) => ref.model))
}

const shardSuffix = /-(\d{5})-of-(\d{5})(?=\.gguf$)/i

// Projectors are part of the chat file plan. Other standalone GGUF companions
// follow the exclusions in the desktop Hub's isNonWeightGgufFile.
function isWeightOrProjector(path) {
  if (!/\.gguf$/i.test(path)) return false
  if (/mmproj/i.test(path)) return true
  const base = path.split('/').pop().toLowerCase().replace(shardSuffix, '').slice(0, -5)
  if (/(^|\/)mtp\//i.test(path) || /^mtp[-_.]/.test(base)) return false
  if (/[-_]mtp$/.test(base) && !/[-_](?:i?q\d[0-9a-z_]*|bf16|f16|f32|mxfp\d[0-9a-z_]*)[-_]mtp$/.test(base))
    return false
  return !/^(?:imatrix|ggml-vocab|vocab|eagle3|tokenizer|vocoder|audio(?:de|en)coder)(?:[-_.]|$)|[-_.]imatrix$|(?:^|[-_.])(?:dflash|dspark)(?:[-_.]|$)|gemma[-_.]?4.*[-_.]assistant(?:[-_.]|$)/.test(
    base
  )
}

function additionsFor(model, metadata) {
  if (!COMMIT.test(metadata.sha ?? '') || !Array.isArray(metadata.siblings))
    throw new Error('incomplete HF metadata')
  const known = new Map(model.files.map((file) => [file.path, file]))
  const upstream = new Map(metadata.siblings.map((file) => [file.rfilename, file]))
  if (upstream.size !== metadata.siblings.length) throw new Error('duplicate paths in HF metadata')
  const additions = []
  const groups = new Map()
  for (const path of [...upstream.keys()].sort()) {
    if (!isWeightOrProjector(path)) continue
    const key = path.replace(shardSuffix, '')
    const group = groups.get(key) ?? []
    group.push(path)
    groups.set(key, group)
  }
  for (const paths of groups.values()) {
    if (paths.every((path) => known.has(path))) continue
    for (const [index, path] of paths.entries()) {
      const match = path.match(shardSuffix)
      if (match ? Number(match[1]) !== index + 1 || Number(match[2]) !== paths.length : paths.length !== 1) {
        throw new Error(`incomplete or conflicting shards for ${path}`)
      }
      if (known.has(path)) continue
      if (
        /[\\%?#\x00-\x1f]/.test(path) ||
        path.split('/').some((part) => !part || part === '.' || part === '..')
      )
        throw new Error(`invalid download path ${path}`)
      const { lfs } = upstream.get(path)
      if (!Number.isSafeInteger(lfs?.size) || lfs.size <= 0 || !/^[a-f0-9]{64}$/.test(lfs.sha256 ?? '')) {
        throw new Error(`missing size or SHA-256 for ${path}`)
      }
      // The desktop derives the ID from the shard group's path when model_id
      // is absent. Existing entries keep any explicit legacy IDs.
      additions.push({ path, size: lfs.size, sha256: lfs.sha256 })
    }
  }
  if (!additions.length) return additions
  for (const file of model.files) {
    const lfs = upstream.get(file.path)?.lfs
    if (!lfs || !file.sha256 || lfs.size !== file.size || lfs.sha256 !== file.sha256) {
      throw new Error(`previously pinned file changed or disappeared: ${file.path}`)
    }
  }
  return additions
}

export async function syncQuants(catalog, getMetadata, warn = console.warn) {
  const updated = structuredClone(catalog)
  let added = 0
  for (const id of recommendedIds(updated.collections)) {
    const model = updated.models[id]
    if (model.kind !== 'chat' || model.format !== 'gguf') continue
    const repo = model.definition.model_name
    try {
      const metadata = await getMetadata(repo)
      const additions = additionsFor(model, metadata)
      if (!additions.length) continue
      model.files.push(...additions)
      model.definition.revision = metadata.sha
      added += additions.length
      console.log(`${repo}: added ${additions.length} GGUF file(s) at ${metadata.sha}`)
    } catch (error) {
      warn(`${repo}: ${error.message}`)
    }
  }
  if (added) updated.updated_at = new Date().toISOString()
  return { catalog: updated, added }
}

async function main() {
  const before = validateCatalog(read(catalogPath))
  const snapshot = read(snapshotPath)
  if (digest(before) !== snapshot.catalog_without_strata_sha256)
    throw new Error('Starting catalog differs from its compatibility snapshot')
  let skipped = 0
  const { catalog, added } = await syncQuants(
    before,
    async (repo) => {
      const response = await fetch(
        `https://huggingface.co/api/models/${repo}?blobs=true&files_metadata=true`,
        {
          signal: AbortSignal.timeout(30_000)
        }
      )
      if (!response.ok) throw new Error(`HF returned HTTP ${response.status}`)
      return response.json()
    },
    (message) => {
      console.warn(message)
      skipped++
    }
  )
  if (added) {
    validateCatalog(catalog)
    snapshot.catalog_without_strata_sha256 = digest(catalog)
    write(catalogPath, catalog)
    write(snapshotPath, snapshot)
  }
  console.log(`Added ${added} GGUF file(s). Skipped ${skipped} repositories with errors.`)
  if (skipped) process.exitCode = 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
