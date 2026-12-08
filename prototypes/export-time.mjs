import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const root = fileURLToPath(new URL('.', import.meta.url))
const outputDir = resolve(root, '../artifacts/time-prototypes')
const result = await build({
  configFile: false,
  root,
  plugins: [vue()],
  build: {
    write: false,
    cssCodeSplit: false,
    rollupOptions: { input: resolve(root, 'week.html') },
  },
})
const output = (Array.isArray(result) ? result[0] : result).output
const html = output.find(file => file.fileName.endsWith('.html'))?.source
const style = output.find(file => file.fileName.endsWith('.css'))?.source
const script = output.find(file => file.type === 'chunk' && file.isEntry)?.code
if (typeof html !== 'string' || typeof style !== 'string' || !script) throw new Error('Prototype bundle is incomplete.')
const standalone = html
  .replace(/<script type="module"[^>]*><\/script>/, () => '<script type="module">' + script.replaceAll('</script', '<\\/script') + '</script>')
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + style + '</style>')

await mkdir(outputDir, { recursive: true })
await writeFile(resolve(outputDir, 'week.html'), standalone)
await writeFile(resolve(outputDir, 'day.html'), standalone.replace('data-layout="week"', 'data-layout="day"').replace('整周并排 · LearnMate', '按日聚焦 · LearnMate'))
