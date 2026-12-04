import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { getSnapshot } from '../ledger-snapshot.ts'

const round2 = (n: number) => Math.round(n * 100) / 100
const money = (n: number) => `¥${round2(n).toFixed(2)}`
const pct = (a: number, b: number) => (b > 0 ? round2((a / b) * 100) : 0)

export const chartSchema = z.object({
  type: z.enum(['pie', 'bar', 'line', 'progress']),
  title: z.string(),
  labels: z.array(z.string()),
  values: z.array(z.number()),
  unit: z.string().optional(),
  limits: z.array(z.number()).optional(),
  highlightIndices: z.array(z.number()).optional(),
  note: z.string().optional(),
})

export type ChartSpec = z.infer<typeof chartSchema>

function withSnapshot(sessionId?: string) {
  const snapshot = getSnapshot(sessionId)
  if (!snapshot) {
    return {
      error: {
        ok: false as const,
        message: '网页还没有上传账本快照。请先打开小满记账网页并让页面连接智能体。',
      },
    }
  }
  return { snapshot }
}

function categoryChart(snapshot: NonNullable<ReturnType<typeof getSnapshot>>): ChartSpec {
  const items = [...snapshot.categories].sort((a, b) => b.amount - a.amount).slice(0, 8)
  return {
    type: 'pie',
    title: `${snapshot.month} 支出分类`,
    labels: items.map((i) => i.name),
    values: items.map((i) => round2(i.amount)),
    unit: 'CNY',
    note: items.length ? `合计 ${money(items.reduce((s, i) => s + i.amount, 0))}` : '本月暂无支出分类',
  }
}

function dailyChart(snapshot: NonNullable<ReturnType<typeof getSnapshot>>, days = 14): ChartSpec {
  const items = [...snapshot.daily].sort((a, b) => a.date.localeCompare(b.date)).slice(-days)
  return {
    type: 'line',
    title: `每日支出趋势（最近 ${items.length} 天）`,
    labels: items.map((i) => i.date.slice(5)),
    values: items.map((i) => round2(i.expense)),
    unit: 'CNY',
  }
}

