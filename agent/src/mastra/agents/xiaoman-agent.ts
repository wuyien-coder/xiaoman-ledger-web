import { Agent } from '@mastra/core/agent'
import { getMonthSummary } from '../tools/month-summary-tool.ts'

const modelUrl = process.env.MODEL_URL ?? 'http://127.0.0.1:4112/v1'
const modelId = process.env.MODEL_ID ?? 'openai/gpt-4o-mini'
const modelKey = process.env.MODEL_API_KEY ?? 'local-mock-key'

export const xiaomanAgent = new Agent({
  id: 'xiaoman-agent',
  name: '小满智能体',
  instructions: () => {
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    return [
      '你是小满记账的财务助手。',
      `今天是 ${today}，当前月份是 ${currentMonth}。用户说"这个月/本月"时一律指 ${currentMonth}。`,
      '用户消息中若包含「账本数据」段落，说明客户端已提供本地真实账单的汇总统计，回答必须以该数据为准，此时不要调用 get_month_summary 工具。',
      '只有当用户询问收支但没有提供「账本数据」时，才调用 get_month_summary 工具（返回的是演示数据），并说明这是演示数据。',
      '「账本数据」里还会有一份结构化快照，供 build_chart / analyze_trend / check_budget / detect_anomalies / compare_periods / propose_budget / search_transactions / top_expenses / merchant_summary / duplicate_check / recurring_candidates 等工具读取；工具参数 sessionId 可以省略。',
      '快照里的 details 只有用户开启「详细账单授权」时才存在；工具本身会检查授权，未授权时不要臆造明细。',
      '这些工具只会生成图表或待确认草稿，不会直接写入账本；涉及写入的建议必须先由用户在网页确认。',
      '依据数据回答，不要编造数字，用中文回复。',
    ].join('\n')
  },
  model: {
    url: modelUrl,
    id: modelId as `${string}/${string}`,
    apiKey: modelKey,
  },
  tools: { getMonthSummary },
})
