<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import type { Rating, TodayItem } from '../../lib/types'
import { renderMarkdown } from '../../lib/markdown'

const props = defineProps<{ item: TodayItem; learnerName: string; busy: boolean; uncertain: boolean }>()
const emit = defineEmits<{ rate: [rating: Rating]; skip: [] }>()
const revealed = ref(false)
watch(() => `${props.item.question_id}:${props.item.version}:${props.item.question_version}`, () => { revealed.value = false })
function keydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('input,textarea,select,button,a,[contenteditable="true"]') || props.busy || props.uncertain || event.repeat) return
  if (event.code === 'Space') { event.preventDefault(); revealed.value = true }
  if (revealed.value && (event.key === '1' || event.key === '2')) {
    event.preventDefault(); emit('rate', event.key === '1' ? 'unmastered' : 'mastered')
  }
}
onMounted(() => window.addEventListener('keydown', keydown))
onUnmounted(() => window.removeEventListener('keydown', keydown))
</script>

<template>
  <article class="review-card">
    <div class="card-top"><strong>答题人：{{ learnerName }}</strong><span class="pill">{{ item.reinforcement ? '巩固中' : item.learned ? `第 ${item.stage} 档` : '未练过' }}</span></div>
    <h2>{{ item.title }}</h2>
    <p v-if="item.source" class="muted source">来源：{{ item.source }}</p>
    <div v-if="!revealed" class="answer-cover"><button class="secondary" :disabled="busy || uncertain" @click="revealed = true">看答案 <small>Space</small></button></div>
    <div v-else class="answer markdown" v-html="renderMarkdown(item.answer_markdown)"></div>
    <footer class="card-actions"><button class="text-button" :disabled="busy || uncertain" @click="emit('skip')">暂时跳过</button><div class="ratings"><button class="rating-again" :disabled="!revealed || busy || uncertain" @click="emit('rate', 'unmastered')">未掌握 <small>1</small></button><button class="primary" :disabled="!revealed || busy || uncertain" @click="emit('rate', 'mastered')">{{ busy ? '保存中…' : '已掌握' }} <small>2</small></button></div></footer>
  </article>
</template>
