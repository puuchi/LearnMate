<script setup lang="ts">
import { ref } from 'vue'
import ReviewCard from './ReviewCard.vue'
import { useReviewWorkspace } from './useReviewWorkspace'
import type { Member, Space } from '../../lib/types'
import searchIcon from '../../assets/review/search.svg'
import './review.css'

const props = defineProps<{ space: Space; role: Member; active: boolean }>()
const emit = defineEmits<{ busy: [value: boolean] }>()
const { order, reorderReview, source, tag, search, scope, status, questionStatus, questionState, toggleTag, toggleQuestionStatus, showList, selected, selecting, visibleSelectable, allVisibleSelected, toggleVisibleSelection, toggleSelecting,
 today, loading, error, notice, skipped, inRound, browsedId, card, write, operation, busy, locked,
 dateLabel, progress, markedAgain, filtered, pending, waiting, done, visible, current, counts,
 randomAvailable, randomMode, toggleMode, nextQuestion, loadToday, start, openItem, skip, resumeSkipped, end, rate, again,
 undoCurrent, undoLast, joinItem, clearFilters } = useReviewWorkspace(props, (event, value) => emit(event, value))
const dragged = ref(''), dropTarget = ref(''), dropAfter = ref(false)
function dragStart(event: DragEvent, id: string) { dragged.value = id; event.dataTransfer?.setData('text/plain', id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move' }
function dragOver(event: DragEvent, id: string) { const source = visible.value.find(item => item.question_id === dragged.value), target = visible.value.find(item => item.question_id === id); if (!source || !target || source === target) return; event.preventDefault(); dropTarget.value = id; const box = (event.currentTarget as HTMLElement).getBoundingClientRect(); dropAfter.value = event.clientY > box.top + box.height / 2 }
async function drop(event: DragEvent, id: string) { event.preventDefault(); const source = dragged.value; dragged.value = ''; dropTarget.value = ''; if (source) await reorderReview(source, id, dropAfter.value) }
function dragEnd() { dragged.value = ''; dropTarget.value = '' }
// The template ref is registered by name and used by the controller for undo.
void card
defineExpose({ refresh: loadToday })
</script>

<template>
  <section v-if="active" class="review-screen" :class="{ 'show-question-list': showList }" aria-label="复习工作面">

    <aside class="review-sidebar" aria-label="今日题单"><button class="mobile-list-button" @click="showList = false">← 返回答题</button>
      <div class="review-search">
        <span class="study-icon small-asset-icon" aria-hidden="true"><img :src="searchIcon" alt="" /></span>
        <input v-model="search" type="search" placeholder="搜索题目" aria-label="搜索题目" :disabled="locked" />
      </div>
      <div class="selection-heading"><button class="selection-toggle" :aria-pressed="selecting" :disabled="locked" @click="toggleSelecting">{{ selecting ? '取消选择' : '选择多题' }}</button><span v-if="selecting">已选 {{ selected.length }} 题</span><button v-if="selecting" :aria-label="allVisibleSelected ? '取消全选当前结果' : '全选当前结果'" class="select-visible" :disabled="locked || !visibleSelectable.length" @click="toggleVisibleSelection">{{ allVisibleSelected ? '取消' : '全选' }}</button></div>
      <div class="count-filters" aria-label="题目状态筛选"><button v-for="entry in counts" :key="entry.key" :aria-pressed="status === entry.key" :class="{ selected: status === entry.key }" :disabled="locked" @click="status = status === entry.key ? 'all' : entry.key">{{ entry.label }}</button></div>
      <div v-if="tag || questionStatus" class="active-filters" aria-label="当前筛选条件"><span>已筛选</span><button v-if="tag" class="active-filter" :disabled="locked" @click="toggleTag(tag)">{{ tag }} <span aria-hidden="true">×</span><span class="sr-only">，取消标签筛选</span></button><button v-if="questionStatus" class="active-filter" :disabled="locked" @click="questionStatus = ''">{{ ({ new: '新加入', due: '到期', overdue: '逾期', completed: '已答', other: '待复习' })[questionStatus] }} <span aria-hidden="true">×</span><span class="sr-only">，取消状态筛选</span></button></div>
      <div class="review-list" :aria-busy="loading">
        <p v-if="loading && !today" class="queue-empty">正在读取题单…</p>
        <template v-for="(item, index) in visible" :key="item.question_id"><div v-if="!order.ids.value.length && item.completed_today && index > 0 && !visible[index - 1]?.completed_today" class="queue-divider" role="separator"></div><div class="queue-row" :class="{ 'drag-before': dropTarget === item.question_id && !dropAfter, 'drag-after': dropTarget === item.question_id && dropAfter }" :draggable="order.ready.value && !order.saving.value && !locked && !selecting" @dragstart="dragStart($event, item.question_id)" @dragover="dragOver($event, item.question_id)" @drop="drop($event, item.question_id)" @dragend="dragEnd">
          <input v-if="selecting" v-model="selected" class="queue-checkbox" type="checkbox" :value="item.question_id" :aria-label="'选择 ' + item.title" :disabled="locked || !item.can_start" />
          <div class="queue-item" :class="{ current: current?.question_id === item.question_id }" @click="openItem(item)">
            <button class="queue-open" :disabled="locked || loading" :aria-current="current?.question_id === item.question_id ? 'true' : undefined" :aria-label="item.title + (item.completed_today ? '，本日已答' : '') + (markedAgain(item) ? '，留待再问' : '')" :title="item.title" @click.stop="openItem(item)">{{ item.title }}</button>
            <div class="queue-meta"><button v-for="name in item.tags" :key="name" class="queue-chip chip-filter" :class="{ 'chip-active': tag === name }" :disabled="locked" :aria-pressed="tag === name" :aria-label="(tag === name ? '取消标签筛选：' : '按标签筛选：') + name" @click.stop="toggleTag(name)">{{ name }}</button><button class="queue-chip chip-filter" :class="{ 'is-done': item.completed_today, 'is-overdue': item.reason === 'overdue' && !item.completed_today, 'chip-active': questionStatus === questionState(item).key }" :disabled="locked" :aria-pressed="questionStatus === questionState(item).key" :aria-label="(questionStatus === questionState(item).key ? '取消状态筛选：' : '按状态筛选：') + questionState(item).label" @click.stop="toggleQuestionStatus(questionState(item).key)">{{ questionState(item).label }}</button><span v-if="!item.is_trial" class="queue-chip stage-chip">{{ item.stage }}</span><span v-if="markedAgain(item)" class="queue-chip again-chip">复答</span></div>
          </div>
        </div></template>
        <div v-if="today && !visible.length" class="list-empty"><p>{{ filtered.length ? '这个范围里没有题目' : search || tag || source || questionStatus ? '没有符合条件的题目' : '题单为空' }}</p><button v-if="search || tag || source || questionStatus || status !== 'all'" class="quiet-action" @click="clearFilters">显示全部题目</button></div>
      </div>
      <div v-if="selecting" class="selection-footer"><button class="selection-start" :disabled="locked || loading || !selected.length" @click="start(true, undefined, [...selected])">开始练习已选 {{ selected.length }} 题</button></div>
    </aside>
    <div class="review-reading">
      <div class="review-progress"><button class="mobile-list-button" @click="showList = true">题单 ☰</button><span>已完成 {{ progress.completed }} / {{ progress.total }}</span><progress :value="progress.completed" :max="Math.max(progress.total, 1)" aria-label="今日复习进度"></progress></div>
      <p v-if="notice" class="review-notice" role="status">{{ notice }}</p>
      <div v-if="error" class="review-error" role="alert"><span>{{ error }}</span><button class="quiet-action" :disabled="busy" @click="operation ? write.retry() : loadToday()">{{ operation ? '重试保存' : '重新读取' }}</button></div>
      <p v-if="operation && !error" class="review-saving" role="status">正在保存…</p>
      <ReviewCard v-if="current && (inRound || browsedId)" ref="card" :key="[dateLabel, current.question_id, current.question_version, current.is_trial, browsedId ? 'browse' : 'practice'].join(':')" :item="current" :learner-name="role.nickname" :busy="busy" :uncertain="!!operation" :read-only="!!browsedId" :marked-again="markedAgain(current)" :undo-available="!!current.completed_today && !!current.latest_record_id" :random-available="randomAvailable" :random-mode="randomMode" @rate="rate" @skip="skip" @next="nextQuestion" @toggle-mode="toggleMode" @undo="undoCurrent" @again="again(current!, $event)" @practice="start(false, current?.question_id)" />
      <section v-else class="review-rest">
        <template v-if="skipped.length"><h2>还有 {{ skipped.length }} 题暂时跳过</h2><button class="rating-button" :disabled="locked" @click="resumeSkipped">继续这些题</button><button class="quiet-action" :disabled="locked" @click="end">结束本轮</button></template>
        <template v-else-if="pending.length"><h2>还有 {{ pending.length }} 题待复习</h2><button class="rating-button" :disabled="loading || locked" @click="start()">继续复习</button></template>
        <template v-else-if="waiting.length"><h2>今天的待答已完成</h2><p>还有 {{ waiting.length }} 题留待再问。</p><button class="rating-button" :disabled="loading || locked" @click="start(true, undefined, waiting.map(item => item.question_id))">继续再问 · {{ waiting.length }} 题</button></template>
        <template v-else><h2>{{ loading ? '正在读取题单…' : done.length ? '今天的复习已完成' : scope === 'trial' ? '暂无可试答的题目' : '今天没有待复习题' }}</h2><p v-if="!filtered.length && !loading">当前没有可显示的题目。</p></template>
        <button v-if="today?.last_review" class="quiet-action undo-action" :disabled="locked" aria-label="撤销上一题评价" @click="undoLast">撤销上一题评价</button>
      </section>
      <button v-if="current?.is_trial" class="join-current quiet-action" :disabled="locked" @click="joinItem(current)">加入我的学习清单</button>
    </div>
  </section>
</template>
