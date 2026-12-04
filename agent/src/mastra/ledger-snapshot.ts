/**
 * 网页端上传的「账本快照」暂存区。
 *
 * 默认包含客户端本地计算的聚合数字；用户在网页开启「详细账单授权」后，
 * 才会附带最近 500 笔逐笔明细（仅当前会话，服务端内存暂存，不含音频）。
 * 工具从这里读取结构化数据，避免让模型从自然语言里猜数字。
 * 单机本地体验足够；服务重启后清空。
 */
export type DailyPoint = { date: string; expense: number }
export type CategoryPoint = { name: string; amount: number }
export type RecurringRule = { name: string; amount: number; category: string; cycle: string }
export type LedgerDetail = { date: string; name: string; category: string; amount: number; meta?: string }

export type LedgerSnapshot = {
  month: string
  updatedAt: number
  income: number
  expense: number
  balance: number
  count: number
  daily: DailyPoint[]
  categories: CategoryPoint[]
  budget: number | null
  categoryBudgets: Record<string, number>
  previous: { month: string; income: number; expense: number } | null
  recurring: RecurringRule[]
  details: LedgerDetail[]
  detailAccess: boolean
}

const store = new Map<string, LedgerSnapshot>()
let latestId = ''

const num = (v: unknown, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function normalizeSnapshot(input: any): LedgerSnapshot {
  const month = /^\d{4}-\d{2}$/.test(String(input?.month || '')) ? String(input.month) : ''
  return {
    month,
    updatedAt: Date.now(),
    income: num(input?.income),
    expense: num(input?.expense),
    balance: num(input?.balance),
    count: Math.max(0, Math.floor(num(input?.count))),
    daily: (Array.isArray(input?.daily) ? input.daily : [])
      .slice(0, 62)
      .map((d: any) => ({ date: String(d?.date || ''), expense: num(d?.expense) }))
      .filter((d: DailyPoint) => /^\d{4}-\d{2}-\d{2}$/.test(d.date)),
    categories: (Array.isArray(input?.categories) ? input.categories : [])
      .slice(0, 20)
      .map((c: any) => ({ name: String(c?.name || '其他'), amount: num(c?.amount) }))
      .filter((c: CategoryPoint) => c.amount > 0),
    budget: input?.budget === null || input?.budget === undefined || input?.budget === '' ? null : num(input.budget),
    categoryBudgets: Object.fromEntries(
      Object.entries(input?.categoryBudgets && typeof input.categoryBudgets === 'object' ? input.categoryBudgets : {})
        .slice(0, 20)
        .map(([k, v]) => [String(k), num(v)]),
    ),
    previous: input?.previous
      ? {
          month: String(input.previous.month || ''),
          income: num(input.previous.income),
          expense: num(input.previous.expense),
        }
      : null,
    recurring: (Array.isArray(input?.recurring) ? input.recurring : [])
      .slice(0, 50)
      .map((r: any) => ({
        name: String(r?.name || '周期账单'),
        amount: num(r?.amount),
        category: String(r?.category || '其他'),
        cycle: String(r?.cycle || 'monthly'),
      })),
    detailAccess: input?.detailAccess === true,
    details: input?.detailAccess === true && Array.isArray(input?.details)
      ? input.details
          .slice(0, 500)
          .map((d: any) => ({
            date: String(d?.date || ''),
            name: String(d?.name || '未命名').slice(0, 40),
            category: String(d?.category || '其他').slice(0, 12),
            amount: num(d?.amount),
            meta: d?.meta ? String(d.meta).slice(0, 40) : undefined,
          }))
          .filter((d: LedgerDetail) => /^\d{4}-\d{2}-\d{2}$/.test(d.date) && Number.isFinite(d.amount))
      : [],
  }
}

export function saveSnapshot(sessionId: string, input: any): LedgerSnapshot {
  const snapshot = normalizeSnapshot(input)
  const id = String(sessionId || 'default')
  if (!snapshot.month) snapshot.month = new Date().toISOString().slice(0, 7)
  store.set(id, snapshot)
  latestId = id
  // 只保留最近 20 个会话，避免本地服务长时间运行后无限增长。
  if (store.size > 20) {
    const oldest = store.keys().next().value
    if (oldest) store.delete(oldest)
  }
  return snapshot
}

export function getSnapshot(sessionId?: string): LedgerSnapshot | null {
  if (sessionId && store.has(sessionId)) return store.get(sessionId) || null
  if (latestId && store.has(latestId)) return store.get(latestId) || null
  return null
}

export function clearSnapshots() {
  store.clear()
  latestId = ''
}
