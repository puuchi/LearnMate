<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Rating, TodayItem } from '../../lib/types'
import MarkdownAnswer from '../../lib/MarkdownAnswer.vue'
import undoIcon from '../../assets/review/undo.svg'

const props = withDefaults(defineProps<{
  item: TodayItem; learnerName: string; busy: boolean; uncertain: boolean
  readOnly?: boolean; markedAgain?: boolean; undoAvailable?: boolean; randomAvailable?: boolean; randomMode?: boolean
}>(), { readOnly: false, markedAgain: false, undoAvailable: false, randomAvailable: true, randomMode: false })
const emit = defineEmits<{ rate: [rating: Rating, waiting: boolean]; skip: []; next: []; toggleMode: []; undo: []; again: [waiting: boolean]; practice: [] }>()
const revealed = ref(props.readOnly), waiting = ref(props.markedAgain)
const answerMissing = computed(() => !props.item.answer_markdown.trim())
const checked = computed(() => props.item.completed_today ? props.markedAgain : waiting.value)
watch(() => [props.item.question_id, props.item.question_version, props.item.is_trial].join(':'), () => {
  revealed.value = props.readOnly; waiting.value = props.markedAgain
})
function setAgain(event: Event) {
  const value = (event.target as HTMLInputElement).checked
  if (props.item.completed_today) emit('again', value)
  else waiting.value = value
}
function keydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('input,textarea,select,[contenteditable="true"]') || props.busy || props.uncertain || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.code === 'Space' && !target?.closest('button,a')) { event.preventDefault(); revealed.value = !revealed.value }
  if (event.key.toLowerCase() === 'r') { event.preventDefault(); emit('toggleMode') }
  if (!props.readOnly && (event.key === '1' || event.key === '2')) {
    event.preventDefault(); emit('rate', event.key === '1' ? 'unmastered' : 'mastered', checked.value)
  }
}
onMounted(() => window.addEventListener('keydown', keydown))
onUnmounted(() => window.removeEventListener('keydown', keydown))
defineExpose({ reveal: () => { revealed.value = true }, isRevealed: () => revealed.value })
</script>

<template>
  <article class="review-card" :aria-label="learnerName + '的当前题目'" :aria-busy="busy">
    <div class="card-top">
      <div class="card-context"><span v-for="name in item.tags" :key="name" class="question-tag">{{ name }}</span><span v-if="item.is_trial" class="review-stage">试答 · 未加入学习</span></div>
      <h2 class="review-question">{{ item.title }}</h2>
      <div class="card-navigation"><button class="mode-action" :aria-pressed="randomMode" :disabled="busy || uncertain" @click="emit('toggleMode')">{{ randomMode ? '⤮ 随机' : '⇥ 顺序' }}</button><button class="quiet-action next-action" :disabled="busy || uncertain || !randomAvailable" @click="emit('next')">换题 →</button></div>
    </div>
    <div class="answer-region" :class="{ 'answer-hidden': !revealed || answerMissing, 'answer-revealed': revealed && !answerMissing }">
      <div v-if="revealed && !answerMissing" class="answer" tabindex="0" aria-label="参考答案"><MarkdownAnswer :text="item.answer_markdown" /></div>
      <span v-else-if="answerMissing" class="answer-missing">暂无参考答案</span>
      <button v-else class="answer-toggle" aria-label="看答案" :aria-expanded="revealed" @click="revealed = true"><svg aria-hidden="true" class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><strong>查看答案</strong></button>
      <button v-if="revealed && !answerMissing" class="answer-collapse quiet-action" @click="revealed = false">收起答案 ↑</button>
    </div>
    <div class="card-actions">
      <div class="action-utilities"><label class="again-toggle" :class="{ checked }"><input type="checkbox" :checked="checked" :disabled="busy || uncertain" aria-label="留待再问（仅今天有效）" @change="setAgain" /><span>再答一次</span></label><button v-if="undoAvailable" class="quiet-action undo-action" :disabled="busy || uncertain" aria-label="撤销本题评价" @click="emit('undo')"><span class="study-icon small-asset-icon" aria-hidden="true"><img :src="undoIcon" alt="" /></span>撤销</button></div>
      <div v-if="!readOnly" class="ratings"><button class="rating-button" data-rating="unmastered" :disabled="busy || uncertain" @click="emit('rate', 'unmastered', checked)">未掌握</button><button class="rating-button" data-rating="mastered" :disabled="busy || uncertain" @click="emit('rate', 'mastered', checked)">已掌握</button></div>
      <button v-else-if="markedAgain" class="rating-button" :disabled="busy || uncertain" @click="emit('practice')">再问这题</button>
    </div>
  </article>
</template>
