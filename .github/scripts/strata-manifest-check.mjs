import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { canonicalJSON, readJsonAtRef } from './runtime-descriptor-immutability.mjs'
import { compareVersions } from './upstream-releases.mjs'

export const STRATA_MANIFEST = 'backends/strata-manifest.json'
export const STRATA_MANIFEST_V2 = 'backends/strata-manifest.v2.json'
export const safePath = value => typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(value) && value.split('/').every(p => p && p !== '.' && p !== '..')
const matrix = {
  'windows-x64': { os: 'windows', arch: 'x64', backends: ['cuda12', 'cuda13', 'hip'] },
  'linux-x64': { os: 'linux', arch: 'x64', backends: ['cuda12', 'cuda13', 'hip', 'sycl'] },
  'macos-arm64': { os: 'macos', arch: 'arm64', backends: ['metal'] },
  'linux-arm64-spark': { os: 'linux', arch: 'arm64', backends: ['cuda13'] },
}
const isControl = kind => kind === 'control' || kind === 'control-deepseek'
const vendors = { cuda12: 'nvidia', cuda13: 'nvidia', hip: 'amd', metal: 'apple', sycl: 'intel' }

/** Semantic checks supplement the strict Draft-07 schema; neither replaces the other. */
export function checkStrataManifest(data, base = null) {
  const errors = [], releases = new Set()
  for (const release of data.releases ?? []) {
    if (releases.has(release.release_id)) errors.push(`Duplicate release id ${release.release_id}`)
    releases.add(release.release_id)
    if (!release.release_id?.startsWith(`strata-${release.engine_version}-r`)) errors.push('Release id must include engine version')
    const components = new Map(), variants = new Set(), used = new Set()
    for (const component of release.components ?? []) {
      if (components.has(component.id)) errors.push(`Duplicate component ${component.id}`)
      components.set(component.id, component)
      if (!/^[a-f0-9]{64}$/.test(component.sha256 ?? '')) errors.push(`Missing SHA-256 for ${component.id}`)
      if (component.executable_paths?.some(p => !safePath(p))) errors.push(`Unsafe executable path in ${component.id}`)
      if (!isControl(component.kind) && (release.adapter_contract_version === 1 || component.kind === 'qwen4') && component.version !== release.engine_version) errors.push(`Incompatible compute version ${component.id}`)
      if (isControl(component.kind) && !release.control_versions?.includes(component.version)) errors.push(`Incompatible Control version ${component.id}`)
      if (isControl(component.kind) && component.structured_output && !['jsonschema', 'referencing', 'rpds', 'attrs', 'jsonschema_specifications'].every(m => component.python_modules?.includes(m))) errors.push('Structured output requires the complete validator')
    }
    for (const variant of release.variants ?? []) {
      if (variants.has(variant.id)) errors.push(`Duplicate variant ${variant.id}`)
      variants.add(variant.id)
      const host = variant.host ?? {}, platform = matrix[variant.platform]
      if (!platform || host.os !== platform.os || host.arch !== platform.arch || !platform.backends.includes(variant.backend) || host.gpu_vendor !== vendors[variant.backend]) errors.push(`Invalid OS/CPU/GPU matrix for ${variant.id}`)
      if (host.arch === 'x64' && !host.cpu_features?.length) errors.push('x64 CPU ISA must be explicit')
      if (variant.backend?.startsWith('cuda') && !host.minimum_driver) errors.push('CUDA driver floor is required')
      if (variant.platform === 'linux-arm64-spark' && (host.device_family !== 'dgx-spark' || canonicalJSON(host.gpu_architectures) !== canonicalJSON(['sm_121']))) errors.push('Linux arm64 requires DGX Spark GB10')
      if (variant.backend === 'metal' && Number(host.minimum_os_version?.split('.')[0]) < 15) errors.push('Metal requires macOS 15+')
      const families = variant.families ?? []
      const directCuda = release.adapter_contract_version === 3 && ['windows-x64', 'linux-x64'].includes(variant.platform) && variant.backend === 'cuda13'
      const qwen4Host = variant.backend === 'metal' || (directCuda && families.includes('qwen36'))
      if (families.includes('qwen4') !== ([2, 3].includes(release.adapter_contract_version)) ||
          (families.includes('qwen4') && (!qwen4Host || !families.includes('qwen38') || !families.includes('deepseek41')))) errors.push('Qwen4 requires a supported platform and retains existing model families')
      if (families.includes('qwen36') && ['metal', 'sycl'].includes(variant.backend)) errors.push('Qwen3.6 does not support Metal/SYCL')
      if (families.includes('deepseek41') && ['sycl', 'cuda12'].includes(variant.backend)) errors.push('DeepSeek requires a supported compute backend')
      if (families.includes('qwen36') && variant.platform === 'linux-arm64-spark') errors.push('Qwen3.6 on Spark is untested')
      if (families.includes('deepseek41') && variant.backend === 'cuda13' && host.arch === 'x64') {
        const supported = variant.family_gpu_architectures?.deepseek41 ?? host.gpu_architectures
        if (!supported?.length || supported.some(a => !['sm_86', 'sm_89', 'sm_120'].includes(a))) errors.push('DeepSeek CUDA requires RTX 30/40/50 architectures')
      }
      if (families.includes('deepseek41') && variant.backend === 'hip') {
        const expected = host.os === 'windows' ? ['strix-halo', 'gfx1151'] : ['radeon-ai-pro-r9700', 'gfx1201']
        if (host.device_family !== expected[0] || canonicalJSON(host.gpu_architectures) !== canonicalJSON([expected[1]])) errors.push('DeepSeek HIP requires the supported device family')
      }
      const selected = []
      for (const id of variant.components ?? []) {
        const c = components.get(id)
        used.add(id)
        if (!c) { errors.push(`Unknown component ${id}`); continue }
        selected.push(c)
        if (c.platform !== variant.platform || (!isControl(c.kind) && c.backend !== variant.backend)) errors.push(`Incompatible component ${id} in ${variant.id}`)
      }
      const roles = selected.map(c => c.kind)
      if (variant.bundle) {
        const upstream = variant.bundle.source === 'upstream'
        if (upstream !== (release.adapter_contract_version === 3)) errors.push('Upstream assembly requires adapter contract 3')
        if (upstream) {
          const direct = selected.every(c => {
            const archive = variant.platform === 'windows-x64' && isControl(c.kind) ? 'zip' : 'tar.gz'
            return c.archive === archive && c.url?.endsWith('.' + archive) && /^https:\/\/github\.com\/Niko1221\/Strata\/releases\/download\/v\d+\.\d+\.\d+\/strata-[a-z0-9._-]+$/.test(c.url)
          })
          if ((variant.platform !== 'macos-arm64' && !directCuda) || !direct || new Set(selected.map(c => c.url?.split('/').at(-1))).size !== selected.length) errors.push('Upstream assembly requires unique official Strata assets for the selected platform')
        }
        const expectedPython = variant.platform === 'windows-x64' ? 'control/python/python.exe' : 'control/python/bin/python3'
        if (variant.bundle.python !== expectedPython || roles.some(role => variant.bundle.component_roots?.[role] !== (isControl(role) ? role : `components/${role}`)) || Object.keys(variant.bundle.component_roots ?? {}).some(role => !roles.includes(role))) errors.push('Bundle layout differs from selected components')
      }
      if (new Set(roles).size !== roles.length || roles.filter(r => r === 'control').length !== 1) errors.push(`Variant ${variant.id} needs exactly one Control and no duplicate roles`)
      if (families.some(f => f.startsWith('qwen')) && !roles.includes('qwen')) errors.push('Missing Qwen compute')
      if (families.includes('qwen4') && (!roles.includes('qwen4') || !roles.includes('control-deepseek'))) errors.push('Missing Qwen4 compute or DeepSeek Control')
      if (!families.includes('qwen4') && roles.some(role => role === 'qwen4' || role === 'control-deepseek')) errors.push('Qwen4 components require adapter contract 2 or 3')
      if (families.includes('deepseek41') && !roles.includes('deepseek')) errors.push('Missing DeepSeek compute')
    }
    for (const id of components.keys()) if (!used.has(id)) errors.push(`Unused component ${id}`)
    const old = base?.releases?.find(r => r.release_id === release.release_id)
    if (old && canonicalJSON(old) !== canonicalJSON(release)) errors.push(`Immutable release ${release.release_id} changed; use a new release id`)
  }
  return errors
}

