import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMMIT, engineCollections, updateChatLastModified, validateCatalog } from './model-catalog.mjs'
import { canonicalJSON } from './runtime-descriptor-immutability.mjs'
import { withoutStrata } from './strata-legacy-catalog.mjs'

const catalogPath = new URL('../../models/catalog.json', import.meta.url)
const glimmer = 'AtomicChat/Muse-Glimmer-1.5-30B-GGUF'
const uncensored = 'AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF'
const evidencePath = new URL('../fixtures/high-tier-files.json', import.meta.url)
const snapshotPath = new URL('../fixtures/strata/legacy-snapshot.json', import.meta.url)
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
const digest = (catalog) =>
  createHash('sha256')
    .update(canonicalJSON(withoutStrata(catalog)))
    .digest('hex')

function recommendationRefs(collections) {
  const { recommendations, low_spec_recommendations = [], tiers = {} } = collections.recommended
  return [...recommendations, ...low_spec_recommendations, ...Object.values(tiers).flat()]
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

function filesByPath(metadata) {
  if (!COMMIT.test(metadata.sha ?? '') || !Array.isArray(metadata.siblings))
    throw new Error('incomplete HF metadata')
  const upstream = new Map(metadata.siblings.map((file) => [file.rfilename, file]))
  if (upstream.size !== metadata.siblings.length) throw new Error('duplicate paths in HF metadata')
  return upstream
}

const groupKey = (path) => path.replace(shardSuffix, '')

function filePin(path, upstream) {
  if (/[\\%?#\x00-\x1f]/.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..'))
    throw new Error(`invalid download path ${path}`)
  const lfs = upstream.get(path)?.lfs
  if (!Number.isSafeInteger(lfs?.size) || lfs.size <= 0 || !/^[a-f0-9]{64}$/.test(lfs.sha256 ?? ''))
    throw new Error(`missing size or SHA-256 for ${path}`)
  return { path, size: lfs.size, sha256: lfs.sha256 }
}

function samePin(file, pin) {
  return file && pin && file.size === pin.size && file.sha256 === pin.sha256
}

function discoverFiles(model, upstream) {
  const previous = new Map(model.files.map((file) => [file.path, file]))
  const ids = new Map()
  // Keep the published variant order (the desktop uses the first match for a quant).
  const groups = new Map()
  for (const file of model.files) {
    const key = groupKey(file.path)
    groups.set(key, [])
    if (file.model_id) ids.set(key, file.model_id)
  }
  const publishedGroups = new Set(groups.keys())
  // b13171 cannot load the Glimmer 1.5 projector (llama.cpp #35153).
  // Resume projector discovery once a compatible build ships and vision is listed.
  const textOnlyGlimmer = [glimmer, uncensored].includes(model.definition.model_name)
    && !model.definition.categories?.includes('vision')
  for (const path of [...upstream.keys()].sort()) {
    if (!isWeightOrProjector(path)) continue
    if (textOnlyGlimmer && /mmproj/i.test(path)) continue
    const key = groupKey(path)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(path)
  }
  const files = []
  for (const [key, paths] of groups) {
    if (!paths.length) continue
    const layouts = new Map()
    for (const path of paths) {
      const match = path.match(shardSuffix)
      if (!match) continue
      const total = Number(match[2])
      if (!layouts.has(total)) layouts.set(total, [])
      layouts.get(total).push(path)
    }
    const complete = [...layouts.entries()]
      .filter(
        ([total, parts]) =>
          parts.length === total && parts.every((path, i) => Number(path.match(shardSuffix)[1]) === i + 1)
      )
      .map(([, parts]) => parts)
    // Select one complete layout for a Hub ID even while HF hosts two generations.
    const pinned = complete.find((parts) => parts.some((path) => previous.has(path)))
    const selected = pinned ?? (upstream.has(key) ? [key] : complete[0])
    if (!selected) {
      if (publishedGroups.has(key)) throw new Error(`incomplete or conflicting shards for ${key}`)
      console.log(`${model.definition.model_name}: waiting for complete shards of ${key}`)
      continue
    }
    for (const path of selected) {
      const pin = filePin(path, upstream)
      const old = previous.get(path)
      if (samePin(old, pin)) files.push(old)
      else files.push(ids.has(key) ? { ...pin, model_id: ids.get(key) } : pin)
    }
  }
  if (!files.some((file) => !/mmproj/i.test(file.path))) throw new Error('no downloadable GGUF weights')
  return files
}

// Match the trailing quant token used by desktop recommendation pins.
function selectedGroup(files, quant, projector) {
  const first = files.find((file) => {
    const id = file.model_id ?? groupKey(file.path).replace(/\.gguf$/i, '')
    if (/mmproj/i.test(file.path) !== projector) return false
    const name = id.split('/').pop().replaceAll('.', '_')
    const token = name.match(/(?:^|[-_])((?:(?:[IT]|PT?)?Q\d[0-9A-Za-z_]*)|BF16|F16|F32)$/i)
    return token?.[1].toUpperCase() === quant.toUpperCase().replaceAll('.', '_')
  })
  return first && files.filter((file) => groupKey(file.path) === groupKey(first.path))
}

function refreshedEvidence(proof, files, revision) {
  const pins = (pin, projector) => {
    const group = selectedGroup(files, pin, projector)
    if (!group || (projector && group.length !== 1)) throw new Error(`missing tier download for ${pin}`)
    return group.map(({ path, size, sha256 }) => ({ path, size, sha256 }))
  }
  return {
    ...proof,
    revision,
    quants: proof.quants.map(({ pin }) => ({ pin, files: pins(pin, false) })),
    projectors: proof.projectors.map(({ pin }) => ({ pin, ...pins(pin, true)[0] }))
  }
}

// The Uncensored repo initially contained only copies of the Standard weights.
// Check both names and hashes, including on subsequent refreshes.
function uncensoredFiles(upstream, standard) {
  const copies = new Set(standard.files.map(file => file.sha256))
  for (const [path, file] of upstream) {
    if (/^standard\//i.test(path)) copies.add(file.lfs?.sha256)
  }
  return new Map([...upstream].filter(([path, file]) =>
    !copies.has(file.lfs?.sha256) && !/(^|[\/._-])standard[\/._-]/i.test(path) &&
    /(^|[\/._-])uncensored[\/._-]/i.test(path) && !/lora|adapter/i.test(path)
  ))
}

// A file can be listed with a valid LFS hash while its GGUF header is still zero-filled.
export async function checkGlimmerHeader(repo, revision, { path, size }, request = fetch) {
  const name = path.split('/').map(encodeURIComponent).join('/')
  const response = await request(`https://huggingface.co/${repo}/resolve/${revision}/${name}`, {
    headers: { Range: 'bytes=0-23' }, signal: AbortSignal.timeout(30_000)
  })
  if (response.status !== 206 || response.headers.get('content-range') !== `bytes 0-23/${size}`) {
    await response.body?.cancel()
    throw new Error(`could not verify GGUF range for ${path} (HTTP ${response.status})`)
  }
  const header = Buffer.from(await response.arrayBuffer())
  return header.length === 24 && header.toString('ascii', 0, 4) === 'GGUF' &&
    header.readUInt32LE(4) === 3 && header.readBigUInt64LE(8) > 0n && header.readBigUInt64LE(16) > 0n
}

export async function syncQuants(catalog, getMetadata, warn = console.warn, tierEvidence = { models: [] }, checkHeader = checkGlimmerHeader) {
  const updated = structuredClone(catalog)
  const evidence = structuredClone(tierEvidence)
  let refreshed = 0
  let added = 0
  const refs = recommendationRefs(updated.collections)
  const ids = new Set([...refs, ...updated.collections['staff-picks'].entries].map((ref) => ref.model))
  for (const id of ids) {
    const model = updated.models[id]
    if (model.kind !== 'chat' || model.format !== 'gguf') continue
    // Maya staff picks share their qualified file plan. Generic discovery drops DSpark
    // and would add unqualified Engram variants to the same card.
    if (model.variants['atomic-engine']?.runtime === 'maya-ds4') continue
    const repo = model.definition.model_name
    try {
      const metadata = await getMetadata(repo)
      let upstream = filesByPath(metadata)
      if (repo === uncensored) upstream = uncensoredFiles(upstream, updated.models['chat:' + glimmer])
      if (repo === glimmer || repo === uncensored) {
        const previous = new Map(model.files.map(f => [f.path, f]))
        for (const [path, file] of upstream) {
          if (!isWeightOrProjector(path) || /mmproj/i.test(path) || samePin(previous.get(path), file.lfs)) continue
          const pin = filePin(path, upstream)
          if (await checkHeader(repo, metadata.sha, pin)) continue
          if (previous.has(path)) throw new Error(`invalid GGUF replacement for ${path}`)
          console.log(`${repo}: waiting for a valid GGUF header for ${path}`)
          upstream.delete(path)
        }
      }
      const files = discoverFiles(model, upstream)
      if (isDeepStrictEqual(files, model.files)) {
        if (updateChatLastModified(model, metadata)) refreshed++
        continue
      }
      // An explicitly qualified selection must remain byte-identical. The normal
      // Qwen4 Hub cards have independent revisions from the Atomic Engine cards.
      const qualifiedPaths = [...engineCollections, 'atomic-engine-discovery'].flatMap((name) =>
        (updated.collections[name]?.entries ?? [])
          .filter((ref) => ref.model === id)
          .flatMap((ref) => model.variants[ref.variant].files ?? model.files.map((file) => file.path))
      )
      const oldFiles = new Map(model.files.map((file) => [file.path, file]))
      const nextFiles = new Map(files.map((file) => [file.path, file]))
      if (qualifiedPaths.some((path) => !samePin(nextFiles.get(path), oldFiles.get(path)))) {
        const revision = model.definition.revision
        const pinned = await getMetadata(repo, revision)
        const pinnedFiles = filesByPath(pinned)
        if (
          pinned.sha !== revision ||
          !model.files.every((file) => samePin(file, filePin(file.path, pinnedFiles)))
        )
          throw new Error(`could not verify the catalog files at the Atomic Engine revision ${revision}`)
        console.log(`${repo}: keeping verified Atomic Engine revision ${revision}`)
        continue
      }
      for (const ref of refs.filter((ref) => ref.model === id)) {
        for (const [variant, projector] of [
          [ref.variant, false],
          [ref.projector_variant, true]
        ]) {
          const pin = model.variants[variant]?.quant
          if (pin && selectedGroup(model.files, pin, projector) && !selectedGroup(files, pin, projector))
            throw new Error(`selected ${projector ? 'projector' : 'quant'} ${pin} disappeared`)
        }
      }
      const index = evidence.models.findIndex((entry) => entry.repo === repo)
      if (index >= 0) evidence.models[index] = refreshedEvidence(evidence.models[index], files, metadata.sha)
      added += files.filter((file) => !oldFiles.has(file.path)).length
      model.files = files
      model.definition.revision = metadata.sha
      updateChatLastModified(model, metadata)
      refreshed++
      console.log(`${repo}: refreshed ${files.length} GGUF file(s) at ${metadata.sha}`)
    } catch (error) {
      warn(`${repo}: ${error.message}`)
    }
  }
  if (refreshed) updated.updated_at = new Date().toISOString()
  return { catalog: updated, evidence, refreshed, added }
}

async function main() {
  const before = validateCatalog(read(catalogPath))
  const snapshot = read(snapshotPath)
  if (digest(before) !== snapshot.catalog_without_strata_sha256)
    throw new Error('Starting catalog differs from its compatibility snapshot')
  let skipped = 0
  const beforeEvidence = read(evidencePath)
  const { catalog, evidence, refreshed, added } = await syncQuants(
    before,
    async (repo, revision) => {
      const response = await fetch(
        `https://huggingface.co/api/models/${repo}${revision ? '/revision/' + revision : ''}?blobs=true&files_metadata=true`,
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
    },
    beforeEvidence
  )
  if (refreshed) {
    validateCatalog(catalog)
    snapshot.catalog_without_strata_sha256 = digest(catalog)
    write(catalogPath, catalog)
    write(snapshotPath, snapshot)
    if (!isDeepStrictEqual(evidence, beforeEvidence)) write(evidencePath, evidence)
  }
  console.log(
    `Refreshed ${refreshed} repositories. Added ${added} GGUF file(s). Skipped ${skipped} repositories with errors.`
  )
  if (skipped) process.exitCode = 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
