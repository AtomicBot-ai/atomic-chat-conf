#!/usr/bin/env node
// Approve the exact staging manifest checked by engine-candidate, preserving every
// published entry and the single-build manifest used by released clients.

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { MIRROR_REPO } from './upstream-releases.mjs'

export const TAG_RE = /^mlxvlm-macos-arm64-[0-9a-f]{7}$/
export const CONF_SHA_RE = /^[0-9a-f]{40}$/
export const FLOOR_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
export const CATALOG = 'backends/mlx-releases.json'
export const STAGING = 'backends/mlx-manifest.staging.json'

/**
 * Why the staged manifest may not go live as the tag: empty when it may.
 * `release` is this repository's release of the tag, as the GitHub API gives it.
 */
export function stagedRefusals(staged, tag, release) {
  const errors = []
  if (staged.tag_name !== tag) errors.push(`${STAGING} names ${staged.tag_name}, not ${tag}`)
  // The digests below are checked against this repository's release only.
  if (staged.upstream_repo !== MIRROR_REPO) {
    errors.push(`upstream_repo is ${staged.upstream_repo}, not ${MIRROR_REPO}`)
  }
  if (!Array.isArray(staged.assets) || staged.assets.length === 0) errors.push('the manifest lists no archive')
  const published = new Map((release.assets ?? []).map((a) => [a.name, a]))
  for (const asset of staged.assets ?? []) {
    const ours = published.get(asset.name)
    if (!ours) {
      errors.push(`${asset.name} is not in release ${tag}`)
      continue
    }
    if (ours.size !== asset.size) errors.push(`${asset.name}: ${asset.size} bytes listed, ${ours.size} released`)
    if (ours.digest !== `sha256:${asset.sha256}`) {
      errors.push(`${asset.name}: sha256:${asset.sha256} listed, ${ours.digest ?? 'no digest'} released`)
    }
  }
  return errors
}

function run(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (err) {
    throw new Error(`${command} ${args.slice(0, 2).join(' ')}: ${String(err.stderr ?? err.message).trim()}`)
  }
}

// A commit main never had could stage anything: only one the checkout
// descends from goes live.
function stagedAt(sha) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { stdio: 'ignore' })
  } catch {
    throw new Error(`${sha} is not a commit of this branch: approve a staging manifest main published`)
  }
  return JSON.parse(run('git', ['show', `${sha}:${STAGING}`]))
}

const argValue = (argv, name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

function main(argv) {
  const command = argv[0]
  if (command !== 'check' && command !== 'approve') {
    process.stderr.write('Usage: mlx-approve.mjs check|approve --tag <tag> --conf-sha <sha> [--min-core-version X.Y.Z for approve]\n')
    return 2
  }
  const tag = argValue(argv, '--tag')
  const sha = argValue(argv, '--conf-sha')
  if (!TAG_RE.test(tag ?? '')) throw new Error(`--tag must look like mlxvlm-macos-arm64-a1b2c3d (got "${tag}")`)
  if (!CONF_SHA_RE.test(sha ?? '')) throw new Error(`--conf-sha must be a 40-character commit hash (got "${sha}")`)
  const staged = stagedAt(sha)

  if (command === 'check') {
    const release = JSON.parse(run('gh', ['api', `repos/${MIRROR_REPO}/releases/tags/${tag}`]))
    const errors = stagedRefusals(staged, tag, release)
    for (const error of errors) process.stderr.write(`::error::${error}\n`)
    if (errors.length > 0) return 1
    process.stdout.write(`${STAGING} at ${sha.slice(0, 7)}: ${tag}, ${staged.assets.length} archive(s) match the release\n`)
    return 0
  }

  // `check` ran first in the workflow; this only refuses a mixed-up pair.
  if (staged.tag_name !== tag) throw new Error(`${STAGING} at ${sha} names ${staged.tag_name}, not ${tag}`)
  const floor = argValue(argv, '--min-core-version')
  if (!FLOOR_RE.test(floor ?? '')) throw new Error('--min-core-version must be a release version (e.g. 0.25.1)')
  const { $schema: _schema, ...fields } = staged
  const entry = { ...fields, min_core_version: floor }
  const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'))
  const existing = catalog.releases.find((r) => r.tag_name === tag)
  if (existing && !isDeepStrictEqual(existing, entry)) throw new Error(`${tag} already has a different approval`)
  if (!existing) {
    catalog.releases.push(entry)
    writeFileSync(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`)
  }
  process.stdout.write(`${CATALOG}: ${tag} from ${sha.slice(0, 7)} on core v${floor}\n`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exit(main(process.argv.slice(2)))
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
}