/** Core 0.24.0 through 0.24.5 reject the complete manifest if any release is incompatible. */
export function checkLegacyStrataManifest(data, base) {
  const errors = checkStrataManifest(data, base)
  for (const release of data.releases) {
    const version = release.minimum_core_version
    const order = /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version) ? compareVersions(version, '0.24.0') : 1
    if (release.adapter_contract_version !== 1 || release.preparation_abi !== 'strata-v1' ||
        order > 0 || (order === 0 && Number(version.split('.')[3] ?? 0) > 0)) {
      errors.push(`${release.release_id} is incompatible with the legacy Strata feed; use ${STRATA_MANIFEST_V2}`)
    }
  }
  return errors
}

/** A versioned feed still needs the old builds for hosts outside the new bundle's matrix. */
export function checkVersionedStrataManifest(data, legacy, base) {
  const errors = checkStrataManifest(data, base)
  const releases = new Map(data.releases.map(release => [release.release_id, release]))
  for (const release of legacy.releases) {
    const replica = releases.get(release.release_id)
    if (!replica || canonicalJSON(replica) !== canonicalJSON(release))
      errors.push(`The versioned Strata feed must include the unchanged legacy release ${release.release_id}`)
  }
  return errors
}

export function checkStrataCandidate(data) {
  const errors = [], assets = new Map(), platforms = { 'windows-x86_64': 'windows-x64', 'linux-x86_64': 'linux-x64', 'linux-aarch64': 'linux-arm64-spark', 'macos-arm64': 'macos-arm64' }
  if (data.status !== 'candidate' || data.minimum_core_version !== null || !data.pending?.length) errors.push('Candidate must explicitly remain unreleased')
  const components = (data.assets ?? []).map(a => {
    if (assets.has(a.name)) errors.push('Duplicate candidate asset')
    assets.set(a.name, a)
    if (a.url !== `https://github.com/Niko1221/Strata/releases/download/${data.release_tag}/${a.name}`) errors.push('Candidate asset must match the pinned release URL')
    const platform = Object.entries(platforms).find(([raw]) => a.name.includes(raw))?.[1]
    const kind = a.name.startsWith('strata-control-') ? 'control' : a.name.startsWith('strata-dsv41-') ? 'deepseek' : 'qwen'
    const version = /^strata-(?:control|engine|dsv41)-([0-9.]+)-/.exec(a.name)?.[1]
    if (kind !== 'control' && (a.component?.version !== version || platforms[a.component?.platform] !== platform || !a.component?.entrypoint || !a.executable_paths?.includes(a.component.entrypoint))) errors.push('Candidate component metadata differs from archive identity')
    return { ...a, id: a.name, kind, platform, version, ...(kind !== 'control' ? { backend: a.component?.backend === 'cuda' ? a.component.variant : a.component?.backend } : {}) }
  })
  errors.push(...checkStrataManifest({ releases: [{ ...data, components }] }))
  for (const v of data.variants ?? []) {
    const computes = v.components.map(id => assets.get(id)).filter(a => a?.component)
    for (const a of computes) {
      const arches = a.name.startsWith('strata-dsv41-') ? v.family_gpu_architectures?.deepseek41 ?? v.host.gpu_architectures : v.host.gpu_architectures
      if (!arches.every(arch => a.component.archs.includes(arch) && v.host.gpu_architectures.includes(arch))) errors.push('Candidate GPU architectures are not present in the component')
    }
  }
  for (const p of data.packaged_candidates ?? []) {
    if (p.release_id !== data.release_id || !data.variants.some(v => v.id === p.variant)) errors.push('Packaged candidate identity differs')
  }
  return errors
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = JSON.parse(readFileSync(STRATA_MANIFEST, 'utf8'))
  const ref = process.env.STRATA_BASE_REF ?? 'origin/main'
  const errors = checkLegacyStrataManifest(data, readJsonAtRef(ref, STRATA_MANIFEST))
  const versioned = JSON.parse(readFileSync(STRATA_MANIFEST_V2, 'utf8'))
  errors.push(...checkVersionedStrataManifest(versioned, data, readJsonAtRef(ref, STRATA_MANIFEST_V2)))
  const candidatePaths = ['backends/strata-manifest.candidate.json']
  const lockHash = createHash('sha256').update(readFileSync('.github/scripts/strata/dependencies.json')).digest('hex')
  for (const path of candidatePaths) {
    const candidate = JSON.parse(readFileSync(path, 'utf8'))
    errors.push(...checkStrataCandidate(candidate).map(error => `${path}: ${error}`))
    if (candidate.dependency_lock.sha256 !== lockHash) errors.push(`${path}: dependency lock digest differs`)
  }
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1 }
  else console.log('Strata manifest: integrity and immutability passed')
}
