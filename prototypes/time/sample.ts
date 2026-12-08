export interface Member {
  id: string
  name: string
  color: string
  tint: string
}

export interface Entry {
  id: string
  memberId: string
  title: string
  start: number
  end: number | null
}

export const members: Member[] = [
  { id: 'ling', name: '小玲', color: '#2d6d55', tint: '#dfede3' },
  { id: 'chen', name: '小陈', color: '#4d6399', tint: '#e6ebf8' },
  { id: 'nan', name: '阿楠', color: '#905d2e', tint: '#f3e8d8' },
]

export const today = '2026-12-02'
export const monday = '2026-11-30'
const china = '+08:00'
export const stamp = (date: string, time = '00:00') => Date.parse(date + 'T' + time + ':00' + china)
export const dayMs = 86_400_000
export const minuteMs = 60_000
export const demoNow = stamp(today, '10:50')
export const dateKey = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 10)
export const localInput = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 16)
export const clock = (time: number) => localInput(time).slice(11)
export function duration(ms: number) {
  const minutes = Math.round(ms / minuteMs)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours ? hours + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '') : minutes + ' 分钟'
}

const rows: [number, number, string, string, string | null][] = [
  [0, 0, '树与递归', '08:30', '09:45'], [0, 1, '英语阅读', '09:00', '10:15'],
  [0, 2, '线性代数', '10:00', '11:30'], [0, 0, '错题整理', '11:15', '12:05'],
  [0, 1, '索引练习', '13:10', '14:00'], [1, 0, '数据库索引', '09:10', '10:25'],
  [1, 1, '系统设计', '08:35', '09:55'], [1, 2, '算法笔记', '09:40', '10:45'],
  [1, 0, '英语精读', '11:00', '12:15'], [1, 1, '复盘笔记', '11:40', '12:50'],
  [2, 0, 'SQL 查询练习', '08:45', '09:50'], [2, 1, '操作系统', '09:05', '10:05'],
  [2, 2, '算法复习', '08:30', '09:25'], [2, 0, '事务隔离级别', '10:15', null],
  [2, 1, '页表与 TLB', '10:20', '10:55'], [2, 1, '内存管理笔记', '10:45', '11:40'],
  [2, 2, '图论 · 最短路径', '10:00', '11:20'], [2, 2, '', '11:35', '12:00'],
  [2, 0, '练习题复盘', '12:45', '14:00'], [3, 0, '网络协议', '09:00', '10:20'],
  [3, 1, '算法练习', '09:40', '11:00'], [3, 2, '阅读笔记', '08:25', '09:30'],
  [3, 2, '同步与互斥', '12:00', '13:15'], [4, 0, '操作系统', '10:00', '11:10'],
  [4, 1, '题库复习', '08:50', '10:15'], [4, 2, '概率论', '10:35', '11:55'],
  [4, 0, '复习清单', '12:10', '13:00'], [5, 0, '周末整理', '10:00', '11:30'],
  [5, 2, '数据库', '09:00', '10:15'], [6, 1, '一周回顾', '10:00', '11:00'],
  [1, 2, '跨日阅读', '23:35', '00:30'],
]

export const sampleEntries: Entry[] = rows.map(([day, member, title, from, until], i) => {
  const date = dateKey(stamp(monday) + day * dayMs)
  const start = stamp(date, from)
  let end = until ? stamp(date, until) : null
  if (end !== null && end <= start) end += dayMs
  return { id: 'sample-' + i, memberId: members[member]!.id, title, start, end }
})
