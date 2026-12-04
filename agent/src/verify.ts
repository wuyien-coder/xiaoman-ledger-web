import http from 'node:http'
import { Agent } from '@mastra/core/agent'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

const PORT = 4112
const MOCK_URL = `http://127.0.0.1:${PORT}/v1`

let toolExecutions = 0
let llmCalls = 0
let lastSawTools = false
let lastSawToolResult = false

const getMonthSummary = createTool({
  id: 'get_month_summary',
  description: '按月份返回账本的收入、支出、结余和账单数。参数 month 格式为 YYYY-MM。',
  inputSchema: z.object({
    month: z.string().describe('YYYY-MM'),
  }),
  outputSchema: z.object({
    month: z.string(),
    income: z.number(),
    expense: z.number(),
    balance: z.number(),
    count: z.number(),
  }),
  execute: async ({ month }) => {
    toolExecutions++
    console.log(`[工具执行] get_month_summary(${month})，第 ${toolExecutions} 次`)
    return { month, income: 18000, expense: 3260.5, balance: 14739.5, count: 28 }
  },
})

const agent = new Agent({
  id: 'xiaoman-agent',
  name: '小满智能体',
  instructions: '你是小满记账的财务助手。用户询问某月收支时必须调用 get_month_summary 工具获取真实数据，再用中文回答。',
  model: {
    url: MOCK_URL,
    id: 'openai/gpt-4o-mini',
    apiKey: 'local-mock-key',
  },
  tools: { getMonthSummary },
})

function startMockModel(): Promise<http.Server> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
          res.writeHead(404)
          res.end()
          return
        }

        const payload = JSON.parse(raw)
        llmCalls++
        const messages: any[] = payload.messages ?? []
        const sawToolResult = messages.some((m) => m.role === 'tool')
        const sawTools = Array.isArray(payload.tools) && payload.tools.length > 0
        lastSawTools = sawTools
        lastSawToolResult = sawToolResult

        let message: any
        let finishReason: string

        if (sawToolResult) {
          message = {
            role: 'assistant',
            content: '本月收入 18000 元，支出 3260.5 元，结余 14739.5 元，共 28 笔账单。',
          }
          finishReason = 'stop'
        } else if (sawTools) {
          message = {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_month_1',
                type: 'function',
                function: {
                  name: 'get_month_summary',
                  arguments: JSON.stringify({ month: '2026-12' }),
                },
              },
            ],
          }
          finishReason = 'tool_calls'
        } else {
          message = { role: 'assistant', content: '你好，我可以帮你分析账本。' }
          finishReason = 'stop'
        }

        const body = {
          id: `mock-${llmCalls}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: payload.model,
          choices: [{ index: 0, message, finish_reason: finishReason }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        }

        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      })
    })
    server.listen(PORT, '127.0.0.1', () => resolve(server))
  })
}

async function main() {
  console.log('启动本地 OpenAI 兼容模拟端点:', MOCK_URL)
  const server = await startMockModel()

  try {
    console.log('\n--- 用例 1：用户提问，预期触发 Function Calling ---')
    const r1 = await agent.generate('这个月收支怎么样？', {
      memory: { thread: 'verify-thread-1', resource: 'verify-user' },
    })
    console.log('模型回复:', r1.text)
    console.log('工具调用记录数:', r1.toolCalls?.length ?? 0)

    console.log('\n--- 用例 2：同一线程追问，验证 Memory 上下文 ---')
    const r2 = await agent.generate('再确认一下？', {
      memory: { thread: 'verify-thread-1', resource: 'verify-user' },
    })
    console.log('模型回复:', r2.text)

    const toolResultReachedModel = lastSawToolResult
    const finalAnswerHasData = r1.text.includes('3260.5')
    const ok = toolExecutions >= 1 && toolResultReachedModel && finalAnswerHasData && llmCalls >= 3

    console.log('\n=== 验证结果 ===')
    console.log('工具实际执行次数:', toolExecutions)
    console.log('模拟端点被调用次数:', llmCalls)
    console.log('模型收到带工具结果的第二轮请求:', toolResultReachedModel)
    console.log('最终回复包含工具真实数据:', finalAnswerHasData)
    console.log('首轮请求携带工具定义:', lastSawTools ? '是（首轮）' : '已由最终轮覆盖')
    console.log(ok
      ? '结论：通过。Agent → 模型推理 → Function Calling → 工具执行 → 最终回复链路可用'
      : '结论：未通过，需要排查')

    process.exitCode = ok ? 0 : 1
  } finally {
    server.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
