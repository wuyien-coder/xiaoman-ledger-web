import { SandboxDeployer } from '@mastra/deployer-sandbox'
import { E2BSandbox } from '@mastra/e2b'

const sandbox = new E2BSandbox({
  id: 'xiaoman-preview',
  template: 'base',
  timeout: 3_600_000,
})

const deployer = new SandboxDeployer({ sandbox })

const checks = [
  ['E2BSandbox 可实例化', sandbox instanceof E2BSandbox],
  ['SandboxDeployer 可实例化', deployer instanceof SandboxDeployer],
  ['deployer 挂载同一个 sandbox', deployer.sandbox === sandbox],
  ['deployOnBuild 为真（build 后自动部署）', deployer.deployOnBuild === true],
  ['服务端默认端口 4111', deployer.port === 4111],
]

let passed = 0
for (const [name, ok] of checks) {
  console.log(`${ok ? '通过' : '失败'}：${name}`)
  if (ok) passed++
}

console.log(`\n沙箱配置检查：${passed}/${checks.length} 通过`)
console.log('说明：此项只验证配置对象可构造，未连接 E2B 云端（需要 E2B_API_KEY）。')
process.exitCode = passed === checks.length ? 0 : 1
