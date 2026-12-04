/* 小满记账 · Harness 客户端
 *
 * 智能体交互走 Mastra Harness（AgentController）的标准 HTTP 面：
 *   POST /sessions                      取或建会话（线程随会话绑定）
 *   GET  /sessions/:id/stream           SSE 事件流：消息增量、工具卡片、用量、结束
 *   POST /sessions/:id/messages         发送一轮用户消息
 *   POST /sessions/:id/mode             切换模式（问答 / 分析 / 记账）
 *   POST /sessions/:id/tool-approval    工具审批
 *   POST /sessions/:id/abort            中断当前这一轮
 *
 * 页面只做「事件 → 界面」的翻译，会话、线程、模式、消息都由 Harness 保存。
 * 账本明细永远不离开浏览器，只把月度汇总拼在用户消息末尾。
 */
(function () {
  'use strict'

  const HOST = location.hostname || '127.0.0.1'
  // HTTPS（或 localhost）访问时走同源代理，避免混合内容并让手机麦克风可用；
  // 旧的 HTTP 局域网页面仍直连 4111，保持向后兼容。
  const SAME_ORIGIN = location.protocol === 'https:' || HOST === 'localhost' || HOST === '127.0.0.1'
  const API_ROOT = SAME_ORIGIN ? '/api' : `http://${HOST}:4111/api`
  const SNAPSHOT_URL = SAME_ORIGIN ? '/ledger-snapshot' : `http://${HOST}:4111/ledger-snapshot`
  const BASE = `${API_ROOT}/agent-controller/xiaoman`
  const MEMORY_BASE = `${API_ROOT}/memory`
  const AGENT_ID = 'xiaomanAgent'
  const RESOURCE_ID = 'xiaoman-web'

  const storage = {
    get sessionId() {
      let id = localStorage.getItem('xiaoman-harness-session')
      if (!id) {
        id = 'web-' + Math.random().toString(36).slice(2, 10)
        localStorage.setItem('xiaoman-harness-session', id)
      }
      return id
    },
    get threadId() {
      return localStorage.getItem('xiaoman-harness-thread') || ''
    },
    set threadId(id) {
      if (id) localStorage.setItem('xiaoman-harness-thread', id)
      else localStorage.removeItem('xiaoman-harness-thread')
    },
  }

  const state = {
    ready: false,
    connecting: null,
    streamAbort: null,
    connected: false,
    busy: false,
    mode: 'ask',
    threadId: '',
    threads: [],
    messages: [],
    voiceFlow: false,
    voiceReplyText: '',
    toolNames: {},
    draftWaiter: null,
    titleSeeded: new Set(),
  }

  const dom = {}

  /* ---------------- 基础请求 ---------------- */
  async function api(path, options = {}) {
    const res = await fetch(BASE + path, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status} ${text.slice(0, 120)}`)
    }
    if (res.status === 204) return null
    return res.json().catch(() => null)
  }

  function sessionPath(suffix = '') {
    return `/sessions/${encodeURIComponent(storage.sessionId)}${suffix}`
  }

  /** 每轮对话前同步一次聚合快照，供服务端工具读取；不阻塞对话。 */
  async function syncSnapshot() {
    if (!window.Ledger || typeof window.Ledger.snapshot !== 'function') return
    try {
      await fetch(SNAPSHOT_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: storage.sessionId, snapshot: window.Ledger.snapshot() }),
      })
    } catch (err) {
      console.warn('账本快照同步失败', err)
    }
  }

  /* ---------------- 会话 / 流 ---------------- */
  async function ensureSession() {
    if (state.ready) return
    if (state.connecting) return state.connecting
    state.connecting = (async () => {
      const body = { sessionId: storage.sessionId, resourceId: RESOURCE_ID }
      if (storage.threadId) body.threadId = storage.threadId
      const data = await api('/sessions', { method: 'POST', body: JSON.stringify(body) })
      state.threadId = (data && data.threadId) || storage.threadId
      storage.threadId = state.threadId
      state.ready = true
      setStatus('online', '已连接小满 · Harness')
      connectStream()
      void refreshThreads()
      void loadHistory()
    })()
    try {
      await state.connecting
    } finally {
      state.connecting = null
    }
  }

  function connectStream() {
    if (state.streamAbort) return
    const controller = new AbortController()
    state.streamAbort = controller
    const url = `${BASE}${sessionPath('/stream')}?displayState=false`

    ;(async () => {
      try {
        const res = await fetch(url, { signal: controller.signal })
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`)
        state.connected = true
        setStatus('online', '已连接小满 · Harness')
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let index
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const chunk = buffer.slice(0, index)
            buffer = buffer.slice(index + 2)
            for (const line of chunk.split('\n')) {
              if (!line.startsWith('data:')) continue
              try {
                handleEvent(JSON.parse(line.slice(5).trim()))
              } catch (err) {
                console.warn('bad event', err)
              }
            }
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return
      } finally {
        state.streamAbort = null
        state.connected = false
        setStatus('offline', '智能体未连接 · 本地模式')
        renderDiagnostics()
        if (state.ready) setTimeout(() => connectStream(), 4000)
      }
    })()
  }

  function setStatus(kind, text) {
    const box = dom.status
    if (box) {
      box.className = 'agent-status' + (kind === 'online' ? ' online' : kind === 'busy' ? ' busy' : '')
      const label = box.querySelector('span')
      if (label) label.textContent = text
    }
    const pill = document.getElementById('connPill')
    if (pill) {
      pill.textContent = kind === 'offline' ? '本地模式' : '智能体在线'
      pill.className = 'conn ' + (kind === 'offline' ? 'offline' : 'online')
    }
  }

  function setBusy(busy) {
    state.busy = busy
    if (dom.stop) dom.stop.hidden = !busy
    if (dom.send) dom.send.hidden = busy
    if (busy) setStatus('busy', '小满正在想…')
    else if (state.connected) setStatus('online', '已连接小满 · Harness')
  }

  /* ---------------- 事件 → 界面 ---------------- */
  function handleEvent(event) {
    switch (event.type) {
      case 'agent_start':
        startAssistant()
        setBusy(true)
        break
      case 'message_start':
        if (event.message && event.message.role === 'assistant') startAssistant()
        break
      case 'message_update':
        if (event.event && event.event.type === 'text-delta') appendText(event.event.delta)
        break
      case 'message_end':
        finishAssistant()
        break
      case 'tool_start':
        toolStart(event)
        break
      case 'tool_end':
        toolEnd(event)
        break
      case 'tool_approval_required':
        renderApproval(event)
        break
      case 'error':
        showError((event.error && (event.error.message || event.error)) || '模型返回了一个错误')
        setBusy(false)
        break
      case 'agent_end':
        if (state.draftWaiter) {
          const resolve = state.draftWaiter
          state.draftWaiter = null
          resolve(null)
        }
        finishAssistant()
        setBusy(false)
        break
      case 'thread_created':
        void refreshThreads()
        break
      default:
        break
    }
  }

  function currentBubble() {
    return dom.messages ? dom.messages.querySelector('.msg.assistant.streaming .bubble') : null
  }

  function startAssistant() {
    if (!dom.messages) return
    const existing = currentBubble()
    if (existing) return
    const empty = document.getElementById('agentEmpty')
    if (empty) empty.remove()
    const wrap = document.createElement('div')
    wrap.className = 'msg assistant streaming'
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    const textBox = document.createElement('div')
    textBox.className = 'msg-text'
    const typing = document.createElement('span')
    typing.className = 'typing'
    typing.innerHTML = '<i></i><i></i><i></i>'
    textBox.append(typing)
    bubble.append(textBox)
    wrap.append(bubble)
    dom.messages.append(wrap)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function appendText(delta) {
    if (!delta) return
    if (state.voiceFlow) state.voiceReplyText += delta
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble) return
    const textBox = bubble.querySelector('.msg-text') || bubble
    const typing = textBox.querySelector('.typing')
    if (typing) typing.remove()
    bubble.dataset.text = (bubble.dataset.text || '') + delta
    renderRich(textBox, bubble.dataset.text)
    const cursor = document.createElement('span')
    cursor.className = 'stream-cursor'
    textBox.append(cursor)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function finishAssistant() {
    const wrap = dom.messages && dom.messages.querySelector('.msg.assistant.streaming')
    if (!wrap) return
    wrap.classList.remove('streaming')
    const bubble = wrap.querySelector('.bubble')
    if (bubble) {
      const typing = bubble.querySelector('.typing')
      if (typing) typing.remove()
      const cursor = bubble.querySelector('.stream-cursor')
      if (cursor) cursor.remove()
      if (!bubble.dataset.text && !bubble.querySelector('.tool-chip, .draft-mini, .approval, .chart-card-inline, .budget-mini, .detail-list-card')) wrap.remove()
      else cacheMessages()
    }
  }

  function renderRich(node, text) {
    node.replaceChildren()
    const lines = String(text || '').split('\n')
    let list = null
    const flush = () => {
      list = null
    }
    for (const raw of lines) {
      const line = raw.trimEnd()
      if (!line.trim()) {
        flush()
        continue
      }
      const heading =
        line.match(/^#{2,4}\s*(.+)$/) ||
        line.match(/^\*\*(结论|依据|建议|小结|总结)\*\*[:：]?$/) ||
        line.match(/^(结论|依据|建议|小结|总结)[:：]?$/)
      if (heading) {
        flush()
        const h = document.createElement('h4')
        h.textContent = heading[1]
        node.append(h)
        continue
      }
      const bullet = line.match(/^[-*·]\s+(.*)$/)
      const numbered = line.match(/^\d+[.、)]\s+(.*)$/)
      if (bullet || numbered) {
        if (!list || list.tagName !== (bullet ? 'UL' : 'OL')) {
          list = document.createElement(bullet ? 'ul' : 'ol')
          node.append(list)
        }
        const li = document.createElement('li')
        inline(li, bullet ? bullet[1] : numbered[1])
        list.append(li)
        continue
      }
      flush()
      const p = document.createElement('p')
      inline(p, line)
      node.append(p)
    }
    if (!node.childNodes.length && text) node.textContent = text
  }

  function inline(parent, text) {
    const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
    parts.forEach((part) => {
      if (!part) return
      if (part.startsWith('**') && part.endsWith('**')) {
        const b = document.createElement('strong')
        b.textContent = part.slice(2, -2)
        parent.append(b)
      } else if (part.startsWith('`') && part.endsWith('`')) {
        const code = document.createElement('code')
        code.textContent = part.slice(1, -1)
        parent.append(code)
      } else {
        parent.append(document.createTextNode(part))
      }
    })
  }

  const TOOL_LABELS = {
    get_month_summary: '读取月度汇总',
    propose_transaction: '整理账单草稿',
    build_chart: '生成图表',
    analyze_trend: '分析支出趋势',
    check_budget: '检查预算执行',
    detect_anomalies: '检测异常支出',
    compare_periods: '对比本月环比',
    propose_budget: '整理预算草稿',
    search_transactions: '查询账单明细',
    top_expenses: '查找最大支出',
    merchant_summary: '汇总商户支出',
    duplicate_check: '检查重复账单',
    recurring_candidates: '识别周期支出',
  }

  const CHART_COLORS = ['#43765a', '#7fae86', '#b9cfa4', '#d9b96f', '#c98b6b', '#8f9fb5', '#6f8f9e', '#a3a8a0']
  const SVG_NS = 'http://www.w3.org/2000/svg'

  function h(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text != null) node.textContent = text
    return node
  }
  function s(tag, attrs = {}, text) {
    const node = document.createElementNS(SVG_NS, tag)
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)))
    if (text != null) node.textContent = text
    return node
  }
  function chartValue(v, unit) {
    const n = Number(v) || 0
    return unit === 'CNY' ? `¥${n.toFixed(0)}` : unit === '%' ? `${Math.round(n)}%` : n.toFixed(0)
  }

  function appendChartCard(spec) {
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble || !spec) return
    const values = (Array.isArray(spec.values) ? spec.values : []).map((v) => Number(v)).filter(Number.isFinite)
    const labels = Array.isArray(spec.labels) ? spec.labels : []
    if (!values.length) return
    const card = h('div', 'chart-card-inline')
    card.append(h('b', '', spec.title || '账本图表'))
    const w = 320
    const height = 140
    const pad = 18
    const svg = s('svg', { viewBox: `0 0 ${w} ${height}`, role: 'img', 'aria-label': spec.title || '账本图表' })

    if (spec.type === 'pie') {
      const cx = 76
      const cy = 70
      const r = 42
      const total = values.reduce((a, b) => a + b, 0) || 1
      const circumference = 2 * Math.PI * r
      let offset = 0
      values.forEach((v, i) => {
        const len = (v / total) * circumference
        svg.append(
          s('circle', {
            cx,
            cy,
            r,
            fill: 'none',
            stroke: CHART_COLORS[i % CHART_COLORS.length],
            'stroke-width': 18,
            'stroke-dasharray': `${len.toFixed(2)} ${(circumference - len).toFixed(2)}`,
            'stroke-dashoffset': (-offset).toFixed(2),
            transform: `rotate(-90 ${cx} ${cy})`,
          }),
        )
        offset += len
      })
      svg.append(s('text', { x: cx, y: cy - 2, 'text-anchor': 'middle', 'font-size': 13, fill: '#1b2a21', 'font-weight': 700 }, chartValue(total, spec.unit)))
      svg.append(s('text', { x: cx, y: cy + 12, 'text-anchor': 'middle', 'font-size': 8, fill: '#9aa49a' }, '合计'))
    } else {
      const left = 32
      const right = w - pad
      const baseY = height - pad
      const topY = pad + 6
      const limits = Array.isArray(spec.limits) ? spec.limits : []
      const max = Math.max(1, ...values, ...limits)
      svg.append(s('line', { x1: left, y1: baseY, x2: right, y2: baseY, stroke: '#dfe6dc', 'stroke-width': 1 }))
      if (spec.type === 'line') {
        const points = values
          .map((v, i) => `${(left + (i * (right - left)) / Math.max(1, values.length - 1)).toFixed(1)},${(baseY - (v / max) * (baseY - topY)).toFixed(1)}`)
          .join(' ')
        svg.append(s('polyline', { points, fill: 'none', stroke: '#43765a', 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }))
        points.split(' ').forEach((p, i) => {
          const [x, y] = p.split(',')
          svg.append(s('circle', { cx: x, cy: y, r: i === points.length - 1 ? 3 : 1.8, fill: '#27523a' }))
        })
        const highlights = Array.isArray(spec.highlightIndices) ? spec.highlightIndices : []
        highlights.forEach((idx) => {
          const x = left + (idx * (right - left)) / Math.max(1, values.length - 1)
          const y = baseY - (values[idx] / max) * (baseY - topY)
          svg.append(s('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 4.5, fill: 'none', stroke: '#c47b58', 'stroke-width': 1.6 }))
        })
      } else {
        const slot = (right - left) / values.length
        const barW = Math.min(26, slot * 0.62)
        values.forEach((v, i) => {
          const x = left + slot * i + (slot - barW) / 2
          const barH = Math.max(2, (v / max) * (baseY - topY))
          svg.append(s('rect', { x: x.toFixed(1), y: (baseY - barH).toFixed(1), width: barW.toFixed(1), height: barH.toFixed(1), rx: 3, fill: CHART_COLORS[i % CHART_COLORS.length] }))
          if (limits[i] != null) {
            const ly = baseY - (limits[i] / max) * (baseY - topY)
            svg.append(s('line', { x1: x.toFixed(1), y1: ly.toFixed(1), x2: (x + barW).toFixed(1), y2: ly.toFixed(1), stroke: '#b66044', 'stroke-width': 1.2, 'stroke-dasharray': '3 2' }))
          }
        })
      }
      if (labels.length) {
        svg.append(s('text', { x: left, y: height - 4, 'font-size': 8, fill: '#9aa49a' }, labels[0]))
        svg.append(s('text', { x: right, y: height - 4, 'text-anchor': 'end', 'font-size': 8, fill: '#9aa49a' }, labels[labels.length - 1]))
      }
    }
    card.append(svg)

    if (spec.type === 'pie') {
      const legend = h('div', 'chart-legend')
      labels.slice(0, 8).forEach((label, i) => {
        const item = h('span')
        const dot = h('i')
        dot.style.background = CHART_COLORS[i % CHART_COLORS.length]
        item.append(dot, document.createTextNode(`${label} ${chartValue(values[i], spec.unit)}`))
        legend.append(item)
      })
      card.append(legend)
    }
    if (spec.note) card.append(h('div', 'chart-note', spec.note))
    bubble.append(card)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function appendDetailList(result) {
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble || !Array.isArray(result.items) || !result.items.length) return
    const summary = result.kind === 'summary'
    const card = h('div', 'detail-list-card')
    const head = h('div', 'detail-head')
    head.append(
      h('b', '', summary ? '明细汇总' : `账单明细 · ${result.count || result.items.length} 笔`),
      h('small', '', result.message || ''),
    )
    card.append(head)
    result.items.slice(0, 10).forEach((item) => {
      const row = h('div', 'detail-row')
      const left = h('div', 'detail-left')
      let meta = item.meta || ''
      if (item.category && meta.startsWith(item.category)) meta = meta.slice(item.category.length).replace(/^\s*·\s*/, '')
      left.append(
        h('b', '', item.name || item.date || ''),
        h('small', '', summary ? `${item.count || 0} 笔 · ${item.months ? item.months.join('、') : ''}` : `${item.date} · ${item.category || ''}${meta ? ' · ' + meta : ''}`),
      )
      const right = h('b', item.direction === 'income' ? 'in' : '', `${item.direction === 'income' ? '+' : '−'}${Ledger.fmt(item.amount)}`)
      row.append(left, right)
      card.append(row)
    })
    if (result.items.length > 10) card.append(h('div', 'chart-note', `还有 ${result.items.length - 10} 条未展示，可直接问我筛选。`))
    if (!summary && (result.totalExpense || result.totalIncome)) {
      card.append(h('div', 'chart-note', `支出 ${Ledger.fmt(result.totalExpense || 0)} · 收入 ${Ledger.fmt(result.totalIncome || 0)}`))
    }
    bubble.append(card)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function appendBudgetCard(draft) {
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble) return
    const box = h('div', 'budget-mini')
    const row = h('div', 'row')
    row.append(
      h('strong', '', `${draft.category ? draft.category + '分类' : '月度'}预算建议 ${Ledger.fmt(draft.amount)}`),
      h('small', '', draft.month || ''),
    )
    const actions = h('div', 'mini-actions')
    const ignore = h('button', '', '先不用')
    ignore.type = 'button'
    ignore.addEventListener('click', () => box.remove())
    const accept = h('button', 'primary', '采纳预算')
    accept.type = 'button'
    accept.addEventListener('click', () => {
      if (Ledger.applyBudgetDraft && Ledger.applyBudgetDraft(draft)) box.remove()
    })
    actions.append(ignore, accept)
    box.append(row, actions)
    bubble.append(box)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function toolStart(event) {
    if (!dom.messages) return
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble) return
    const typing = bubble.querySelector('.typing')
    if (typing) typing.remove()
    state.toolNames[event.toolCallId] = event.toolName
    const chip = document.createElement('div')
    chip.className = 'tool-chip'
    chip.dataset.toolCallId = event.toolCallId
    chip.innerHTML = '<span class="spin"></span>'
    chip.append(document.createTextNode(`正在${TOOL_LABELS[event.toolName] || '调用工具'}…`))
    bubble.append(chip)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function parseToolResult(event) {
    if (!event || !event.result) return null
    let result = event.result
    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        return null
      }
    }
    return typeof result === 'object' ? result : null
  }

  function toolEnd(event) {
    const chip = dom.messages && dom.messages.querySelector(`.tool-chip[data-tool-call-id="${cssEscape(event.toolCallId)}"]`)
    const toolName = state.toolNames[event.toolCallId] || event.toolName
    if (chip) {
      chip.replaceChildren(document.createTextNode(`${TOOL_LABELS[toolName] || toolName || '工具'} · 完成`))
    }
    delete state.toolNames[event.toolCallId]
    const result = parseToolResult(event)
    if (!result) return
    if (result.chart) appendChartCard(result.chart)
    if (result.kind === 'transactions' || result.kind === 'summary') appendDetailList(result)
    if (result.draft && result.draft.type === 'budget') appendBudgetCard(result.draft)
    const draft = extractDraft(event)
    if (draft) {
      if (state.draftWaiter) {
        const resolve = state.draftWaiter
        state.draftWaiter = null
        resolve(draft)
      } else if (!state.voiceFlow) {
        appendDraftCard(draft)
      }
    }
  }

  function extractDraft(event) {
    const result = parseToolResult(event)
    if (!result) return null
    if (result.draft && result.draft.type === 'budget') return null
    if (result.draft && result.draft.amount) return result.draft
    if (result.amount && result.direction) return result
    return null
  }

  function appendDraftCard(draft) {
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble) return
    const card = document.createElement('div')
    card.className = 'draft-mini'
    const row = document.createElement('div')
    row.className = 'row'
    const amount = document.createElement('strong')
    amount.textContent = `${draft.direction === 'income' ? '+' : '−'}${Ledger.fmt(draft.amount)}`
    const meta = document.createElement('span')
    meta.textContent = `${draft.category} · ${Ledger.prettyDate(draft.date)}`
    row.append(amount, meta)
    const note = document.createElement('span')
    note.textContent = draft.note || ''
    const actions = document.createElement('div')
    actions.className = 'mini-actions'
    const ignore = document.createElement('button')
    ignore.type = 'button'
    ignore.textContent = '不用了'
    ignore.addEventListener('click', () => card.remove())
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'primary'
    save.textContent = '记一笔'
    save.addEventListener('click', () => {
      Ledger.applyDraft(draft)
      card.remove()
    })
    actions.append(ignore, save)
    card.append(row, note, actions)
    bubble.append(card)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function renderApproval(event) {
    let bubble = currentBubble()
    if (!bubble) {
      startAssistant()
      bubble = currentBubble()
    }
    if (!bubble) return
    const box = document.createElement('div')
    box.className = 'draft-mini approval'
    const title = document.createElement('span')
    title.textContent = `需要你确认：${TOOL_LABELS[event.toolName] || event.toolName}`
    const actions = document.createElement('div')
    actions.className = 'mini-actions'
    const deny = document.createElement('button')
    deny.type = 'button'
    deny.textContent = '拒绝'
    deny.addEventListener('click', () => approve(event.toolCallId, false, box))
    const allow = document.createElement('button')
    allow.type = 'button'
    allow.className = 'primary'
    allow.textContent = '允许'
    allow.addEventListener('click', () => approve(event.toolCallId, true, box))
    actions.append(deny, allow)
    box.append(title, actions)
    bubble.append(box)
  }

  async function approve(toolCallId, approved, box) {
    try {
      await api(sessionPath('/tool-approval'), {
        method: 'POST',
        body: JSON.stringify({ toolCallId, approved }),
      })
      if (box) box.remove()
    } catch (err) {
      Ledger.toast('审批失败：' + err.message)
    }
  }

  function showError(message) {
    if (!dom.messages) return
    const wrap = document.createElement('div')
    wrap.className = 'msg assistant error'
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.textContent = message
    wrap.append(bubble)
    dom.messages.append(wrap)
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  /* ---------------- 发送 ---------------- */
  async function send(text, { mode, context } = {}) {
    const content = String(text || '').trim()
    if (!content) return
    await ensureSession()
    await syncSnapshot()
    if (mode && mode !== state.mode) await switchMode(mode)
    const snapshot = context || (window.Ledger ? Ledger.context() : '')
    const payload = `${content}\n\n[账本数据]\n${snapshot}`

    appendUser(content)
    setBusy(true)
    if (dom.input) dom.input.value = ''
    resizeInput()
    try {
      await api(sessionPath('/messages'), {
        method: 'POST',
        body: JSON.stringify({ message: payload }),
      })
      void seedTitle(content)
    } catch (err) {
      setBusy(false)
      showError('发送失败：' + err.message)
      setStatus('offline', '智能体未连接 · 本地模式')
    }
  }

  function appendUser(text) {
    if (!dom.messages) return
    const empty = document.getElementById('agentEmpty')
    if (empty) empty.remove()
    const wrap = document.createElement('div')
    wrap.className = 'msg user'
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.textContent = text
    wrap.append(bubble)
    dom.messages.append(wrap)
    dom.messages.scrollTop = dom.messages.scrollHeight
    cacheMessages()
  }

  async function seedTitle(text) {
    if (!state.threadId || state.titleSeeded.has(state.threadId)) return
    state.titleSeeded.add(state.threadId)
    const title = text.replace(/\s+/g, ' ').slice(0, 18)
    try {
      await api(sessionPath(`/threads/${encodeURIComponent(state.threadId)}`), {
        method: 'PUT',
        body: JSON.stringify({ title }),
      })
      void refreshThreads()
    } catch {
      /* 标题只是显示，失败不打断对话 */
    }
  }

  async function switchMode(mode) {
    state.mode = mode
    document.querySelectorAll('#agentModes .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode))
    try {
      await api(sessionPath('/mode'), { method: 'POST', body: JSON.stringify({ modeId: mode }) })
    } catch (err) {
      console.warn('switch mode failed', err)
    }
  }

  async function abort() {
    try {
      await api(sessionPath('/abort'), { method: 'POST' })
    } catch (err) {
      console.warn('abort failed', err)
    }
    setBusy(false)
  }

  /* ---------------- 线程 ---------------- */
  async function refreshThreads() {
    try {
      const data = await api(sessionPath('/threads'))
      state.threads = (data && data.threads) || []
      renderThreads()
      renderDiagnostics()
      if (state.threadId) storage.threadId = state.threadId
    } catch (err) {
      console.warn('threads failed', err)
    }
  }

  function renderThreads() {
    const strip = dom.threads
    if (!strip) return
    strip.replaceChildren()
    const list = state.threads.slice(0, 8)
    if (!list.length) {
      strip.hidden = true
      return
    }
    list.forEach((thread) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'thread-item' + (thread.id === state.threadId ? ' active' : '')
      const title = thread.title || '新对话'
      btn.textContent = title
      btn.title = title
      btn.addEventListener('click', () => switchThread(thread.id))
      strip.append(btn)
    })
  }

  async function switchThread(threadId) {
    if (!threadId || threadId === state.threadId) return
    await ensureSession()
    try {
      await api(sessionPath('/thread'), { method: 'POST', body: JSON.stringify({ threadId }) })
      state.threadId = threadId
      storage.threadId = threadId
      state.messages = []
      clearMessages()
      renderThreads()
      await loadHistory()
      renderDiagnostics()
    } catch (err) {
      Ledger.toast('切换对话失败：' + err.message)
    }
  }

  async function newThread() {
    await ensureSession()
    try {
      const thread = await api(sessionPath('/threads'), { method: 'POST', body: JSON.stringify({}) })
      if (thread && thread.id) {
        state.threadId = thread.id
        storage.threadId = thread.id
      }
      state.messages = []
      clearMessages()
      await refreshThreads()
      renderEmpty()
      renderDiagnostics()
      if (dom.input) dom.input.focus()
    } catch (err) {
      Ledger.toast('新建对话失败：' + err.message)
    }
  }

  /* ---------------- 历史 ---------------- */
  async function loadHistory() {
    if (!state.threadId) return
    try {
      const url = `${MEMORY_BASE}/threads/${encodeURIComponent(state.threadId)}/messages?agentId=${AGENT_ID}&limit=40`
      const res = await fetch(url)
      if (!res.ok) throw new Error('history ' + res.status)
      const data = await res.json()
      const messages = (data && data.messages) || []
      if (!messages.length) {
        renderCached()
        return
      }
      state.messages = []
      clearMessages()
      messages.forEach((message) => {
        const text = textOf(message)
        if (!text) return
        const isUser = message.role === 'user' || (message.role === 'signal' && message.type === 'user')
        if (isUser) appendUser(text.replace(/\n\n\[账本数据\][\s\S]*$/, ''))
        else if (message.role === 'assistant') appendHistoryAssistant(text)
      })
      renderDiagnostics()
      cacheMessages()
    } catch (err) {
      renderCached()
    }
  }

  function textOf(message) {
    const parts = (message.content && message.content.parts) || []
    return parts
      .filter((p) => p && (p.type === 'text' || p.type === 'text-delta') && p.text)
      .map((p) => p.text)
      .join('')
      .trim()
  }

  function appendHistoryAssistant(text) {
    const wrap = document.createElement('div')
    wrap.className = 'msg assistant'
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.dataset.text = text
    renderRich(bubble, text)
    wrap.append(bubble)
    dom.messages.append(wrap)
  }

  function cacheMessages() {
    if (!dom.messages || !state.threadId) return
    const items = [...dom.messages.querySelectorAll('.msg')].slice(-30).map((msg) => ({
      role: msg.classList.contains('user') ? 'user' : 'assistant',
      text: msg.querySelector('.bubble') ? msg.querySelector('.bubble').dataset.text || msg.querySelector('.bubble').textContent : '',
    }))
    try {
      localStorage.setItem(`xiaoman-chat-${state.threadId}`, JSON.stringify(items))
    } catch {
      /* 超配额就放弃缓存 */
    }
  }

  function renderCached() {
    if (!state.threadId) return
    let items = []
    try {
      items = JSON.parse(localStorage.getItem(`xiaoman-chat-${state.threadId}`) || '[]')
    } catch {
      items = []
    }
    clearMessages()
    if (!items.length) {
      renderEmpty()
      return
    }
    items.forEach((item) => {
      if (item.role === 'user') appendUser(item.text)
      else appendHistoryAssistant(item.text)
    })
  }

  function clearMessages() {
    if (!dom.messages) return
    dom.messages.replaceChildren()
  }

  function renderEmpty() {
    if (!dom.messages) return
    clearMessages()
    const empty = document.createElement('div')
    empty.className = 'agent-empty'
    empty.id = 'agentEmpty'
    empty.innerHTML = `
      <div class="agent-empty-mark">✳</div>
      <b>小满在这里</b>
      <p>账本只留在本机，我只读取这个月的汇总统计。可以问我钱花在哪、帮我做月度分析，或者直接说一笔账。</p>
      <div class="chips">
        <button class="chip" type="button" data-ask="这个月钱主要花在哪了？" data-mode="ask">钱花在哪了</button>
        <button class="chip" type="button" data-ask="帮我分析本月消费结构，并给出建议" data-mode="analyze">月度分析</button>
        <button class="chip" type="button" data-ask="本月预算还剩多少？" data-mode="ask">预算还剩多少</button>
      </div>`
    empty.querySelectorAll('[data-ask]').forEach((btn) => {
      btn.addEventListener('click', () => ask(btn.dataset.ask, btn.dataset.mode || 'ask'))
    })
    dom.messages.append(empty)
  }

  /* ---------------- 语音记账 ---------------- */
  async function bookkeep(text, context) {
    await ensureSession()
    await syncSnapshot()
    if (state.mode !== 'bookkeep') await switchMode('bookkeep')
    state.voiceFlow = true
    state.voiceReplyText = ''
    const draftPromise = new Promise((resolve) => {
      state.draftWaiter = resolve
      setTimeout(() => {
        if (state.draftWaiter === resolve) {
          state.draftWaiter = null
          resolve(null)
        }
      }, 25000)
    })
    const payload = `${text}\n\n[账本数据]\n${context || ''}`
    try {
      await api(sessionPath('/messages'), {
        method: 'POST',
        body: JSON.stringify({ message: payload }),
      })
    } catch (err) {
      state.voiceFlow = false
      state.draftWaiter = null
      throw err
    }
    const draft = await draftPromise
    state.voiceFlow = false
    return draft
  }

  /* ---------------- 页面装配 ---------------- */
  function mount() {
    dom.status = document.getElementById('agentStatus')
    dom.messages = document.getElementById('agentMessages')
    dom.input = document.getElementById('agentInput')
    dom.send = document.getElementById('agentSend')
    dom.stop = document.getElementById('agentStop')
    dom.threads = document.getElementById('agentThreads')
    if (!dom.messages) return

    document.querySelectorAll('#agentModes .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.mode === state.mode) return
        switchMode(btn.dataset.mode)
        if (btn.dataset.mode === 'analyze') {
          const note = document.createElement('div')
          note.className = 'msg-time'
          note.textContent = '已切到分析模式：说说你想看哪一段，或直接点下面的问题'
          dom.messages.append(note)
          dom.messages.scrollTop = dom.messages.scrollHeight
        }
      })
    })

    const form = document.getElementById('agentForm')
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault()
        const text = dom.input.value.trim()
        if (!text) return
        send(text, { mode: state.mode })
      })
    }
    if (dom.input) {
      dom.input.addEventListener('input', resizeInput)
      dom.input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault()
          const text = dom.input.value.trim()
          if (text) send(text, { mode: state.mode })
        }
      })
    }
    if (dom.stop) dom.stop.addEventListener('click', abort)

    const threadsBtn = document.getElementById('agentThreadsBtn')
    if (threadsBtn) {
      threadsBtn.addEventListener('click', () => {
        const strip = dom.threads
        strip.hidden = !strip.hidden
        threadsBtn.setAttribute('aria-expanded', String(!strip.hidden))
        if (!strip.hidden) void refreshThreads()
      })
    }
    const newBtn = document.getElementById('agentNewThread')
    if (newBtn) newBtn.addEventListener('click', newThread)

    renderEmpty()
    setStatus('offline', '正在连接小满…')
    // 首屏就预热连接，切到「小满」时不用等
    setTimeout(() => {
      ensureSession().catch(() => {
        setStatus('offline', '智能体未连接 · 本地模式')
        renderDiagnostics()
      })
    }, 400)
  }

  function resizeInput() {
    if (!dom.input) return
    dom.input.style.height = 'auto'
    dom.input.style.height = Math.min(96, dom.input.scrollHeight) + 'px'
  }

  async function enter() {
    try {
      await ensureSession()
      if (!state.busy && !state.messages.length) await loadHistory()
      if (dom.input) dom.input.focus()
    } catch (err) {
      setStatus('offline', '智能体未连接 · 本地模式')
    }
    renderDiagnostics()
  }

  async function ask(text, mode) {
    try {
      await ensureSession()
    } catch (err) {
      Ledger.toast('智能体没连上，先看看本地汇总')
      return
    }
    if (mode) await switchMode(mode)
    await send(text, { mode })
  }

  function available() {
    return state.connected
  }

  function lastVoiceReply() {
    return state.voiceReplyText.trim()
  }

  function renderDiagnostics() {
    const pill = document.getElementById('harnessPill')
    const url = document.getElementById('harnessUrl')
    const session = document.getElementById('harnessSession')
    const thread = document.getElementById('harnessThread')
    const caption = document.getElementById('harnessCaption')
    if (pill) {
      pill.textContent = state.connected ? '已连接' : '未连接'
      pill.style.background = state.connected ? 'var(--soft)' : 'var(--warn-soft)'
      pill.style.color = state.connected ? 'var(--brand-2)' : '#a4654f'
    }
    if (url) url.textContent = SAME_ORIGIN ? `${location.origin}（同源 HTTPS 代理）` : `http://${HOST}:4111`
    if (session) session.textContent = storage.sessionId
    if (thread) thread.textContent = state.threadId || '—'
    if (caption) caption.textContent = `AgentController · 模式 ${state.mode}`
  }

  function cssEscape(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value)
    return String(value).replace(/["\\]/g, '\\$&')
  }

  window.XiaomanAgent = {
    mount,
    enter,
    ask,
    send,
    bookkeep,
    available,
    lastVoiceReply,
    renderDiagnostics,
    baseUrl: BASE,
    state,
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount)
  else mount()
})()
