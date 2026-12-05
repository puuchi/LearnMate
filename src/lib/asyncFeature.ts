import { defineAsyncComponent, defineComponent, h, type Component } from 'vue'

const LoadingFeature = defineComponent({
  setup: () => () => h('section', { class: 'panel notice', role: 'status' }, '正在加载模块…'),
})
const FailedFeature = defineComponent({
  setup: () => () => h('section', { class: 'panel error', role: 'alert' }, [
    h('p', '模块加载失败，请重新加载应用。重新加载会丢失尚未保存的输入。'),
    h('button', { type: 'button', class: 'secondary', onClick: () => window.location.reload() }, '重新加载应用'),
  ]),
})

// 仅管理模块代码加载，不触发任何业务请求重试或自动刷新页面。
export function asyncFeature<T extends Component>(loader: () => Promise<T>) {
  return defineAsyncComponent({ loader, delay: 150, timeout: 15_000,
    loadingComponent: LoadingFeature, errorComponent: FailedFeature })
}
