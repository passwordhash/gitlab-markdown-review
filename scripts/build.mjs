import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const outDir = resolve(root, 'dist')

await build({
  root,
  configFile: false,
  base: './',
  build: {
    outDir,
    emptyOutDir: true,
    target: 'chrome120',
    rollupOptions: {
      input: {
        background: resolve(root, 'src/background.ts'),
        settings: resolve(root, 'settings.html'),
      },
      output: {
        entryFileNames: '[name].js',
      },
    },
  },
})

await build({
  root,
  configFile: false,
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: false,
    target: 'chrome120',
    lib: {
      entry: resolve(root, 'src/content.ts'),
      name: 'GitLabMarkdownReviewContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
})

await copyFile(resolve(root, 'src/content.css'), resolve(outDir, 'content.css'))

const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'))
const runtimeDependencies = Object.keys(lock.packages)
  .filter(path => path && !lock.packages[path].dev)
  .sort()
const notices = await Promise.all(runtimeDependencies.map(async path => {
  const directory = resolve(root, path)
  const metadata = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'))
  const licenses = (await readdir(directory))
    .filter(name => /^(?:licen[sc]e|copying|notice)(?:[.-]|$)/i.test(name))
    .sort()
  if (!licenses.length) throw new Error(`Missing license notice for ${metadata.name}`)
  const texts = await Promise.all(licenses.map(async name => {
    const text = await readFile(resolve(directory, name), 'utf8')
    return text.replaceAll('\r\n', '\n').trimEnd()
  }))
  return [`${metadata.name} ${metadata.version} (${metadata.license})`, ...texts].join('\n\n')
}))
await writeFile(resolve(outDir, 'THIRD_PARTY_NOTICES.txt'), [
  'Third-party license notices',
  ...notices,
  '',
].join('\n\n'))
