import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkSplashManifest, manifestPath } from './splash-manifest-check.mjs'

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const candidate = manifest.releases.find(release => release.release_id === 'splash-1.8.0-r1')

test('requires a SHA-256 for the archived release', () => {
  const release = structuredClone(candidate)
  delete release.bundle.sha256
  assert.throws(() => checkSplashManifest({ releases: [release] }), /SHA-256/)
})

test('rejects reused release IDs both within the manifest and against the base', () => {
  const changed = structuredClone(candidate)
  changed.bundle.size++
  assert.throws(() => checkSplashManifest({ releases: [candidate, changed] }), /Duplicate/)
  assert.throws(() => checkSplashManifest({ releases: [changed] }, manifest), /changed or removed/)
  assert.throws(() => checkSplashManifest({ releases: [] }, manifest), /changed or removed/)
  assert.doesNotThrow(() => checkSplashManifest(structuredClone(manifest), manifest))
})

test('pins Splash 1.8.0 to macOS 26.4+, Apple M3+ arm64, and the first Splash core', () => {
  assert.deepEqual(candidate.host, {
    os: 'macos',
    arch: 'arm64',
    minimum_os_version: '26.4.0',
    minimum_apple_chip_generation: 3,
  })
  assert.equal(candidate.minimum_core_version, '0.25.0')
  assert.equal(candidate.adapter_contract_version, 1)
})
