import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = resolve(root, 'dist')
const args = process.argv.slice(2)
const webStore = args.length === 1 && args[0] === '--web-store'
if (args.length && !webStore) throw new Error('Usage: node scripts/package.mjs [--web-store]')

const paths = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile())
  .map(entry => resolve(entry.parentPath, entry.name))
  .sort()

const files = Object.fromEntries(await Promise.all(paths.map(async path => {
  const name = path.slice(dist.length + 1).replaceAll('\\', '/')
  return [name, await readFile(path)]
})))
const manifest = JSON.parse(await readFile(resolve(dist, 'manifest.json'), 'utf8'))
const archiveDir = resolve(root, 'artifacts', webStore ? 'webstore' : '.')
const archive = resolve(archiveDir, `gitlab-markdown-review-${manifest.version}.zip`)

if (webStore) {
  const icon = files[manifest.icons?.[128]]
  if (!Buffer.isBuffer(icon) || icon.length < 24
    || icon.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || icon.readUInt32BE(16) !== 128 || icon.readUInt32BE(20) !== 128) {
    throw new Error('The Chrome Web Store package needs a 128×128 PNG manifest icon.')
  }
}

await mkdir(dirname(archive), { recursive: true })
const archiveBytes = Buffer.from(zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) }))
try {
  await writeFile(archive, archiveBytes, { flag: webStore ? 'wx' : 'w' })
} catch (error) {
  if (!webStore || error.code !== 'EEXIST') throw error
  if (!(await readFile(archive)).equals(archiveBytes)) {
    throw new Error(`Archive for ${manifest.version} already exists with different contents. Choose a newer version.`)
  }
}
console.log(`Packaged ${archive}`)
if (webStore) console.log(`${createHash('sha256').update(archiveBytes).digest('hex')}  ${archive}`)
