import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalJSON, readJsonAtRef } from './runtime-descriptor-immutability.mjs'

export const manifestPath = 'backends/splash-manifest.json'
const hash = /^[a-f0-9]{64}$/

export function checkSplashManifest(manifest, base = null) {
  const releases = new Map()
  for (const release of manifest.releases) {
    const id = release.release_id
    if (releases.has(id)) throw new Error(`Duplicate Splash release ID ${id}`)
    if (!id.startsWith(`splash-${release.engine_version}-r`)) {
      throw new Error(`Splash release ID ${id} does not match the engine version`)
    }
    if (!hash.test(release.bundle.sha256 ?? '')) {
      throw new Error(`Missing or invalid archive SHA-256 for ${id}`)
    }
    releases.set(id, release)
  }
  for (const old of base?.releases ?? []) {
    if (canonicalJSON(releases.get(old.release_id)) !== canonicalJSON(old)) {
      throw new Error(`Immutable Splash release ${old.release_id} was changed or removed`)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  checkSplashManifest(manifest, readJsonAtRef(process.env.SPLASH_BASE_REF || 'origin/main', manifestPath))
  console.log(`Splash manifest: ${manifest.releases.length} immutable releases verified`)
}
