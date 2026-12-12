import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const requested = args.filter(arg => arg !== '--dry-run')
const dryRun = args.includes('--dry-run')
if (requested.length > 1 || args.length > requested.length + 1) {
  throw new Error('Usage: npm run release -- [version] [--dry-run]')
}

function versionParts(version) {
  if (!/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version)) {
    throw new Error(`Expected a Chrome version in major.minor.patch format, got ${version}.`)
  }
  const parts = version.split('.').map(Number)
  if (parts.every(part => part === 0) || parts.some(part => part > 65535)) {
    throw new Error('Chrome version components must be between 0 and 65535, with at least one nonzero component.')
  }
  return parts
}

const metadata = await Promise.all(['package.json', 'package-lock.json', 'public/manifest.json'].map(async name => {
  const path = resolve(root, name)
  const original = await readFile(path, 'utf8')
  return { path, original, json: JSON.parse(original) }
}))
const [project, lock, manifest] = metadata
const current = manifest.json.version
if (project.json.version !== current || lock.json.version !== current || lock.json.packages[''].version !== current) {
  throw new Error('Versions in package.json, package-lock.json and public/manifest.json must match.')
}

const release = requested[0] ?? current
const before = versionParts(current)
const after = versionParts(release)
const difference = after.findIndex((part, index) => part !== before[index])
if (difference >= 0 && after[difference] < before[difference]) {
  throw new Error(`Version ${release} is older than the current version ${current}.`)
}
const archive = resolve(root, 'artifacts', 'webstore', `gitlab-markdown-review-${release}.zip`)
if (dryRun) {
  console.log(`Dry run: version ${current} → ${release}. Planned archive: ${archive}`)
} else {
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('Run this command with npm run release.')

  function run(args) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`Release step failed: ${args.slice(1).join(' ')}`)
  }

  run([npm, 'run', 'check'])
  run([npm, 'test'])
  try {
    if (release !== current) {
      lock.json.packages[''].version = release
      for (const { json, path } of metadata) {
        json.version = release
        await writeFile(path, `${JSON.stringify(json, null, 2)}\n`)
      }
    }
    run([npm, 'run', 'build'])
    run([resolve(root, 'scripts/package.mjs'), '--web-store'])
  } catch (error) {
    if (release !== current) {
      for (const { path, original } of metadata) await writeFile(path, original)
    }
    throw error
  }
}
