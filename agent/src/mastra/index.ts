import { Mastra } from '@mastra/core'
import { registerApiRoute } from '@mastra/core/server'
import { SandboxDeployer } from '@mastra/deployer-sandbox'
import { E2BSandbox } from '@mastra/e2b'
import { xiaomanAgent } from './agents/xiaoman-agent.ts'
import { xiaomanController } from './controller.ts'
import { saveSnapshot } from './ledger-snapshot.ts'

const sandbox = new E2BSandbox({
  id: 'xiaoman-preview',
  template: 'base',
  timeout: 3_600_000,
})

const sandboxDeployer = process.env.E2B_API_KEY
  ? new SandboxDeployer({ sandbox })
  : undefined

await xiaomanController.init()

// 网页在每轮对话前上传一次「账本快照」（只有聚合数字）。
// 路由位于 /api 前缀之外，HTTPS 代理会把它和智能体 API 一起同源转发。
const snapshotRoute = registerApiRoute('/ledger-snapshot', {
  method: 'POST',
  handler: async (c) => {
    try {
      const body = await c.req.json()
      const snapshot = saveSnapshot(body?.sessionId, body?.snapshot)
      return c.json({ ok: true, month: snapshot.month, count: snapshot.count })
    } catch (err) {
      return c.json({ ok: false, message: err instanceof Error ? err.message : 'invalid snapshot' }, 400)
    }
  },
})

export const mastra = new Mastra({
  agents: { xiaomanAgent },
  agentControllers: { xiaoman: xiaomanController },
  server: { apiRoutes: [snapshotRoute] },
  ...(sandboxDeployer ? { deployer: sandboxDeployer } : {}),
})
