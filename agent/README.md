# 小满记账 · 智能体服务（Mastra）

这里是从网页版独立出来的智能体后端源码。网页的「问小满」对话、语音记账整理、图表/明细工具、预算草稿和长期记忆都由这个服务提供。

## 本地运行

```bash
cd agent
npm install
cp .env.example .env
# 编辑 .env，填入 MODEL_URL / MODEL_ID / MODEL_API_KEY
npm run dev
```

服务默认在 `http://localhost:4111`。Windows 可直接双击 `start-agent.cmd`。

- `.env` 含模型密钥，**故意不提交仓库**；仓库里只有 `.env.example` 模板。
- `npm run typecheck` 做类型检查；`npm run verify:real` 用真实模型验证连通性。

## 接口

- `POST /api/agent-controller/xiaoman/sessions` 及同前缀的 stream/messages/mode/tool-approval/abort
- `POST /ledger-snapshot` 接收网页上传的账本快照（仅聚合数字；用户授权后才含逐笔明细）
- `GET /api/memory/threads/:id/messages` 会话记忆

## 与网页的关系

本仓库根目录是静态网页。本地 HTTPS 代理（原项目的 `web-https/server.mjs`）把 `/api/*` 和 `/ledger-snapshot` 同源转发到 4111，页面因此能用智能体。

GitHub Pages 只托管静态文件，没有 `/api` 后端，所以线上页面会自动降级为「本地模式」。要让线上版也用智能体，需要把这个服务部署到公网 HTTPS 地址、配置 CORS，并把网页 `harness.js` 中的 `API_ROOT` 与 `SNAPSHOT_URL` 改为该服务的绝对地址。
