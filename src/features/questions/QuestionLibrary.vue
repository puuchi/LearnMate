<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Member, Space } from '../../lib/types'
import MarkdownAnswer from '../../lib/MarkdownAnswer.vue'
import { useQuestionLibrary } from './useQuestionLibrary'
import NoteConnections from './NoteConnections.vue'
import './library.css'
const props = defineProps<{ space: Space; role: Member; active: boolean }>()
const emit = defineEmits<{ busy: [value: boolean] }>()
const { order, ordered, questions, search, filter, tagFilter, tags, checkedIds, isLearned, visibleJoinable, allChecked, toggleAll, joinChecked, selected, selectedId, learned, trialOpen, visible, mode, loading, error, notice, answerShown, editor, draft, write, open, save, join, choose, onPaste, confirmImport, close, load } = useQuestionLibrary(props, (event, value) => emit(event, value))
const { preview, pasteText, previewWarnings } = draft
const addOpen = ref(false), selecting = ref(false)
const connectionsOpen = ref(false), connectionsBusy = ref(false)
const sourceLink = computed(() => {
  const value = selected.value?.source
  return value && /^(?:https:\/\/www\.yuque\.com\/|obsidian:\/\/open\?)/.test(value) ? value : ''
})
const dragged = ref(''), dropTarget = ref(''), dropAfter = ref(false)
function dragStart(event: DragEvent, id: string) { dragged.value = id; event.dataTransfer?.setData('text/plain', id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move' }
function dragOver(event: DragEvent, id: string) { if (!dragged.value || dragged.value === id) return; event.preventDefault(); dropTarget.value = id; const box = (event.currentTarget as HTMLElement).getBoundingClientRect(); dropAfter.value = event.clientY > box.top + box.height / 2 }
async function drop(event: DragEvent, id: string) { event.preventDefault(); const source = dragged.value; dragged.value = ''; dropTarget.value = ''; if (source) await order.move(ordered.value.map(q => q.id), visible.value.map(q => q.id), source, id, dropAfter.value) }
function dragEnd() { dragged.value = ''; dropTarget.value = '' }
</script>

<template>
  <section class="library-screen" :class="{ 'detail-open': connectionsOpen || !!selectedId || mode !== 'view' || !!error || !!notice }" aria-label="题库">
    <div class="library-browser" :inert="connectionsBusy">
      <header class="library-toolbar"><div class="library-title"><h1>题库</h1></div><div class="library-actions"><button class="library-secondary" :disabled="write.locked.value || mode !== 'view'" @click="connectionsOpen = true">连接笔记与待处理</button><div class="library-add-wrap"><button class="library-add" :disabled="write.locked.value || mode !== 'view'" :aria-expanded="addOpen" @click="addOpen = !addOpen">添加题目 <span aria-hidden="true">⌄</span></button><div v-if="addOpen" class="library-add-menu"><button @click="addOpen = false; open()">手动添加</button><button @click="addOpen = false; mode = 'import'; error = ''; notice = ''">粘贴导入</button></div></div></div></header>
      <div class="library-controls"><label class="library-search"><span aria-hidden="true">⌕</span><input v-model="search" type="search" placeholder="搜索题目或标签" aria-label="搜索题目或标签" /></label><select v-model="tagFilter" class="library-tag-select" aria-label="按标签筛选"><option value="">全部标签</option><option v-for="tag in tags" :key="tag" :value="tag">{{ tag }}</option></select><div class="library-filters" aria-label="学习状态"><button v-for="option in [{ key:'learning', label:'在学' }, { key:'all', label:'全部' }, { key:'unjoined', label:'未加入' }] as const" :key="option.key" :class="{ active: filter === option.key }" :aria-pressed="filter === option.key" @click="filter = option.key">{{ option.label }}</button></div><button class="bulk-toggle" :class="{ 'bulk-placeholder': !visibleJoinable.length && !selecting }" :disabled="!visibleJoinable.length && !selecting" :aria-hidden="!visibleJoinable.length && !selecting ? true : undefined" :aria-pressed="selecting" @click="selecting = !selecting; if (!selecting) checkedIds = []">{{ selecting ? '取消多选' : '多选' }}</button></div>
      <div v-if="checkedIds.length" class="library-bulk"><span>已选 {{ checkedIds.length }} 题</span><button :disabled="write.locked.value" @click="checkedIds = []">取消</button><button class="library-primary" :disabled="write.locked.value" @click="joinChecked()">加入学习</button></div>
      <div class="library-table-scroll" :aria-busy="loading"><table class="library-table"><thead><tr><th v-if="selecting" class="check-column"><input type="checkbox" :checked="allChecked" :disabled="!visibleJoinable.length || write.locked.value" aria-label="选择当前未加入的题" @change="toggleAll()" /></th><th>题目 <span class="library-count">{{ questions.length }} 道题</span></th><th>标签</th><th>学习状态</th></tr></thead><tbody>
        <tr v-for="question in visible" :key="question.id" :class="{ active: selectedId === question.id, 'drag-before': dropTarget === question.id && !dropAfter, 'drag-after': dropTarget === question.id && dropAfter }" :draggable="order.ready.value && !order.saving.value && !selecting && mode === 'view'" @dragstart="dragStart($event, question.id)" @dragover="dragOver($event, question.id)" @drop="drop($event, question.id)" @dragend="dragEnd" @click="choose(question.id)"><td v-if="selecting" @click.stop><input v-model="checkedIds" type="checkbox" :value="question.id" :aria-label="'选择 ' + question.title" :disabled="isLearned(question) || write.locked.value" /></td><td><button class="library-row-title" :disabled="write.locked.value || mode !== 'view'" @click.stop="choose(question.id)">{{ question.title }}</button></td><td><div class="library-tags"><button v-for="tag in question.tags" :key="tag" type="button" class="library-tag-button" :class="{ active: tagFilter === tag }" :aria-pressed="tagFilter === tag" :aria-label="(tagFilter === tag ? '取消标签筛选：' : '按标签筛选：') + tag" @click.stop="tagFilter = tagFilter === tag ? '' : tag">{{ tag }}</button><span v-if="!question.tags.length" class="no-tag">—</span></div></td><td><span class="learning-status" :class="{ joined: isLearned(question) }">{{ isLearned(question) ? '在学' : '未加入' }}</span></td></tr>
      </tbody></table><p v-if="!visible.length" class="library-empty">{{ loading ? '正在读取…' : search || tagFilter || filter !== 'all' ? '没有符合条件的题目' : '还没有题目' }}</p></div>
    </div>
    <div v-if="connectionsOpen || selectedId || mode !== 'view' || error || notice" class="library-main">
      <NoteConnections v-if="connectionsOpen" :space="space" :role="role" @close="connectionsOpen = false" @busy="connectionsBusy = $event; emit('busy', $event || write.locked.value)" @changed="load" />
      <template v-else>
      <div v-if="error" class="library-message is-error" role="alert">{{ error }} <button v-if="write.pending.value && !write.busy.value" @click="write.retry()">重试保存</button><button v-else-if="mode === 'view'" @click="load()">重新读取</button></div>
      <p v-if="notice" class="library-message" role="status">{{ notice }}</p>
      <template v-if="mode === 'edit'">
        <div class="library-pane-head"><h2>{{ editor.version === null ? '新增题目' : '编辑题目' }}</h2><button :disabled="write.locked.value" @click="close()">取消</button></div>
        <form class="library-editor" @submit.prevent="save">
          <label>题目<input v-model="editor.title" required autofocus placeholder="写下问题" :disabled="write.locked.value" /></label>
          <label class="editor-answer"><div>答案 <span>可留空</span></div><textarea v-model="editor.answer" rows="9" placeholder="写下答案，支持 Markdown" :disabled="write.locked.value"></textarea></label>
          <label>标签 <span>保存后自动补充，也可手动调整；用空格或逗号分隔</span><input v-model="editor.tags" placeholder="例如 MySQL 数据库" :disabled="write.locked.value" /></label>
          <div class="library-editor-actions"><button class="library-primary" :disabled="write.locked.value">保存</button></div>
        </form>
      </template>
      <template v-else-if="mode === 'import'">
        <div class="library-pane-head"><h2>粘贴导入</h2><button :disabled="write.locked.value" @click="close()">返回</button></div>
        <div class="import-content">
          <p class="library-muted">粘贴笔记，确认题目后导入。</p>
          <textarea v-model="pasteText" rows="5" aria-label="粘贴笔记" placeholder="在这里粘贴笔记" :disabled="write.locked.value" @paste="onPaste"></textarea>
          <button class="library-secondary" :disabled="write.locked.value" @click="draft.parseTyped()">识别文字</button>
          <p v-for="warning in previewWarnings" :key="warning" class="import-warning">{{ warning }}</p>
          <div v-if="preview.length" class="import-preview"><h3>待导入 · {{ preview.filter(item => item.include).length }} 题</h3>
            <article v-for="(item, index) in preview" :key="item.key" class="import-row">
              <label class="import-include"><input v-model="item.include" type="checkbox" :disabled="write.locked.value" /> 导入</label>
              <input v-model="item.title" :aria-label="'第 ' + (index + 1) + ' 题题目'" placeholder="填写题目" :disabled="write.locked.value" @change="draft.recheck()" />
              <textarea v-model="item.answer" rows="3" :aria-label="'第 ' + (index + 1) + ' 题答案'" placeholder="答案可留空" :disabled="write.locked.value"></textarea>
              <input :value="item.tagText" :aria-label="'第 ' + (index + 1) + ' 题标签'" placeholder="标签，可留空" :disabled="write.locked.value" @input="draft.updateTags(index, ($event.target as HTMLInputElement).value)" />
              <template v-if="item.existing"><p class="import-warning">题库已有同名题</p><select v-model="item.choice" :aria-label="'同名题处理 ' + item.title" :disabled="write.locked.value" @change="draft.recheck()"><option value="reuse">复用已有题</option><option value="update">更新已有题</option><option value="create">作为新题保存</option></select></template><label v-if="item.choice === 'create' && (item.existing || item.batchDuplicate)" class="import-include"><input v-model="item.allowDuplicate" type="checkbox" :disabled="write.locked.value" /> 确认是不同题目</label>
              <p v-for="warning in item.warnings" :key="warning" class="import-warning">{{ warning }}</p>
            </article>
            <button class="library-primary" :disabled="write.locked.value" @click="confirmImport()">导入 {{ preview.filter(item => item.include).length }} 题</button>
          </div>
        </div>
      </template>
      <template v-else-if="selected">
        <div class="library-pane-head"><span class="library-muted">{{ learned ? '在学' : '未加入学习' }}</span><div><button :disabled="write.locked.value" @click="open(selected)">编辑</button><button :disabled="write.locked.value" aria-label="关闭详情" @click="selectedId = ''">关闭</button></div></div>
        <div class="library-question"><h2>{{ selected.title }}</h2><a v-if="sourceLink" class="library-source" :href="sourceLink" :target="sourceLink.startsWith('https:') ? '_blank' : undefined" rel="noopener">打开原笔记</a><div v-if="selected.tags.length" class="library-tags"><span v-for="tag in selected.tags" :key="tag" :title="selected.tag_details?.find(item => item.name === tag)?.reason">{{ tag }}</span></div><button v-if="trialOpen && !answerShown && selected.answer_markdown.trim()" class="trial-answer-cover" @click="answerShown = true"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><span>查看答案</span></button><div v-else-if="selected.answer_markdown.trim()" class="library-answer"><MarkdownAnswer :text="selected.answer_markdown" /></div><div v-else class="library-answer-empty">暂无答案</div></div>
        <div v-if="!learned" class="library-question-actions"><button v-if="trialOpen" class="library-secondary" @click="trialOpen = false; answerShown = false">结束试答</button><button v-else class="library-secondary" :disabled="write.locked.value || loading" @click="trialOpen = true; answerShown = false">试答</button><button v-if="!trialOpen" class="library-primary" :disabled="write.locked.value || loading" @click="join()">加入学习</button></div>
      </template>
      </template>
    </div>
  </section>
</template>

<style scoped>.library-source{align-self:flex-start;color:#30695d;font-size:13px;text-underline-offset:3px}.library-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px}</style>
