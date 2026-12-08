import { yuqueItem, yuqueQuestions } from './extract'
import type { NoteItem } from '../../packages/note-import/core'

const marker = 'data-learnmate'
let busy = false, collecting = false
const controls = new Map<string, { heading: Element; button: HTMLButtonElement }>()
let positionFrame = 0
function positionControls() {
  if (positionFrame) return
  positionFrame = requestAnimationFrame(() => {
    positionFrame = 0
    for (const entry of controls.values()) {
      const rect = entry.heading.getBoundingClientRect()
      if (!entry.heading.isConnected || !rect.width || !rect.height || rect.top < 8 || rect.top > innerHeight - 36) {
        entry.button.style.visibility = 'hidden'; continue
      }
      const width = entry.button.getBoundingClientRect().width
      entry.button.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 12))}px`
      entry.button.style.top = `${rect.top + Math.max(0, (rect.height - entry.button.getBoundingClientRect().height) / 2)}px`
      entry.button.style.visibility = 'visible'
    }
  })
}
window.addEventListener('scroll', positionControls, { capture: true, passive: true })
window.addEventListener('resize', positionControls)
function notify(text: string) {
  let status = document.querySelector<HTMLElement>('#learnmate-status')
  if (!status) { status = document.createElement('div'); status.id = 'learnmate-status'; status.setAttribute(marker, ''); status.setAttribute('role', 'status'); status.style.cssText = 'position:fixed;bottom:24px;right:24px;max-width:420px;padding:14px 18px;background:#edf5f0;color:#26352f;border:1px solid #bed3c6;border-radius:10px;z-index:2147483647;font:14px/1.6 sans-serif'; document.body.append(status) }
  status.textContent = text
  setTimeout(() => { if (status?.textContent === text) status.remove() }, 12_000)
}
async function send(items: NoteItem[]) {
  if (busy) return
  busy = true; notify(`正在发送 ${items.length} 题…`)
  try {
    const result = await chrome.runtime.sendMessage({ type: 'send-notes', items }) as { label?: string; error?: string }
    notify(result.error || result.label || '发送结果尚未确认，请重试原请求。')
  } catch { notify('发送中断，请通过扩展图标中的“重试上次发送”确认结果。') }
  finally { busy = false }
}
function button(label: string, action: () => void) {
  const el = document.createElement('button'); el.type = 'button'; el.textContent = label; el.setAttribute(marker, '')
  el.style.cssText = 'margin:6px;padding:6px 10px;border:1px solid #b9cfc4;border-radius:6px;background:#f3f8f5;color:#285d4d;font:13px/1.5 sans-serif;cursor:pointer'
  el.addEventListener('click', event => { event.stopPropagation(); event.preventDefault(); if (event.isTrusted && !busy && !collecting) action() })
  return el
}
async function collect(keys: string[]) {
  const items: NoteItem[] = []
  for (const key of keys) {
    let questions = yuqueQuestions(document), index = questions.findIndex(q => q.key === key)
    if (index < 0) throw new Error('所选题目已变化，请重新选择。')
    try { items.push(yuqueItem(document, questions, index)); continue } catch (cause) {
      if (!(cause instanceof Error) || !cause.message.includes('完整读取')) throw cause
    }
    // Some readers lazily mount folded bodies. Expand a reading control, capture, and restore.
    const heading = questions[index]!.heading
    const control = heading.querySelector<HTMLElement>('[aria-expanded="false"],.ne-heading-fold,.ne-heading-collapse')
      ?? heading.querySelector('svg')?.parentElement
    if (!control || control.closest('a,[data-learnmate]')) throw new Error(`“${questions[index]!.title}”的答案未读取完整，请展开后重试。`)
    control.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
    try {
      const item = await new Promise<NoteItem>((resolve, reject) => {
        const observer = new MutationObserver(check)
        const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('折叠答案未完整加载，请等待页面加载后重试。')) }, 3000)
        function check() {
          try {
            questions = yuqueQuestions(document); index = questions.findIndex(q => q.key === key)
            const result = yuqueItem(document, questions, index)
            clearTimeout(timeout); observer.disconnect(); resolve(result)
          } catch { /* Wait for a complete body, with the bounded timeout above. */ }
        }
        observer.observe(document.querySelector('#content')!, { childList: true, subtree: true }); check()
      })
      items.push(item)
    } finally { if (control.isConnected) control.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })) }
  }
  return items
}
async function collectAndSend(keys: string[]) {
  if (busy || collecting) return
  collecting = true
  try { const items = await collect(keys); collecting = false; await send(items) }
  catch (cause) { notify(String(cause instanceof Error ? cause.message : cause)) }
  finally { collecting = false }
}
function guarded(action: () => void) { try { action() } catch (cause) { notify(String(cause instanceof Error ? cause.message : cause)) } }
function choose() {
  const questions = yuqueQuestions(document)
  const dialog = document.createElement('dialog'); dialog.setAttribute(marker, ''); dialog.style.cssText = 'max-width:640px;width:90vw;max-height:80vh;padding:24px;border:1px solid #d5e1da;border-radius:12px;color:#26352f;background:white'
  const title = document.createElement('h2'); title.textContent = '选择要发送的题目'; dialog.append(title)
  const selected = new Set(questions.map(q => q.key))
  for (const question of questions) {
    const label = document.createElement('label'); label.style.cssText = 'display:flex;gap:10px;padding:10px 0'
    const input = document.createElement('input'); input.type = 'checkbox'; input.checked = true
    input.onchange = () => { if (input.checked) selected.add(question.key); else selected.delete(question.key) }
    label.append(input, document.createTextNode(question.title)); dialog.append(label)
  }
  dialog.append(button('发送所选题目', () => guarded(() => { if (!selected.size) throw new Error('请至少选择一道题。'); dialog.close(); void collectAndSend([...selected]) })), button('取消', () => dialog.close()))
  dialog.addEventListener('close', () => dialog.remove()); document.body.append(dialog); dialog.showModal()
}
function attach() {
  try {
    const questions = yuqueQuestions(document), articleTitle = document.querySelector('#article-title')
    if (!questions.length || !articleTitle) return
    if (!document.querySelector('#learnmate-toolbar')) {
      const toolbar = document.createElement('div'); toolbar.id = 'learnmate-toolbar'; toolbar.setAttribute(marker, '')
      toolbar.append(button(`发送本篇 · ${questions.length}题`, () => guarded(() => { void collectAndSend(yuqueQuestions(document).map(q => q.key)) })), button('选择题目…', () => guarded(choose)))
      articleTitle.after(toolbar)
    }
    const whole = document.querySelector('#learnmate-toolbar button')
    if (whole && whole.textContent !== `发送本篇 · ${questions.length}题`) whole.textContent = `发送本篇 · ${questions.length}题`
    const live = new Set(questions.map(question => question.key))
    for (const [key, entry] of controls) if (!live.has(key) || !entry.heading.isConnected) { entry.button.remove(); controls.delete(key) }
    for (const question of questions) {
      const previous = controls.get(question.key)
      if (previous?.heading === question.heading) continue
      previous?.button.remove()
      // Portal to body: touching a numbered heading's children changes Yuque's counter/flex layout.
      const control = button('发送此题', () => guarded(() => { void collectAndSend([question.key]) }))
      control.setAttribute('aria-label', `发送此题：${question.title}`)
      control.style.cssText += ';position:fixed;margin:0;z-index:1000;visibility:hidden'
      document.body.append(control)
      controls.set(question.key, { heading: question.heading, button: control })
    }
    positionControls()
  } catch {
    for (const entry of controls.values()) entry.button.remove()
    controls.clear()
    // Settings, editor, and non-document pages do not get send controls.
  }
}
let timer: ReturnType<typeof setTimeout> | undefined
const observer = new MutationObserver(records => {
  if (records.every(record => (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(`[${marker}]`))) return
  clearTimeout(timer); timer = setTimeout(attach, 250)
})
observer.observe(document.documentElement, { childList: true, subtree: true })
attach()
