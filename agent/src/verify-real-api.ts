import fs from 'node:fs'
import { Agent } from '@mastra/core/agent'
import { getMonthSummary } from './mastra/tools/month-summary-tool.ts'

function loadEnvFile(path = '.env') {
  if (!fs.existsSync(path)) return
  for (const raw of fs.readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    if (!process.env[key]) process.env[key] = value
  }
}

loadEnvFile()

const url = process.env.MODEL_URL
const id = process.env.MODEL_ID
const apiKey = process.env.MODEL_API_KEY

if (!url || !id || !apiKey) {
  console.error('缺少配置：请在 mastra-poc/.env 中设置 MODEL_URL、MODEL_ID、MODEL_API_KEY')
  console.error('可参考 .env.example')
  process.exit(1)
}

const agent = new Agent({
  id: 'xiaoman-agent',
  name: '小满智能体',
  instructions: [
    '你是小满记账的财务助手。',
    '当用户询问某月收支汇总时，你必须调用 get_month_summary 工具获取真实数据，再依据工具返回的数值用中文回答。',
    '不要编造工具返回之外的数字。',
  ].join('\n'),
  model: {
    url,
    id: id as `${string}/${string}`,
    apiKey,
  },
  tools: { getMonthSummary },
})

async function main() {
  console.log('模型端点:', url)
  console.log('模型 ID:', id)
  console.log('密钥状态: 已配置\n')

  const started = Date.now()
  const response = await agent.generate('请调用工具查询 2026-12 月的收支汇总，并把收入、支出、结余和账单数告诉我。', {
    memory: { thread: 'real-api-verify', resource: 'verify-user' },
  })
  const elapsed = Date.now() - started

  console.log('\n--- 模型回复 ---')
  console.log(response.text)
  console.log('\n--- 验证数据 ---')
  console.log('耗时:', elapsed, 'ms')
  console.log('工具调用记录数:', response.toolCalls?.length ?? 0)
  console.log('文本长度:', response.text?.length ?? 0)

  const ok = Boolean(response.text && response.text.length > 0)
  console.log(ok ? '结论：真实模型 API 调用成功' : '结论：未获得有效回复')
  process.exitCode = ok ? 0 : 1
}

main().catch((error) => {
  console.error('调用失败:', error?.message ?? error)
  process.exitCode = 1
})
