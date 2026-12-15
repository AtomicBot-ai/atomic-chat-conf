import { readFile, rename, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const endpoint = 'https://registry.npmjs.org/-/v1/search'
async function fetchPage(offset) {
  const url = new URL(endpoint)
  url.search = new URLSearchParams({ text: 'keywords:pi-package', from: String(offset), size: '250' })
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(45000) })
    if (response.ok) return response.json()
    if (attempt === 5 || (response.status !== 429 && response.status < 500)) throw new Error('npm returned ' + response.status)
    await delay(Math.max(1000 * 2 ** attempt, Number(response.headers.get('retry-after') || 0) * 1000))
  }
}

export async function collect(readPage = fetchPage) {
  const rows = new Map()
  let offset = 0
  let total
  do {
    const page = await readPage(offset)
    total ??= page.total
    if (!Number.isSafeInteger(total) || total < 1 || !page.objects?.length) throw new Error('Incomplete npm search')
    for (const { package: pkg, downloads } of page.objects) {
      if (!pkg.keywords?.includes('pi-package')) continue
      if (!pkg.name || !pkg.version) throw new Error('Invalid npm package')
      rows.set(pkg.name, { name: pkg.name, version: pkg.version, description: pkg.description ?? '', downloads: downloads?.monthly ?? 0 })
    }
    offset += page.objects.length
  } while (offset < total)
  if (!rows.size) throw new Error('Empty Pi catalog')
  return [...rows.values()].sort((a, b) => b.downloads - a.downloads || a.name.localeCompare(b.name, 'en'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = 'app/pi-packages.json'
  const previous = await readFile(file, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  const packages = await collect()
  if (previous && packages.length < previous.packages.length * 0.8) throw new Error('Unexpected catalog shrinkage')
  await writeFile(file + '.tmp', JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), packages }) + '\n')
  await rename(file + '.tmp', file)
  console.log('Indexed', packages.length, 'Pi packages')
}
