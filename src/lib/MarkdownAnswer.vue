<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { renderMarkdown } from './markdown'
import { supabase } from './supabase'
const props = defineProps<{ text: string }>()
const urls = ref<Record<string, string>>({}), error = ref('')
let revision = 0
watch(() => props.text, async text => {
  const current = ++revision; urls.value = {}; error.value = ''
  const paths = [...new Set([...text.matchAll(/learnmate-asset:([a-f0-9-]{36}\/[a-f0-9]{64})/g)].map(match => match[1]!))]
  if (!paths.length) return
  if (!supabase) { error.value = '图片连接未配置。'; return }
  const response = await supabase.storage.from('note-assets').createSignedUrls(paths, 3600)
  if (current !== revision) return
  if (response.error) { error.value = '图片暂时未能读取，请重新打开答案。'; return }
  urls.value = Object.fromEntries((response.data ?? []).flatMap(item => item.path && item.signedUrl ? [[`learnmate-asset:${item.path}`, item.signedUrl]] : []))
  if (Object.keys(urls.value).length !== paths.length) error.value = '部分图片未能读取，请重新打开答案。'
}, { immediate: true })
const html = computed(() => renderMarkdown(props.text, urls.value))
</script>
<template><div class="markdown" v-html="html"></div><p v-if="error" class="library-muted" role="status">{{ error }}</p></template>
