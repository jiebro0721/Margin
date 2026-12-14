import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { packager } from '@electron/packager'
import { Resvg } from '@resvg/resvg-js'
import { models } from './ocr-models.mjs'

// PNG-compressed ICO entries, all rendered from the same mark as the editor.
function windowsIcon(svg) {
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const header = Buffer.alloc(6 + sizes.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  const images = sizes.map((size, index) => {
    const png = new Resvg(svg, {fitTo: {mode: 'width', value: size}}).render().asPng()
    const entry = 6 + index * 16
    header[entry] = header[entry + 1] = size === 256 ? 0 : size
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(png.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += png.length
    return png
  })
  return Buffer.concat([header, ...images])
}

async function notices() {
  const {packages} = JSON.parse(await readFile('package-lock.json', 'utf8'))
  const parts = ['Margin — third-party notices', 'Electron and Chromium notices are distributed separately.']
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path || pkg.dev || !existsSync(path)) continue
    const name = path.split('node_modules/').pop()
    // Node-only platform binary and stub; neither ships in the browser bundle.
    if (name.startsWith('@napi-rs/canvas-') || name === 'https') continue
    parts.push(`---- ${name} ${pkg.version} (${pkg.license}) ----`)
    const files = (await readdir(path, {withFileTypes:true})).filter(f => f.isFile() && /^(licen[cs]e|copying|notice|ofl|copyright)/i.test(f.name))
    for (const file of files) parts.push(await readFile(join(path, file.name), 'utf8'))
    if (!files.length) {
      const license = (await readFile(join(path, 'README.md'), 'utf8')).split(/^## License\s*$/im)[1]
      if (!license) throw Error(`Missing license text: ${name}`)
      parts.push(license)
    }
  }
  for (const file of await readdir('dist/assets')) {
    if (file.startsWith('LICENSE_')) parts.push(`---- PDF.js / ${file} ----`, await readFile(join('dist/assets', file), 'utf8'))
  }
  return parts.join('\n\n')
}

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const {name, version, description, author, license, main} = pkg
await mkdir('.cache', {recursive:true})
await mkdir('release', {recursive:true})
const work = await mkdtemp(resolve('.cache/pack-'))
const out = await mkdtemp(resolve('release/build-'))
const dir = join(work, 'app')
// Never point Packager at a working tree containing drafts, test profiles or .git.
await mkdir(join(dir, 'desktop'), {recursive:true})
for (const file of ['main.cjs', 'preload.cjs', 'files.cjs', 'resources.cjs','tex-files.cjs','tex-engine.cjs','ocr.cjs','bridge.cjs','transfer.cjs','word-print.cjs','word-print.ps1']) {
  await copyFile(join('desktop', file), join(dir, 'desktop', file))
}
await mkdir(join(dir,'bridge'))
await copyFile('bridge/ipc.cjs',join(dir,'bridge/ipc.cjs'))
await cp('dist', join(dir, 'dist'), {recursive:true})
await writeFile(join(dir, 'package.json'), JSON.stringify({name, productName:'Margin', version, description, author, license, main}))
const icon = join(work, 'margin.ico')
await writeFile(icon, windowsIcon(await readFile('public/margin.svg')))
const [folder] = await packager({
  dir, out, icon, platform:'win32', arch:'x64', name:'Margin', asar:true, prune:false,
  electronVersion:pkg.devDependencies.electron, appVersion:version, win32metadata:{CompanyName:author},
})
await copyFile('LICENSE', join(folder, 'LICENSE-Margin.txt'))
await models(join(folder,'resources','tessdata'))
const plugin=join(folder,'Margin-DSH')
await mkdir(join(plugin,'locale'),{recursive:true})
for (const file of ['package.json','index.js','tools.js','skills.js','supervisor-lock.json','ipc.cjs','cordis.patch.yml','icon.svg','locale/en.json','locale/zh.json','README.md']) {
  await copyFile(join('bridge',file),join(plugin,file))
}
await copyFile('LICENSE',join(plugin,'LICENSE'))
const guide = (await readFile('README.md','utf8')).replace('(bridge/README.md)','(Margin-DSH/README.md)').replace('(LICENSE)','(LICENSE-Margin.txt)')
await mkdir(join(folder,'docs'))
for (const [,file] of guide.matchAll(/\(docs\/([\w-]+\.png)\)/g)) {
  await copyFile(join('docs',file),join(folder,'docs',file))
}
await mkdir(join(folder,'examples'))
await copyFile('examples/equation-numbering.tex',join(folder,'examples/equation-numbering.tex'))
await writeFile(join(folder,'README.md'),guide)
await writeFile(join(folder, 'THIRD-PARTY-NOTICES.txt'), await notices())
const archive = join(out, `Margin-${version}-win-x64.zip`)
// Windows 10/11 supply bsdtar. Keep each build separate, including its checksum.
execFileSync('tar', ['-a', '-cf', archive, '-C', out, basename(folder)], {stdio:'inherit'})
const hash = createHash('sha256')
for await (const chunk of createReadStream(archive)) hash.update(chunk)
const sum = `${hash.digest('hex')}  ${basename(archive)}`
await writeFile(`${archive}.sha256`, `${sum}\n`)
console.log(join(folder, 'Margin.exe'), '\n', archive, '\n', sum)
