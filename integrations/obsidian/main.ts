import { getFrontMatterInfo, Modal, Notice, parseYaml, Plugin, PluginSettingTab, Setting, TFile, TFolder } from 'obsidian'
import type { App, TAbstractFile } from 'obsidian'
import { extractObsidianInterview, NoteSendError, parseConnection, receiptLabel, sendNotes, sourceKey } from '../../packages/note-import/core'
import type { ConnectionConfig, NoteItem, PendingSend } from '../../packages/note-import/core'
import { rewriteImages, uploadAsset } from '../../packages/note-import/assets'

interface Settings { config: ConnectionConfig | null; folder: string; vaultId: string; revisions: Record<string, number>; identities: Record<string, string>; pending: PendingSend | null }
export default class LearnMatePlugin extends Plugin {
  declare settings: Settings
  sending = false
  async onload() {
    const saved = await this.loadData() as Partial<Settings> | null
    this.settings = { config: null, folder: '40_Interviews', vaultId: crypto.randomUUID(), revisions: {}, identities: {}, pending: null, ...saved }
    await this.saveData(this.settings)
    this.addSettingTab(new ConnectionSettings(this.app, this))
    const current = () => {
      const file = this.app.workspace.getActiveFile()
      if (file) void this.sendFiles([file], false); else new Notice('请先打开一篇面试题笔记。')
    }
    this.addRibbonIcon('send', '发送此题到学习系统', current)
    this.addCommand({ id: 'send-current', name: '发送此题', callback: current })
    this.addCommand({ id: 'retry-pending', name: '重试上次发送', callback: () => { void this.retry() } })
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (file instanceof TFile || file instanceof TFolder) menu.addItem(item => item.setTitle(file instanceof TFolder ? '批量发送面试题…' : '发送此题到学习系统').setIcon('send').onClick(() => { void this.sendFiles(this.expand([file]), file instanceof TFolder) }))
    }))
    this.registerEvent(this.app.workspace.on('files-menu', (menu, files) => {
      menu.addItem(item => item.setTitle('发送所选面试题…').setIcon('send').onClick(() => { void this.sendFiles(this.expand(files), true) }))
    }))
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      for (const [id, path] of Object.entries(this.settings.identities)) if (path === oldPath || path.startsWith(oldPath + '/')) this.settings.identities[id] = file.path + path.slice(oldPath.length)
      void this.saveData(this.settings)
    }))
  }
  expand(files: TAbstractFile[]): TFile[] {
    return [...new Set(files.flatMap(file => file instanceof TFile ? [file] : this.app.vault.getMarkdownFiles().filter(note => note.path.startsWith(file.path + '/'))))]
  }
  eligible(file: TFile) { const folder = this.settings.folder.replace(/^\/+|\/+$/g, ''); return file.extension === 'md' && !!folder && file.path.startsWith(folder + '/') }
  async ensureId(file: TFile): Promise<string> {
    const info = getFrontMatterInfo(await this.app.vault.read(file))
    let id = info.exists ? (parseYaml(info.frontmatter) as Record<string, unknown> | null)?.learnmate_id : undefined
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) || (this.settings.identities[id] && this.settings.identities[id] !== file.path && this.app.vault.getAbstractFileByPath(this.settings.identities[id]!))) {
      id = crypto.randomUUID()
      await this.app.fileManager.processFrontMatter(file, frontmatter => { frontmatter.learnmate_id = id })
    }
    this.settings.identities[id as string] = file.path
    await this.saveData(this.settings)
    return id as string
  }
  async sendFiles(files: TFile[], choose: boolean) {
    if (this.sending) { new Notice('正在发送，请稍候。'); return }
    if (this.settings.pending) { await this.retry(); return }
    this.sending = true
    try {
      if (!this.settings.config) throw new Error('请先在插件设置中粘贴学习系统生成的连接配置。')
      const eligible = files.filter(file => this.eligible(file))
      if (!eligible.length) throw new Error(`请选择 ${this.settings.folder} 文件夹内的 Markdown 面试题。`)
      if (eligible.length > 500) throw new Error('一次最多发送 500 题，请分批选择。')
      const rows = await Promise.all(eligible.map(async file => {
        try { return { file, title: extractObsidianInterview(await this.app.vault.read(file)).title, error: '' } }
        catch (cause) { return { file, title: file.basename, error: String(cause instanceof Error ? cause.message : cause) } }
      }))
      if (choose) { new ChooseNotes(this.app, rows, selected => { void this.sendFiles(selected, false) }).open(); return }
      const invalid = rows.find(row => row.error)
      if (invalid) throw new Error(`${invalid.file.basename}：${invalid.error}`)
      new Notice(`正在发送 ${rows.length} 题…`)
      const config = this.settings.config
      const items: NoteItem[] = []
      for (const row of rows) {
        const id = await this.ensureId(row.file)
        const parsed = extractObsidianInterview(await this.app.vault.read(row.file))
        const answer = await rewriteImages(parsed.answer, async target => {
          if (target.startsWith('learnmate-asset:')) return target
          if (/^https:\/\//.test(target)) return uploadAsset(config, { remote_url: target })
          let link = target
          if (link.startsWith('app://')) {
            const path = decodeURIComponent(new URL(link).pathname).replace(/^\//, '')
            const candidates = this.app.vault.getFiles().filter(file => path.endsWith('/' + file.path))
            if (candidates.length !== 1) throw new Error('无法定位答案中的本地图片：' + target)
            link = candidates[0]!.path
          }
          const asset = this.app.metadataCache.getFirstLinkpathDest(link, row.file.path)
          if (!asset) throw new Error('找不到答案图片：' + link)
          const mime: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
          if (!mime[asset.extension.toLowerCase()]) throw new Error('暂不支持这种图片格式：' + asset.extension)
          return uploadAsset(config, { bytes: await this.app.vault.readBinary(asset), mime: mime[asset.extension.toLowerCase()] })
        })
        const item: NoteItem = { namespace: this.settings.vaultId, document_key: id, item_key: 'root', title: parsed.title,
          answer_markdown: answer, source_url: `obsidian://open?vault=${encodeURIComponent(this.app.vault.getName())}&file=${encodeURIComponent(row.file.path)}`, base_revision: null }
        item.base_revision = this.settings.revisions[sourceKey(item)] ?? null
        items.push(item)
      }
      this.settings.pending = { requestId: crypto.randomUUID(), items }
      await this.saveData(this.settings)
      await this.deliver()
    } catch (cause) { new Notice(String(cause instanceof Error ? cause.message : cause), 12_000) }
    finally { this.sending = false }
  }
  async deliver() {
    if (!this.settings.pending || !this.settings.config) return
    let receipt
    try { receipt = await sendNotes(this.settings.config, this.settings.pending) }
    catch (cause) { if (cause instanceof NoteSendError && cause.rejected) { this.settings.pending = null; await this.saveData(this.settings) } throw cause }
    for (const item of receipt.items) if (item.revision !== null && ['created', 'updated', 'unchanged'].includes(item.status)) this.settings.revisions[sourceKey(item)] = item.revision
    this.settings.pending = null
    await this.saveData(this.settings)
    new Notice(receiptLabel(receipt), 12_000)
  }
  async retry() {
    if (this.sending) return
    if (!this.settings.pending) { new Notice('没有待重试的发送。'); return }
    this.sending = true
    try { await this.deliver() }
    catch (cause) { new Notice('结果尚未确认，原请求已保留。' + String(cause instanceof Error ? cause.message : cause), 12_000) }
    finally { this.sending = false }
  }
}

class ConnectionSettings extends PluginSettingTab {
  constructor(app: App, private plugin: LearnMatePlugin) { super(app, plugin) }
  display() {
    this.containerEl.empty()
    this.containerEl.createEl('h2', { text: '发送到学习系统' })
    this.containerEl.createEl('p', { text: '在学习系统的题库中生成 Obsidian 连接配置，粘贴后连接。' })
    let text = ''
    new Setting(this.containerEl).setName('连接配置').addTextArea(input => input.setPlaceholder('粘贴连接配置').onChange(value => { text = value }))
    new Setting(this.containerEl).addButton(button => button.setButtonText('连接').onClick(async () => {
      try {
        if (this.plugin.settings.pending) throw new Error('请先重试上次发送，结果确认后才能更换连接。')
        const config = parseConnection(text)
        const response = await fetch(`${config.url}/rest/v1/rpc/note_connection_context`, { method: 'POST', headers: { apikey: config.anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: config.token }) })
        const data = await response.json() as { kind?: string }
        if (!response.ok || data.kind !== 'obsidian') throw new Error('连接无效或不是 Obsidian 连接，请重新生成。')
        this.plugin.settings.config = config; await this.plugin.saveData(this.plugin.settings); new Notice('已连接。打开面试题，点击侧栏的发送按钮即可。')
      } catch (cause) { new Notice(String(cause instanceof Error ? cause.message : cause)) }
    }))
    new Setting(this.containerEl).setName('面试题文件夹').setDesc('只发送此文件夹中的题目，包含子文件夹。').addText(input => input.setValue(this.plugin.settings.folder).onChange(async value => { this.plugin.settings.folder = value.trim(); await this.plugin.saveData(this.plugin.settings) }))
    new Setting(this.containerEl).setName('上次发送').setDesc(this.plugin.settings.pending ? '上次结果尚未确认，请重试原请求。' : '没有待重试的发送。').addButton(button => button.setButtonText('重试发送').onClick(() => { void this.plugin.retry() }))
  }
}

class ChooseNotes extends Modal {
  constructor(app: App, private rows: { file: TFile; title: string; error: string }[], private send: (files: TFile[]) => void) { super(app) }
  onOpen() {
    this.contentEl.createEl('h2', { text: '选择要发送的题目' })
    const chosen = new Set(this.rows.filter(row => !row.error).map(row => row.file))
    for (const row of this.rows) new Setting(this.contentEl).setName(row.title).setDesc(row.error || row.file.path).addToggle(toggle => toggle.setDisabled(!!row.error).setValue(!row.error).onChange(value => { if (value) chosen.add(row.file); else chosen.delete(row.file) }))
    new Setting(this.contentEl).addButton(button => button.setCta().setButtonText('发送所选题目').onClick(() => { if (!chosen.size) { new Notice('请至少选择一道题。'); return } this.close(); this.send([...chosen]) }))
  }
  onClose() { this.contentEl.empty() }
}
