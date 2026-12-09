import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkSplashManifest, manifestPath } from './splash-manifest-check.mjs'
import { compareVersions } from './upstream-releases.mjs'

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

test('declares the Splash 1.8.0 compatibility boundary for macOS, chip, and core', () => {
  const firstSupported = {
    os: 'macos',
    arch: 'arm64',
    osVersion: '26.4.0',
    chipGeneration: 3,
    coreVersion: '0.25.0',
  }
  const { host, minimum_core_version: minimumCore } = candidate
  const matchesManifest = ({ os, arch, osVersion, chipGeneration, coreVersion }) =>
    os === host.os && arch === host.arch
    && compareVersions(osVersion, host.minimum_os_version) >= 0
    && Number.isInteger(chipGeneration) && chipGeneration >= host.minimum_apple_chip_generation
    && compareVersions(coreVersion, minimumCore) >= 0

  assert.ok(matchesManifest(firstSupported))
  assert.ok(matchesManifest({ ...firstSupported, chipGeneration: 5 }))
  for (const mismatch of [{ os: 'linux' }, { arch: 'x64' }, { osVersion: '26.3.9' },
    { chipGeneration: 2 }, { chipGeneration: undefined }, { coreVersion: '0.24.16' }]) {
    assert.equal(matchesManifest({ ...firstSupported, ...mismatch }), false)
  }
  assert.equal(candidate.adapter_contract_version, 1)
})