/** 显式画图工具：模型调用后网页会把 chart 渲染成图文卡片。 */
export const buildChart = createTool({
  id: 'build_chart',
  description:
    '根据网页上传的账本快照生成图表。用户说“画个图/看看趋势/分类占比/预算对比”时调用。' +
    'sessionId 可以省略，默认使用网页最近一次上传的快照。',
  inputSchema: z.object({
    chart: z.enum(['category', 'daily', 'budget', 'compare']).describe('category=分类饼图，daily=每日趋势，budget=预算执行，compare=环比对比'),
    title: z.string().max(30).optional().describe('自定义图表标题'),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({ ok: z.boolean(), chart: chartSchema.optional(), message: z.string() }),
  execute: async ({ chart, title, sessionId }) => {
    const found = withSnapshot(sessionId)
    if (found.error) return found.error
    const s = found.snapshot
    let spec: ChartSpec
    if (chart === 'category') spec = categoryChart(s)
    else if (chart === 'daily') spec = dailyChart(s)
    else if (chart === 'budget') {
      spec = {
        type: 'bar',
        title: title || '预算执行',
        labels: s.budget !== null ? ['预算', '已花'] : Object.keys(s.categoryBudgets).slice(0, 8),
        values: s.budget !== null ? [round2(s.budget), round2(s.expense)] : Object.values(s.categoryBudgets).map(round2),
        unit: 'CNY',
        note: s.budget !== null ? `执行率 ${pct(s.expense, s.budget)}%` : '未设置总预算，展示分类预算',
      }
    } else {
      const p = s.previous
      spec = {
        type: 'bar',
        title: title || '本月与上月对比',
        labels: p ? ['上月支出', '本月支出', '上月收入', '本月收入'] : ['本月支出', '本月收入'],
        values: p
          ? [round2(p.expense), round2(s.expense), round2(p.income), round2(s.income)]
          : [round2(s.expense), round2(s.income)],
        unit: 'CNY',
        note: p ? `支出环比 ${p.expense > 0 ? round2(((s.expense - p.expense) / p.expense) * 100) : 0}%` : '没有上月数据',
      }
    }
    if (title) spec.title = title
    return { ok: true, chart: spec, message: '图表已生成，网页会直接展示。' }
  },
})

export const analyzeTrend = createTool({
  id: 'analyze_trend',
  description: '分析最近若干天的支出趋势，指出上升/下降与最高单日，并附带趋势图。',
  inputSchema: z.object({
    days: z.number().int().min(7).max(31).optional().describe('分析天数，默认 30'),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    findings: z.array(z.string()).optional(),
    chart: chartSchema.optional(),
    message: z.string(),
  }),
  execute: async ({ days, sessionId }) => {
    const found = withSnapshot(sessionId)
    if (found.error) return found.error
    const s = found.snapshot
    const window = Math.min(days || 30, 31)
    const points = [...s.daily].sort((a, b) => a.date.localeCompare(b.date)).slice(-window)
    if (!points.length) return { ok: false, message: '网页还没有上传每日支出数据。' }
    const values = points.map((p) => p.expense)
    const half = Math.max(1, Math.floor(values.length / 2))
    const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length)
    const early = avg(values.slice(0, half))
    const late = avg(values.slice(half))
    const maxIdx = values.indexOf(Math.max(...values))
    const findings = [
      `近 ${points.length} 天日均支出 ${money(avg(values))}。`,
      `后半段日均 ${money(late)}，前半段 ${money(early)}，${late >= early ? '上升' : '下降'} ${Math.abs(pct(late - early, early))}%。`,
      `最高单日 ${points[maxIdx].date} 支出 ${money(values[maxIdx])}。`,
    ]
    return { ok: true, findings, chart: dailyChart(s, Math.min(14, window)), message: '趋势分析完成。' }
  },
})

export const checkBudget = createTool({
  id: 'check_budget',
  description: '检查月总预算和分类预算执行情况，给出超支风险与图表。',
  inputSchema: z.object({ sessionId: z.string().optional() }),
  outputSchema: z.object({
    ok: z.boolean(),
    items: z.array(z.object({ name: z.string(), limit: z.number(), spent: z.number(), ratio: z.number() })).optional(),
    chart: chartSchema.optional(),
    advice: z.string().optional(),
    message: z.string(),
  }),
  execute: async ({ sessionId }) => {
    const found = withSnapshot(sessionId)
    if (found.error) return found.error
    const s = found.snapshot
    const items: { name: string; limit: number; spent: number; ratio: number }[] = []
    if (s.budget !== null && s.budget > 0) {
      items.push({ name: '总预算', limit: round2(s.budget), spent: round2(s.expense), ratio: pct(s.expense, s.budget) })
    }
    const spentByName = new Map(s.categories.map((c) => [c.name, c.amount]))
    for (const [name, limit] of Object.entries(s.categoryBudgets)) {
      if (limit > 0) items.push({ name, limit: round2(limit), spent: round2(spentByName.get(name) || 0), ratio: pct(spentByName.get(name) || 0, limit) })
    }
    if (!items.length) return { ok: false, message: '网页没有上传预算数据，请先在首页设置月预算。' }
    const over = items.filter((i) => i.ratio > 100)
    const near = items.filter((i) => i.ratio >= 80 && i.ratio <= 100)
    const advice = over.length
      ? `${over.map((i) => i.name).join('、')} 已超预算，建议先压一压非必要支出。`
      : near.length
        ? `${near.map((i) => i.name).join('、')} 已用掉八成以上，留意剩余额度。`
        : '预算执行平稳，保持当前节奏。'
    return {
      ok: true,
      items,
      chart: {
        type: 'bar',
        title: '预算执行率',
        labels: items.map((i) => i.name),
        values: items.map((i) => i.ratio),
        unit: '%',
        limits: items.map(() => 100),
        note: '100% 为预算线',
      } as ChartSpec,
      advice,
      message: '预算检查完成。',
    }
  },
})

export const detectAnomalies = createTool({
  id: 'detect_anomalies',
  description: '用本地每日汇总识别异常高额日，只读取聚合数字，不读取逐笔明细。',
  inputSchema: z.object({
    threshold: z.number().min(1).max(4).optional().describe('标准差倍数，默认 1.8'),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    findings: z.array(z.string()).optional(),
    chart: chartSchema.optional(),
    message: z.string(),
  }),
  execute: async ({ threshold, sessionId }) => {
    const found = withSnapshot(sessionId)
    if (found.error) return found.error
    const s = found.snapshot
    const points = [...s.daily].sort((a, b) => a.date.localeCompare(b.date)).slice(-31)
    if (points.length < 5) return { ok: false, message: '天数太少，暂时无法判断异常。' }
    const values = points.map((p) => p.expense)
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    const std = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length)
    const k = threshold || 1.8
    const hits = points
      .map((p, i) => ({ p, value: values[i] }))
      .filter(({ value }) => std > 0 && value > mean + k * std)
    const chart = dailyChart(s, Math.min(14, points.length))
    chart.highlightIndices = points
      .map((p, i) => (hits.some((h) => h.p.date === p.date) ? i : -1))
      .filter((i) => i >= 0)
    const findings = hits.length
      ? hits.slice(0, 5).map(({ p, value }) => `${p.date} 支出 ${money(value)}，高于日均 ${money(mean)}，值得看看。`)
      : [`没有发现明显异常高额日，日均 ${money(mean)}。`]
    return { ok: true, findings, chart, message: '异常检测完成。' }
  },
})

