import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { getSnapshot, type LedgerDetail } from '../ledger-snapshot.ts'
import { chartSchema, type ChartSpec } from './analysis-tools.ts'

const round2 = (n: number) => Math.round(n * 100) / 100
const money = (n: number) => `¥${round2(n).toFixed(2)}`

const detailItemSchema = z.object({
  date: z.string(),
  name: z.string(),
  category: z.string(),
  amount: z.number(),
  direction: z.enum(['expense', 'income']),
  meta: z.string().optional(),
})

const summaryItemSchema = z.object({
  name: z.string(),
  count: z.number(),
  amount: z.number(),
  months: z.array(z.string()).optional(),
})

function readDetails(sessionId?: string): { details: LedgerDetail[]; error?: string } {
  const snapshot = getSnapshot(sessionId)
  if (!snapshot) return { details: [], error: '网页还没有上传账本快照。' }
  if (!snapshot.detailAccess || !snapshot.details.length) {
    return { details: [], error: '用户没有开启「详细账单授权」，工具只能读取聚合快照。请在「我的 → 详细账单授权」里开启。' }
  }
  return { details: snapshot.details }
}

function toItem(d: LedgerDetail) {
  return {
    date: d.date,
    name: d.name,
    category: d.category,
    amount: round2(Math.abs(d.amount)),
    direction: (d.amount > 0 ? 'income' : 'expense') as 'income' | 'expense',
    meta: d.meta || undefined,
  }
}

/** 按关键词、分类、收支方向和金额区间查逐笔账单。 */
export const searchTransactions = createTool({
  id: 'search_transactions',
  description:
    '查询逐笔账单明细。用户问“哪几笔餐饮”“某天花了多少”“有没有超过 500 的支出”“某笔商户”时调用。' +
    '不传条件时返回最近若干笔。sessionId 可省略。',
  inputSchema: z.object({
    query: z.string().max(40).optional().describe('商户/备注/分类关键词'),
    category: z.string().max(12).optional(),
    direction: z.enum(['expense', 'income']).optional(),
    minAmount: z.number().min(0).optional(),
    maxAmount: z.number().min(0).optional(),
    limit: z.number().int().min(1).max(50).optional().describe('最多返回条数，默认 20'),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    kind: z.literal('transactions').optional(),
    items: z.array(detailItemSchema).optional(),
    count: z.number().optional(),
    totalExpense: z.number().optional(),
    totalIncome: z.number().optional(),
    message: z.string(),
  }),
  execute: async ({ query, category, direction, minAmount, maxAmount, limit, sessionId }) => {
    const { details, error } = readDetails(sessionId)
    if (error) return { ok: false, message: error }
    const q = (query || '').trim().toLowerCase()
    const items = details
      .filter((d) => {
        if (q && !`${d.name} ${d.category} ${d.meta || ''}`.toLowerCase().includes(q)) return false
        if (category && d.category !== category) return false
        const dir = d.amount > 0 ? 'income' : 'expense'
        if (direction && dir !== direction) return false
        const abs = Math.abs(d.amount)
        if (minAmount != null && abs < minAmount) return false
        if (maxAmount != null && abs > maxAmount) return false
        return true
      })
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, limit || 20)
      .map(toItem)
    const totalExpense = items.filter((i) => i.direction === 'expense').reduce((s, i) => s + i.amount, 0)
    const totalIncome = items.filter((i) => i.direction === 'income').reduce((s, i) => s + i.amount, 0)
    return {
      ok: true,
      kind: 'transactions' as const,
      items,
      count: items.length,
      totalExpense: round2(totalExpense),
      totalIncome: round2(totalIncome),
      message: items.length
        ? `找到 ${items.length} 笔，支出合计 ${money(totalExpense)}，收入合计 ${money(totalIncome)}。`
        : '没有符合条件的账单。',
    }
  },
})

/** 找金额最大的几笔支出，并附柱状图。 */
export const topExpenses = createTool({
  id: 'top_expenses',
  description: '查询金额最大的几笔支出，用户问“花得最多的一笔/前几笔”时调用。',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(20).optional(),
    category: z.string().max(12).optional(),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    kind: z.literal('transactions').optional(),
    items: z.array(detailItemSchema).optional(),
    chart: chartSchema.optional(),
    message: z.string(),
  }),
  execute: async ({ limit, category, sessionId }) => {
    const { details, error } = readDetails(sessionId)
    if (error) return { ok: false, message: error }
    const n = limit || 5
    const items = details
      .filter((d) => d.amount < 0 && (!category || d.category === category))
      .sort((a, b) => a.amount - b.amount)
      .slice(0, n)
      .map(toItem)
    if (!items.length) return { ok: false, message: '没有符合条件的支出明细。' }
    const chart: ChartSpec = {
      type: 'bar',
      title: '金额最大的支出',
      labels: items.map((i) => i.name.slice(0, 6)),
      values: items.map((i) => i.amount),
      unit: 'CNY',
    }
    return { ok: true, kind: 'transactions' as const, items, chart, message: `已列出金额最大的 ${items.length} 笔支出。` }
  },
})

