import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { atomicEngineBaseline, COLLECTION_FIELDS, projectCollection, validateCatalog } from './model-catalog.mjs'

const directoryFlag = process.argv.indexOf('--directory')
const directory = directoryFlag < 0 ? new URL('../../models/', import.meta.url) : pathToFileURL(resolve(process.argv[directoryFlag + 1]) + '/')
const catalog = validateCatalog(JSON.parse(readFileSync(new URL('catalog.json', directory), 'utf8')))
// An older release may qualify different files. Carry only the audited mirror
// metadata, preserving the release's original model and variant selection.
const releaseFlag = process.argv.indexOf('--mirror-baseline-from')
const engineFlag = process.argv.indexOf('--atomic-engine-baseline-from')
let baseline = catalog
if (engineFlag >= 0) {
  if (releaseFlag >= 0 || !process.argv.includes('--baseline'))
    throw new Error('Use --atomic-engine-baseline-from <client-catalog> with --baseline <output> only')
  baseline = atomicEngineBaseline(catalog, JSON.parse(readFileSync(resolve(process.argv[engineFlag + 1]), 'utf8')))
}
if (releaseFlag >= 0) {
  baseline = validateCatalog(JSON.parse(readFileSync(resolve(process.argv[releaseFlag + 1]), 'utf8')))
  for (const [id, model] of Object.entries(baseline.models)) {
    const current = catalog.models[id]
    if (!current?.files || model.definition.gated || model.definition.private ||
        (current.definition.model_name ?? current.definition.repo) !== (model.definition.model_name ?? model.definition.repo))
      continue
    if (!model.files && model.kind === 'auxiliary' && model.definition.revision === current.definition.revision &&
        current.files.every(f => f.modelscope_revision) &&
        isDeepStrictEqual(model.definition.required, current.definition.required) &&
        isDeepStrictEqual(model.definition.optional, current.definition.optional))
      model.files = structuredClone(current.files)
    for (const file of model.files ?? []) {
      const match = current.files.find(candidate => candidate.path === file.path && candidate.size === file.size)
      if (!match?.sha256 || !match.modelscope_revision) continue
      if (!file.sha256 && current.definition.revision === model.definition.revision) file.sha256 = match.sha256
      if (file.sha256 === match.sha256) file.modelscope_revision = match.modelscope_revision
    }
  }
  validateCatalog(baseline)
}
let failed = false
for (let i = 0; i < process.argv.length; i++) if (process.argv[i] === '--baseline') {
  const target = resolve(process.argv[++i])
  if (process.argv.includes('--check')) {
    if (!isDeepStrictEqual(JSON.parse(readFileSync(target, 'utf8')), baseline)) {
      console.error(`${target} differs from the canonical model catalog`)
      failed = true
    }
  } else writeFileSync(target, JSON.stringify(baseline, null, 2) + '\n')
}

// A release-only refresh never rewrites historical exports.
if (releaseFlag >= 0 || engineFlag >= 0) process.exit(failed ? 1 : 0)

// New collections have no released legacy URL. Never create a second FLM catalog.
const exports = ['recommended', ...Object.keys(COLLECTION_FIELDS)]
for (const name of exports) {
  const target = new URL(`${name}.json`, directory)
  const expected = projectCollection(catalog, name)
  if (process.argv.includes('--check')) {
    const actual = JSON.parse(readFileSync(target, 'utf8'))
    if (!isDeepStrictEqual(actual, expected)) {
      console.error(`${fileURLToPath(target)} differs from models/catalog.json; run node .github/scripts/export-model-catalog.mjs`)
      failed = true
    }
  } else writeFileSync(target, JSON.stringify(expected, null, 2) + '\n')
}
if (failed) process.exitCode = 1
else console.log(`Model catalog: ${Object.keys(catalog.models).length} models, ${exports.length} compatible exports verified`)
