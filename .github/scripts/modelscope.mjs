// Explicit online audit. Ordinary catalog validation and export stay offline.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withoutStrata } from './strata-legacy-catalog.mjs'
import { canonicalJSON } from './runtime-descriptor-immutability.mjs'
import { COMMIT, validateCatalog } from './model-catalog.mjs'

const excluded = /uncensored|abliterated/i
const sourceId = s => s?.model_name ?? s?.repo
const sha = /^[a-f0-9]{64}$/

// Some collections keep files under a component, others point into a source table.
export function sources(entry) {
  const files = []
  function visit(value, parent) {
    if (Array.isArray(value)) return value.forEach(v => visit(v, parent))
    if (!value || typeof value !== 'object' || value.gated || value.private) return
    const source = value.source
      ? entry.definition.sources?.find(s => s.id === value.source)
      : sourceId(value) ? value : parent
    const repo = sourceId(source)
    const path = value.source_path ?? value.path ?? value.filename ?? value.file
    const size = value.size ?? value.bytes
    if (repo && (!source.host || source.host === 'huggingface') && COMMIT.test(source.revision) &&
        typeof path === 'string' && Number.isSafeInteger(size) && !excluded.test(repo + '/' + path))
      files.push({ repo, revision: source.revision, path, size, file: value })
    Object.values(value).forEach(v => visit(v, source))
  }
  if (!entry.definition.gated && !entry.definition.private && !excluded.test(sourceId(entry.definition))) {
    visit(entry.definition)
    visit(entry.files, entry.definition)
    visit(entry.variants, entry.definition)
  }
  return files
}

export function matchRevision(file, remote) {
  if (remote?.Type !== 'blob' || remote.Path !== file.path || remote.Size !== file.size ||
      !sha.test(file.sha256) || remote.Sha256 !== file.sha256 || !COMMIT.test(remote.Revision)) return
  return remote.Revision
}

// MLX draft descriptors historically carried filenames only. Backfill the
// existing required set from its pinned public HF commit, never from a mirror.
async function draftFiles(entry) {
  const { repo, revision, required, optional = [] } = entry.definition
  const response = await fetch(`https://huggingface.co/api/models/${repo}/revision/${revision}?blobs=true&files_metadata=true`,
    { signal: AbortSignal.timeout(15000) })
  if (!response.ok) return
  const data = await response.json()
  if (data.sha !== revision || data.private !== false || data.gated) return
  const files = []
  for (const path of [...required, ...optional]) {
    const file = data.siblings?.find(f => f.rfilename === path)
    const size = file?.lfs?.size ?? file?.size
    if (!Number.isSafeInteger(size) || size <= 0) {
      if (required.includes(path)) return
      continue
    }
    files.push({ path, size, ...(file.lfs?.sha256 && { sha256: file.lfs.sha256 }) })
  }
  return files
}

async function audit(catalog, hashConfigs) {
  const pending = new Map()
  const missing = []
  for (const [id, entry] of Object.entries(catalog.models)) {
    if (excluded.test(id) || entry.definition.gated || entry.definition.private) continue
    if (hashConfigs && entry.kind === 'auxiliary' && entry.format === 'safetensors' &&
        !entry.files && entry.definition.required?.length && !excluded.test(entry.definition.repo)) {
      const files = await draftFiles(entry).catch(() => undefined)
      if (files) entry.files = files
    }
    const refs = sources(entry)
    if (!refs.length) missing.push({ id, reason: 'no pinned file list' })
    for (const ref of refs) {
      if (!pending.has(ref.repo)) pending.set(ref.repo, [])
      pending.get(ref.repo).push({ ...ref, id, entry })
    }
  }
  for (const [id, source] of Object.entries(catalog.collections['splash-models']?.sources ?? {})) {
    if (source.access !== 'public' || excluded.test(id + '/' + source.repo)) continue
    if (!pending.has(source.repo)) pending.set(source.repo, [])
    for (const [path, file] of Object.entries(source.files)) {
      if (!excluded.test(path)) pending.get(source.repo).push({
        id: 'splash:' + id, path, size: file.size, file, entry: {}
      })
    }
  }
  let matched = 0, total = 0
  const queue = pending.entries()
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (const [repo, files] of queue) {
      let listing
      try {
        const res = await fetch('https://www.modelscope.cn/api/v1/models/' + repo +
          '/repo/files?Revision=master&Recursive=true', { signal: AbortSignal.timeout(20000) })
        const data = await res.json()
        if (res.ok && data.Code === 200)
          listing = new Map(data.Data.Files.map(f => [f.Path, f]))
      } catch { /* A missing listing is reported separately from a mismatched file. */ }
      for (const { id, entry, revision, path, size, file } of files) {
        total++
        const remote = listing?.get(path)
        if (hashConfigs && ['mlx', 'safetensors'].includes(entry.format) && !file.sha256 && entry.files?.includes(file) && remote?.Size === size &&
            size <= 10 * 1024 * 1024 && /\.(json|jinja|txt|model)$/.test(path)) {
          try {
            const response = await fetch('https://huggingface.co/' + repo + '/resolve/' + revision +
              '/' + path.split('/').map(encodeURIComponent).join('/'), { signal: AbortSignal.timeout(15000) })
            if (response.ok) {
              const bytes = new Uint8Array(await response.arrayBuffer())
              if (bytes.length === size) file.sha256 = createHash('sha256').update(bytes).digest('hex')
            }
          } catch { /* Never take the expected hash from the mirror. */ }
        }
        const pin = matchRevision({ path, size, sha256: file.sha256 }, remote)
        if (entry.files?.includes(file) && listing) {
          if (pin) file.modelscope_revision = pin
          else delete file.modelscope_revision
        }
        if (pin) matched++
        else missing.push({ id, repo, path, reason: !listing ? 'no listing' : !remote ? 'missing path' :
          !file.sha256 ? 'no source hash' : 'different content or missing revision' })
      }
    }
  }))
  return { matched, total, missing: missing.sort((a, b) => a.id.localeCompare(b.id)) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = new URL('../../models/catalog.json', import.meta.url)
  const catalog = validateCatalog(JSON.parse(readFileSync(file, 'utf8')))
  const before = JSON.stringify(catalog)
  const snapshotFile = new URL('../fixtures/strata/legacy-snapshot.json', import.meta.url)
  const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'))
  const digest = () => createHash('sha256').update(canonicalJSON(withoutStrata(catalog))).digest('hex')
  if (process.argv.includes('--write') && snapshot.catalog_without_strata_sha256 !== digest())
    throw new Error('Starting catalog differs from its compatibility snapshot')
  const report = await audit(catalog, process.argv.includes('--hash-configs'))
  console.log(JSON.stringify(report, null, 2))
  if (process.argv.includes('--write') && JSON.stringify(catalog) !== before) {
    catalog.updated_at = new Date().toISOString()
    validateCatalog(catalog)
    snapshot.catalog_without_strata_sha256 = digest()
    writeFileSync(snapshotFile, JSON.stringify(snapshot, null, 2) + '\n')
    writeFileSync(file, JSON.stringify(catalog, null, 2) + '\n')
  }
}
