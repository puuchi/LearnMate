<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ReviewWorkspace from './features/review/ReviewWorkspace.vue'
import type { Member, Space } from './lib/types'
import { asyncFeature } from './lib/asyncFeature'
const QuestionLibrary = asyncFeature(() => import('./features/questions/QuestionLibrary.vue').then(module => module.default))
const StudyCalendar = asyncFeature(() => import('./features/calendar/StudyCalendar.vue').then(module => module.default))

const props = defineProps<{ space: Space; role: Member }>()
const emit = defineEmits<{ switchRole: [id: string]; busy: [value: boolean] }>()
const page = ref<'review' | 'questions' | 'calendar'>('review')
const reviewBusy = ref(false)
const featureBusy = ref(false)
const review = ref<{ refresh(): Promise<boolean> } | null>(null)
const locked = computed(() => reviewBusy.value || featureBusy.value)
const activeFeature = computed(() => page.value === 'calendar' ? StudyCalendar : QuestionLibrary)
watch(locked, value => emit('busy', value), { flush: 'sync', immediate: true })
function beforeUnload(event: BeforeUnloadEvent) { if (locked.value) { event.preventDefault(); event.returnValue = '' } }
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onUnmounted(() => { emit('busy', false); window.removeEventListener('beforeunload', beforeUnload) })
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <span class="brand">{{ props.space.title }}</span>
      <nav aria-label="主导航"><button :class="{ active: page === 'review' }" :disabled="locked" @click="page = 'review'">今日复习</button><button :class="{ active: page === 'questions' }" :disabled="locked" @click="page = 'questions'">题库</button><button :class="{ active: page === 'calendar' }" :disabled="locked" @click="page = 'calendar'">学习日程</button></nav>
      <div class="role-switch" role="group" aria-label="答题角色"><button v-for="member in space.members" :key="member.id" :aria-pressed="member.id === role.id" :class="{ selected: member.id === role.id }" :disabled="locked" @click="emit('switchRole', member.id)">{{ member.nickname }}</button></div>
    </header>
    <main class="workspace">
      <KeepAlive><component :is="activeFeature" v-if="page !== 'review'" :key="page" :space-id="space.id" :role="role" :members="space.members" @changed="review?.refresh()" @busy="featureBusy = $event" /></KeepAlive>
      <ReviewWorkspace ref="review" :space="space" :role="role" :active="page === 'review'" @busy="reviewBusy = $event" @open-questions="page = 'questions'" />
    </main>
  </div>
</template>
