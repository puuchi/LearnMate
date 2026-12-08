<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ReviewWorkspace from './features/review/ReviewWorkspace.vue'
import QuestionLibrary from './features/questions/QuestionLibrary.vue'
import TimeRecords from './features/calendar/TimeRecords.vue'
import type { Member, Space } from './lib/types'

const props = defineProps<{ space: Space; role: Member; initialPage?: 'review' | 'library' | 'calendar' }>()
const emit = defineEmits<{ switchRole: [id: string]; busy: [value: boolean]; pageChange: [value: 'review' | 'library' | 'calendar'] }>()
const page = ref<'review' | 'library' | 'calendar'>(props.initialPage ?? 'review')
const reviewBusy = ref(false), libraryBusy = ref(false), calendarBusy = ref(false), calendarVisited = ref(page.value === 'calendar'), libraryVisited = ref(page.value === 'library')
watch(page, value => { if (value === 'library') libraryVisited.value = true; if (value === 'calendar') calendarVisited.value = true; emit('pageChange', value) }, { flush: 'sync' })
const locked = computed(() => reviewBusy.value || libraryBusy.value || calendarBusy.value)
watch(locked, value => emit('busy', value), { flush: 'sync', immediate: true })
function beforeUnload(event: BeforeUnloadEvent) { if (locked.value) { event.preventDefault(); event.returnValue = '' } }
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onUnmounted(() => { emit('busy', false); window.removeEventListener('beforeunload', beforeUnload) })
</script>

<template>
  <div class="app-shell review-open">
    <header class="app-header">
      <div class="role-switch" role="group" aria-label="学习成员"><button v-for="member in space.members" :key="member.id" :aria-pressed="member.id === role.id" :class="{ selected: member.id === role.id }" :disabled="locked" @click="emit('switchRole', member.id)">{{ member.nickname }}</button></div>
      <nav aria-label="主导航"><button :disabled="locked" :class="{ active: page === 'calendar' }" @click="page = 'calendar'">日程</button><button :disabled="locked" :class="{ active: page === 'review' }" @click="page = 'review'">复习</button><button :disabled="locked" :class="{ active: page === 'library' }" @click="page = 'library'">题库</button></nav>
    </header>
    <main class="workspace review-page">
      <ReviewWorkspace :space="space" :role="role" :active="page === 'review'" @busy="reviewBusy = $event" /><QuestionLibrary v-if="libraryVisited" v-show="page === 'library'" :space="space" :role="role" :active="page === 'library'" @busy="libraryBusy = $event" />
    <TimeRecords v-if="calendarVisited" v-show="page === 'calendar'" :space="space" :role="role" :active="page === 'calendar'" @busy="calendarBusy = $event" /></main>
  </div>
</template>