export const comparePeriods = createTool({
  id: 'compare_periods',
  description: '对比本月和上月的收入、支出与结余变化，并附对比图。',
  inputSchema: z.object({ sessionId: z.string().optional() }),
  outputSchema: z.object({
    ok: z.boolean(),
    findings: z.array(z.string()).optional(),
    chart: chartSchema.optional(),
    message: z.string(),
  }),
  execute: async ({ sessionId }) => {
    const found = withSnapshot(sessionId)
    if (found.error) return found.error
    const s = found.snapshot
    const p = s.previous
    if (!p) return { ok: false, message: '网页没有上传上月数据，暂时不能环比。' }
    const expenseDelta = p.expense > 0 ? round2(((s.expense - p.expense) / p.expense) * 100) : 0
    const incomeDelta = p.income > 0 ? round2(((s.income - p.income) / p.income) * 100) : 0
    const findings = [
      `本月支出 ${money(s.expense)}，上月 ${money(p.expense)}，环比 ${expenseDelta > 0 ? '+' : ''}${expenseDelta}%。`,
      `本月收入 ${money(s.income)}，环比 ${incomeDelta > 0 ? '+' : ''}${incomeDelta}%。`,
      `本月结余 ${money(s.balance)}。`,
    ]
    return {
      ok: true,
      findings,
      chart: {
        type: 'bar',
        title: `${p.month} → ${s.month}`,
        labels: ['上月支出', '本月支出', '上月收入', '本月收入'],
        values: [round2(p.expense), round2(s.expense), round2(p.income), round2(s.income)],
        unit: 'CNY',
      } as ChartSpec,
      message: '环比分析完成。',
    }
  },
})

export const proposeBudget = createTool({
  id: 'propose_budget',
  description:
    '把预算建议整理成待确认草稿，网页会显示“采纳预算”卡片，用户确认后才写入本地。' +
    'amount 省略时按最近支出给一个保守建议。',
  inputSchema: z.object({
    category: z.string().max(12).optional().describe('分类名；省略表示月总预算'),
    amount: z.number().positive().optional().describe('预算金额，正数'),
    month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    sessionId: z.string().optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    draft: z
      .object({
        type: z.literal('budget'),
        month: z.string(),
        category: z.string().optional(),
        amount: z.number(),
      })
      .optional(),
    message: z.string(),
  }),
  execute: async ({ category, amount, month, sessionId }) => {
    const found = withSnapshot(sessionId)
    if (found.error) return found.error
    const s = found.snapshot
    const spent = category ? s.categories.find((c) => c.name === category)?.amount || 0 : s.expense
    const baseline = s.previous?.expense && s.previous.expense > 0 ? s.previous.expense : spent
    const suggested = round2(Math.max(1, Math.ceil((amount || baseline * 0.9 || spent * 0.9) / 100) * 100))
    return {
      ok: true,
      draft: { type: 'budget', month: month || s.month, category, amount: suggested } as const,
      message: '预算草稿已生成，等待用户在网页确认。',
    }
  },
})
