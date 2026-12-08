import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(root, 'artifacts', 'connectors'), publish = path.join(root, 'public', 'integrations')
await mkdir(path.join(output, 'obsidian'), { recursive: true }); await mkdir(path.join(output, 'yuque'), { recursive: true }); await mkdir(publish, { recursive: true })
await build({ entryPoints: [path.join(root, 'integrations/obsidian/main.ts')], outfile: path.join(output, 'obsidian/main.js'), bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', external: ['obsidian'] })
for (const name of ['background', 'content', 'options']) await build({ entryPoints: [path.join(root, `integrations/yuque/${name}.ts`)], outfile: path.join(output, `yuque/${name}.js`), bundle: true, platform: 'browser', format: name === 'content' ? 'iife' : 'esm', target: 'chrome120' })
for (const [source, target] of [['integrations/obsidian/manifest.json', 'obsidian/manifest.json'], ['integrations/yuque/manifest.json', 'yuque/manifest.json'], ['integrations/yuque/options.html', 'yuque/options.html']]) await writeFile(path.join(output, target), await readFile(path.join(root, source)))

// Small deterministic, dependency-free ZIP writer (stored entries, UTF-8 names).
function crc32(bytes) { let value = 0xffffffff; for (const byte of bytes) { value ^= byte; for (let n = 0; n < 8; n++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1)) } return (value ^ 0xffffffff) >>> 0 }
async function zip(files, prefix) {
  const local = [], directory = []; let offset = 0
  for (const file of files) {
    const bytes = await readFile(path.join(output, prefix, file)), name = Buffer.from(`${prefix === 'obsidian' ? 'learnmate-send/' : ''}${file}`), crc = crc32(bytes)
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(33, 12); header.writeUInt32LE(crc, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(33, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42)
    local.push(header, name, bytes); directory.push(central, name); offset += header.length + name.length + bytes.length
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, central, end])
}
await writeFile(path.join(publish, 'learnmate-obsidian.zip'), await zip(['main.js', 'manifest.json'], 'obsidian'))
await writeFile(path.join(publish, 'learnmate-yuque.zip'), await zip(['manifest.json', 'background.js', 'content.js', 'options.js', 'options.html'], 'yuque'))
await writeFile(path.join(publish, 'install.html'), await readFile(path.join(root, 'integrations/install.html')))
process.stdout.write('已生成 Obsidian 插件和语雀扩展安装包：public/integrations/\n')
