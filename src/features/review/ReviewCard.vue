<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Rating, TodayItem } from '../../lib/types'
import { renderMarkdown } from '../../lib/markdown'

const props = defineProps<{ item: TodayItem; learnerName: string; busy: boolean; uncertain: boolean }>()
const emit = defineEmits<{ rate: [rating: Rating, waiting: boolean]; skip: [] }>()
const revealed = ref(false)
const waiting = ref(false)
const answerMissing = computed(() => !props.item.answer_markdown.trim())
const canRate = computed(() => revealed.value || answerMissing.value)
watch(() => `${props.item.question_id}:${props.item.version}:${props.item.question_version}:${props.item.is_trial}`, () => { revealed.value = false; waiting.value = false })
function keydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('input,textarea,select,button,a,[contenteditable="true"]') || props.busy || props.uncertain || event.repeat) return
  if (event.code === 'Space') { event.preventDefault(); revealed.value = true }
  if (canRate.value && (event.key === '1' || event.key === '2')) {
    event.preventDefault(); emit('rate', event.key === '1' ? 'unmastered' : 'mastered', waiting.value)
  }
}
onMounted(() => window.addEventListener('keydown', keydown))
onUnmounted(() => window.removeEventListener('keydown', keydown))
</script>

<template>
  <article class="review-card">
    <div class="card-top"><strong>答题人：{{ learnerName }}</strong><span class="pill">{{ item.is_trial ? '试答 · 未加入学习' : item.reinforcement ? `第 ${item.stage} 档，巩固中` : item.learned ? `第 ${item.stage} 档` : '未练过' }}</span></div>
    <h2>{{ item.title }}</h2>
    <p v-if="item.source" class="muted source">来源：{{ item.source }}</p>
    <p v-if="answerMissing" class="notice">本题暂无参考答案，可直接自评，也可稍后到题库补充。</p>
    <div v-else-if="!revealed" class="answer-cover"><button class="secondary" :disabled="busy || uncertain" @click="revealed = true">看答案 <small>Space</small></button></div>
    <div v-else class="answer markdown" v-html="renderMarkdown(item.answer_markdown)"></div>
    <label class="check-row"><input v-model="waiting" type="checkbox" :disabled="busy || uncertain" />留待再问（仅今天有效）</label>
    <footer class="card-actions"><button class="text-button" :disabled="busy || uncertain" @click="emit('skip')">暂时跳过</button><div class="ratings"><button class="rating-again" :disabled="!canRate || busy || uncertain" @click="emit('rate', 'unmastered', waiting)">未掌握 <small>1</small></button><button class="primary" :disabled="!canRate || busy || uncertain" @click="emit('rate', 'mastered', waiting)">{{ busy ? '保存中…' : '已掌握' }} <small>2</small></button></div></footer>
  </article>
</template>