/** 按商户/名称聚合，找常去的地方。 */
export const merchantSummary = createTool({
  id: 'merchant_summary',
  description: '按商户或账单名称汇总笔数与金额，用户问“最常在哪花/哪些店花得多”时调用。',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(20).optional(),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    kind: z.literal('summary').optional(),
    items: z.array(summaryItemSchema).optional(),
    chart: chartSchema.optional(),
    message: z.string(),
  }),
  execute: async ({ limit, sessionId }) => {
    const { details, error } = readDetails(sessionId)
    if (error) return { ok: false, message: error }
    const map = new Map<string, { count: number; amount: number }>()
    details
      .filter((d) => d.amount < 0)
      .forEach((d) => {
        const cur = map.get(d.name) || { count: 0, amount: 0 }
        cur.count += 1
        cur.amount += Math.abs(d.amount)
        map.set(d.name, cur)
      })
    const items = [...map.entries()]
      .map(([name, v]) => ({ name, count: v.count, amount: round2(v.amount) }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, limit || 8)
    if (!items.length) return { ok: false, message: '没有可用于汇总的支出明细。' }
    const chart: ChartSpec = {
      type: 'bar',
      title: '商户支出排行',
      labels: items.map((i) => i.name.slice(0, 6)),
      values: items.map((i) => i.amount),
      unit: 'CNY',
    }
    return { ok: true, kind: 'summary' as const, items, chart, message: `已汇总 ${items.length} 个商户/名称。` }
  },
})

/** 同一天、同金额、同名称的疑似重复账单。 */
export const duplicateCheck = createTool({
  id: 'duplicate_check',
  description: '检查疑似重复记账（同日、同名、同金额），用户问“有没有重复/记重了”时调用。',
  inputSchema: z.object({ sessionId: z.string().optional() }),
  outputSchema: z.object({
    ok: z.boolean(),
    kind: z.literal('transactions').optional(),
    items: z.array(detailItemSchema).optional(),
    message: z.string(),
  }),
  execute: async ({ sessionId }) => {
    const { details, error } = readDetails(sessionId)
    if (error) return { ok: false, message: error }
    const groups = new Map<string, LedgerDetail[]>()
    details.forEach((d) => {
      const key = `${d.date}|${d.name}|${round2(Math.abs(d.amount))}`
      const list = groups.get(key) || []
      list.push(d)
      groups.set(key, list)
    })
    const items = [...groups.values()]
      .filter((list) => list.length > 1)
      .flat()
      .sort((a, b) => b.date.localeCompare(a.date))
      .map(toItem)
    return {
      ok: true,
      kind: 'transactions' as const,
      items,
      message: items.length ? `发现 ${items.length} 笔疑似重复账单，请逐笔核对。` : '没有发现同日同名同金额的重复账单。',
    }
  },
})

/** 从明细里推断周期性支出。 */
export const recurringCandidates = createTool({
  id: 'recurring_candidates',
  description: '从逐笔账单里找名称与金额相近、跨月份出现的周期性支出。用户问“固定支出/每月都要交什么”时调用。',
  inputSchema: z.object({ sessionId: z.string().optional() }),
  outputSchema: z.object({
    ok: z.boolean(),
    kind: z.literal('summary').optional(),
    items: z.array(summaryItemSchema).optional(),
    chart: chartSchema.optional(),
    message: z.string(),
  }),
  execute: async ({ sessionId }) => {
    const { details, error } = readDetails(sessionId)
    if (error) return { ok: false, message: error }
    const map = new Map<string, { count: number; amount: number; months: Set<string> }>()
    details
      .filter((d) => d.amount < 0)
      .forEach((d) => {
        const amount = Math.abs(d.amount)
        const bucket = Math.round(amount / 10) * 10
        const key = `${d.name}|${bucket}`
        const cur = map.get(key) || { count: 0, amount: 0, months: new Set<string>() }
        cur.count += 1
        cur.amount += amount
        cur.months.add(d.date.slice(0, 7))
        map.set(key, cur)
      })
    const items = [...map.entries()]
      .filter(([, v]) => v.count >= 2 && v.months.size >= 2)
      .map(([key, v]) => ({
        name: key.split('|')[0],
        count: v.count,
        amount: round2(v.amount / v.count),
        months: [...v.months].sort(),
      }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 10)
    if (!items.length) return { ok: false, message: '明细里还没有跨月重复出现的固定支出。' }
    const chart: ChartSpec = {
      type: 'bar',
      title: '疑似周期支出',
      labels: items.map((i) => i.name.slice(0, 6)),
      values: items.map((i) => i.amount),
      unit: 'CNY',
    }
    return { ok: true, kind: 'summary' as const, items, chart, message: `找到 ${items.length} 组疑似周期支出。` }
  },
})
