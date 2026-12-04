import { AgentController } from '@mastra/core/agent-controller'
import { InMemoryStore } from '@mastra/core/storage'
import { Memory } from '@mastra/memory'
import { xiaomanAgent } from './agents/xiaoman-agent.ts'
import { proposeTransaction } from './tools/propose-transaction-tool.ts'
import {
  analyzeTrend,
  buildChart,
  checkBudget,
  comparePeriods,
  detectAnomalies,
  proposeBudget,
} from './tools/analysis-tools.ts'
import {
  duplicateCheck,
  merchantSummary,
  recurringCandidates,
  searchTransactions,
  topExpenses,
} from './tools/detail-tools.ts'

// 分析类工具只读网页上传的聚合快照；propose_budget 只生成草稿，由用户确认后写入本地。
const analysisTools = {
  build_chart: buildChart,
  analyze_trend: analyzeTrend,
  check_budget: checkBudget,
  detect_anomalies: detectAnomalies,
  compare_periods: comparePeriods,
  propose_budget: proposeBudget,
  search_transactions: searchTransactions,
  top_expenses: topExpenses,
  merchant_summary: merchantSummary,
  duplicate_check: duplicateCheck,
  recurring_candidates: recurringCandidates,
}

const storage = new InMemoryStore({ id: 'xiaoman-harness' })

/**
 * 小满的 Harness（Mastra 标准 AgentController）。
 *
 * 网页通过内置 HTTP 路由接入：
 *   POST /api/agent-controller/xiaoman/sessions
 *   GET  /api/agent-controller/xiaoman/sessions/:id/stream   (SSE)
 *   POST /api/agent-controller/xiaoman/sessions/:id/messages
 *   POST /api/agent-controller/xiaoman/sessions/:id/mode
 *   POST /api/agent-controller/xiaoman/sessions/:id/tool-approval
 *
 * 线程、消息、模式选择都由 Harness 持久化；模式共享同一条对话线程，
 * 前端只负责把事件流翻译成界面（消息增量、工具卡片、审批、用量）。
 */
export const xiaomanController = new AgentController({
  id: 'xiaoman',
  agent: xiaomanAgent,
  storage,
  memory: new Memory({ storage, options: { lastMessages: 30 } }),
  maxSteps: 8,
  // 账本工具只读汇总或生成待确认草稿，没有副作用，因此走 YOLO 审批链，不再逐次弹审批。
  initialState: { yolo: true },
  modes: [
    {
      id: 'ask',
      name: '问答',
      description: '根据账本汇总回答收支问题',
      metadata: { default: true, icon: '💬' },
      instructions: [
        '当前是「问答」模式：回答简洁、口语化，先给结论再给依据。',
        '用户消息里带「账本数据」段时，一律以该汇总为准，不要调用 get_month_summary。',
        '用户问趋势、预算、环比、异常，或要求“画个图/看看图”时，调用对应分析工具；工具返回的 chart 会由网页渲染成图表。',
        '用户问具体某笔、某个商户、某天花了多少、金额最大/最小、有没有记重、固定支出等明细问题时，调用 search_transactions / top_expenses / merchant_summary / duplicate_check / recurring_candidates。若返回“未授权”就按聚合数据回答并提示开启详细账单授权。',
        '调用工具后仍要用一句话解释图表结论，不要只丢工具结果。',
        '回答控制在 160 字以内，不要罗列所有明细。',
      ].join('\n'),
      additionalTools: analysisTools,
    },
    {
      id: 'analyze',
      name: '分析',
      description: '拆解消费结构、变化与可执行建议',
      metadata: { icon: '📊' },
      instructions: [
        '当前是「分析」模式：把「账本数据」当成唯一事实来源，做结构化分析。',
        '输出固定三段，用 Markdown 小标题：「结论」「依据」「建议」。',
        '「依据」引用具体分类金额与占比，不要编造明细或商户；「建议」给 1-3 条可执行动作，能落到预算或分类上。',
        '分析时至少调用一个合适的工具：趋势用 analyze_trend，预算用 check_budget，环比用 compare_periods，异常用 detect_anomalies，用户要图用 build_chart；涉及具体账单时用明细查询工具。',
        '工具返回的 chart 会自动渲染成图文卡片，正文里只做解读，不要重复整段数字。',
        '总长度不超过 260 字，不要调用 get_month_summary（那是演示数据）。',
      ].join('\n'),
      additionalTools: analysisTools,
    },
    {
      id: 'bookkeep',
      name: '记账',
      description: '把一句话整理成待确认账单',
      metadata: { icon: '🎙️' },
      instructions: [
        '当前是「语音记账」模式：把用户口述的内容整理成账单。',
        '必须调用 propose_transaction 生成草稿，不要直接用文字编造结果。',
        '金额、方向、分类、备注、日期都要填；用户没提日期就用今天。分类只能是工具枚举里的值。',
        '缺少金额或无法判断收支方向时，先提一个简短的问题，不要猜。',
        '工具调用成功后，用一句话复述你记下的内容（例如“记一笔餐饮支出 38 元，备注午餐”），并提醒用户在卡片上确认。',
      ].join('\n'),
      additionalTools: { propose_transaction: proposeTransaction },
    },
  ],
})
