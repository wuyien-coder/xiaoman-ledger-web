/* 小满记账 · 网页版
 * 账本数据只存在 localStorage；页面是单页多视图，没有弹窗。
 * 智能体交互见 harness.js（Mastra Harness / AgentController）。
 */
(function () {
  'use strict'

  /* ---------------- 数据 ---------------- */
  const seed = [
    { day: '今天 · 12月2日', date: '2026-12-02', icon: '🥗', name: '午餐 · 沙拉轻食', category: '餐饮', meta: '餐饮 · 12:18', amount: -38 },
    { day: '', date: '2026-12-02', icon: '🚇', name: '地铁出行', category: '交通', meta: '交通 · 09:02', amount: -6 },
    { day: '昨天 · 12月1日', date: '2026-12-01', icon: '☕', name: '咖啡', category: '餐饮', meta: '餐饮 · 16:40', amount: -28 },
    { day: '', date: '2026-12-01', icon: '↗', name: '工资收入', category: '工资', meta: '收入 · 10:12', amount: 8500 },
    { day: '11月30日', date: '2026-11-30', icon: '🛒', name: '日用品', category: '购物', meta: '购物 · 11月30日', amount: -126.5 },
  ]

  const CATEGORIES = ['餐饮', '交通', '购物', '居住', '娱乐', '医疗', '工资', '其他']
  const ICONS = { 餐饮: '🥗', 交通: '🚇', 购物: '🛍', 居住: '⌂', 娱乐: '🎟', 医疗: '✚', 工资: '↗', 其他: '📝' }
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

  let bills = JSON.parse(localStorage.getItem('xiaoman-bills') || 'null') || seed
  bills = bills
    .map((b) => {
      if (b.date) return b
      const m = `${b.day || ''} ${b.meta || ''}`.match(/(\d{1,2})月(\d{1,2})日/)
      const month = m ? Number(m[1]) : 12
      const day = m ? Number(m[2]) : 2
      return { ...b, date: `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` }
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))

  let budgets = JSON.parse(localStorage.getItem('xiaoman-budgets') || '{}')
  let categoryBudgets = JSON.parse(localStorage.getItem('xiaoman-category-budgets') || '{}')
  let recurring = JSON.parse(localStorage.getItem('xiaoman-recurring') || '[]')
  let detailAccess = localStorage.getItem('xiaoman-agent-detail-access') !== '0'
  let selectedMonth = monthKey(today())
  let entryType = 'expense'
  let entryCategory = '餐饮'
  let editingIndex = null
  let pendingDraft = null
  let deletedBill = null
  let toastTimer = null

  /* ---------------- 工具函数 ---------------- */
  function today() {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  function monthKey(iso) {
    return String(iso || '').slice(0, 7)
  }
  function prettyDate(iso) {
    if (!iso) return ''
    const [y, m, d] = iso.split('-').map(Number)
    if (iso === today()) return '今天'
    const dt = new Date(`${iso}T00:00:00`)
    return `${m}月${d}日 ${WEEK[dt.getDay()] || ''}`.trim()
  }
  function fmt(n) {
    return '¥ ' + Math.abs(Number(n) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  function save() {
    localStorage.setItem('xiaoman-bills', JSON.stringify(bills))
  }
  function saveBudgets() {
    localStorage.setItem('xiaoman-budgets', JSON.stringify(budgets))
  }
  function saveCategoryBudgets() {
    localStorage.setItem('xiaoman-category-budgets', JSON.stringify(categoryBudgets))
  }
  function saveRecurring() {
    localStorage.setItem('xiaoman-recurring', JSON.stringify(recurring))
  }
  function setDetailAccess(on) {
    detailAccess = !!on
    localStorage.setItem('xiaoman-agent-detail-access', detailAccess ? '1' : '0')
    const toggle = $('#detailAccessToggle')
    if (toggle) {
      toggle.textContent = detailAccess ? '已授权 · 点击关闭' : '未授权 · 点击开启'
      toggle.classList.toggle('danger', !detailAccess)
    }
    const note = $('#detailAccessNote')
    if (note) note.textContent = detailAccess
      ? '工具可查询最近 500 笔账单，用于明细问答、重复检查与周期识别；仅本次会话使用。'
      : '工具只能读取聚合快照；逐笔明细不会上传。'
  }
  function $(sel, root = document) {
    return root.querySelector(sel)
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text != null) node.textContent = text
    return node
  }

  /* ---------------- 账本查询 ---------------- */
  function monthBills(month = selectedMonth) {
    return bills.filter((b) => monthKey(b.date) === month)
  }
  function totals(month = selectedMonth) {
    return monthBills(month).reduce(
      (acc, b) => {
        if (b.amount > 0) acc.income += b.amount
        else acc.expense -= b.amount
        return acc
      },
      { income: 0, expense: 0 },
    )
  }
  function categoryRanking(month = selectedMonth) {
    const map = {}
    monthBills(month)
      .filter((b) => b.amount < 0)
      .forEach((b) => {
        const key = b.category || '其他'
        map[key] = (map[key] || 0) + Math.abs(b.amount)
      })
    return Object.entries(map).sort((a, b) => b[1] - a[1])
  }

  function shiftMonth(month, delta) {
    const y = Number(month.slice(0, 4))
    const m = Number(month.slice(5)) - 1 + delta
    const d = new Date(y, m, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }

  /** 最近 500 笔逐笔账单，仅在用户授权后随快照上传。 */
  function ledgerDetails() {
    return bills.slice(0, 500).map((b) => ({
      date: String(b.date || ''),
      name: String(b.name || '未命名'),
      category: String(b.category || '其他'),
      amount: Number(b.amount) || 0,
      meta: String(b.meta || ''),
    }))
  }

  /** 交给智能体工具的快照：聚合数据 +（授权后）逐笔明细。 */
  function ledgerSnapshot(month = selectedMonth) {
    const t = totals(month)
    const ranking = categoryRanking(month)
    const daily = {}
    monthBills(month)
      .filter((b) => b.amount < 0)
      .forEach((b) => {
        const day = String(b.date).slice(0, 10)
        daily[day] = (daily[day] || 0) + Math.abs(Number(b.amount) || 0)
      })
    const prevMonth = shiftMonth(month, -1)
    const prevT = totals(prevMonth)
    return {
      month,
      income: t.income,
      expense: t.expense,
      balance: t.income - t.expense,
      count: monthBills(month).length,
      daily: Object.entries(daily)
        .map(([date, expense]) => ({ date, expense: Math.round(expense * 100) / 100 }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      categories: ranking.map(([name, amount]) => ({ name, amount: Math.round(amount * 100) / 100 })),
      budget: Number(budgets[month]) || null,
      categoryBudgets: categoryBudgets[month] || {},
      previous: { month: prevMonth, income: prevT.income, expense: prevT.expense },
      recurring: recurring.map((r) => ({ name: r.name, amount: r.amount, category: r.category, cycle: r.cycle })),
      detailAccess,
      details: detailAccess ? ledgerDetails() : [],
    }
  }

  /** 周期账单：每月补生成一次，避免重复。 */
  function generateRecurring() {
    const nowMonth = monthKey(today())
    let changed = false
    recurring.forEach((rule) => {
      let cursor = rule.lastGenerated ? shiftMonth(rule.lastGenerated, 1) : nowMonth
      let guard = 0
      while (cursor <= nowMonth && guard < 12) {
        const [y, m] = cursor.split('-').map(Number)
        const maxDay = new Date(y, m, 0).getDate()
        const day = Math.min(Number(rule.day) || 1, maxDay)
        const date = `${cursor}-${String(day).padStart(2, '0')}`
        if (!bills.some((b) => b.date === date && b.name === rule.name && b.meta === '周期账单')) {
          bills.unshift({
            date,
            name: rule.name,
            category: rule.category || '其他',
            icon: ICONS[rule.category] || '📝',
            meta: '周期账单',
            amount: -Math.abs(Number(rule.amount) || 0),
          })
          changed = true
        }
        rule.lastGenerated = cursor
        cursor = shiftMonth(cursor, 1)
        guard += 1
      }
    })
    if (changed) {
      bills.sort((a, b) => String(b.date).localeCompare(String(a.date)))
      save()
      saveRecurring()
    }
  }

  /** 交给智能体的账本上下文：汇总文本 + 结构化快照。 */
  function ledgerContext(month = selectedMonth) {
    const list = monthBills(month)
    const t = totals(month)
    const ranking = categoryRanking(month)
    const budget = Number(budgets[month]) || 0
    const expenseBills = list.filter((b) => b.amount < 0)
    const biggest = expenseBills.slice().sort((a, b) => a.amount - b.amount)[0]
    const prev = monthKey(new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1).toISOString().slice(0, 10))
    const prevT = totals(prev)
    const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate()
    const lines = [
      `月份：${month}`,
      `账单笔数：${list.length}（支出 ${expenseBills.length} 笔）`,
      `收入：${fmt(t.income)}；支出：${fmt(t.expense)}；结余：${fmt(t.income - t.expense)}`,
      `日均支出：${fmt(t.expense / days)}`,
      ranking.length
        ? `支出分类（金额 / 占比）：${ranking.map(([n, v]) => `${n} ${fmt(v)} / ${((v / (t.expense || 1)) * 100).toFixed(0)}%`).join('；')}`
        : '本月暂无支出分类数据',
      biggest ? `最大单笔支出：${biggest.name} ${fmt(biggest.amount)}（${biggest.category || '其他'}，${biggest.date}）` : '',
      budget ? `月预算：${fmt(budget)}，已用 ${((t.expense / budget) * 100).toFixed(0)}%，剩余 ${fmt(budget - t.expense)}` : '月预算：未设置',
      prevT.expense ? `上月支出：${fmt(prevT.expense)}（本月环比 ${(((t.expense - prevT.expense) / prevT.expense) * 100).toFixed(0)}%）` : '',
    ]
    const snap = ledgerSnapshot(month)
    const { details, ...summary } = snap
    lines.push('[账本快照] ' + JSON.stringify(summary))
    lines.push(details.length ? `[账本明细] 已上传 ${details.length} 笔，可用明细工具查询。` : '[账本明细] 未授权，工具只能读取聚合数据。')
    return lines.filter(Boolean).join('\n')
  }

  /* ---------------- 首页渲染 ---------------- */
  function renderSummary() {
    const t = totals()
    $('#balance').textContent = fmt(t.income - t.expense)
    $('#income').textContent = fmt(t.income)
    $('#expense').textContent = fmt(t.expense)
    $('#billCount').textContent = String(monthBills().length)
  }

  function renderBudget() {
    const budget = Number(budgets[selectedMonth]) || 0
    const spent = totals().expense
    const ratio = budget ? Math.min(100, (spent / budget) * 100) : 0
    $('#budgetSpent').textContent = fmt(spent)
    $('#budgetLimit').textContent = budget ? `/ ${fmt(budget)}` : '未设置预算'
    const bar = $('#budgetBar')
    bar.style.width = `${ratio}%`
    bar.classList.toggle('over', budget > 0 && spent > budget)
    $('#budgetFoot').textContent = budget
      ? spent > budget
        ? `已超出 ${fmt(spent - budget)}，可以从分类里挑一个先收一收`
        : `还可支配 ${fmt(budget - spent)}`
      : '设置月预算，掌握支出节奏'
  }

  function renderCategories() {
    const root = $('#categoryBreakdown')
    root.replaceChildren()
    const ranking = categoryRanking()
    const total = ranking.reduce((sum, [, v]) => sum + v, 0)
    $('#categoryTotal').textContent = total ? `共 ${fmt(total)}` : ''
    if (!ranking.length) {
      root.append(el('p', 'empty', '本月还没有支出'))
      return
    }
    ranking.slice(0, 5).forEach(([name, value]) => {
      const row = el('div', 'cat-row')
      const label = el('div', 'cat-label')
      const left = el('span', '', `${ICONS[name] || '📝'} ${name}`)
      const right = el('b', '', `${fmt(value)} · ${Math.round((value / total) * 100)}%`)
      label.append(left, right)
      const track = el('div', 'cat-track')
      const fill = el('i')
      fill.style.width = `${Math.max(4, (value / total) * 100)}%`
      track.append(fill)
      row.append(label, track)
      root.append(row)
    })
  }

  function renderCategoryBudgets() {
    const root = $('#categoryBudgets')
    if (!root) return
    root.replaceChildren()
    const map = categoryBudgets[selectedMonth] || {}
    const spentMap = Object.fromEntries(categoryRanking())
    const entries = Object.entries(map).filter(([, v]) => Number(v) > 0)
    if (!entries.length) {
      root.append(el('p', 'chart-empty', '还没设分类预算，点「分类」给常花的类别定个上限。'))
      return
    }
    entries.forEach(([name, limit]) => {
      const spent = spentMap[name] || 0
      const ratio = Math.min(100, (spent / limit) * 100)
      const row = el('div', 'catbudget-row')
      const label = el('div', 'catbudget-label')
      label.append(el('span', '', `${ICONS[name] || '📝'} ${name}`), el('b', `${spent > limit ? 'over' : ''}`, `${fmt(spent)} / ${fmt(limit)}`))
      const track = el('div', 'cat-track')
      const fill = el('i')
      fill.style.width = `${ratio}%`
      fill.classList.toggle('over', spent > limit)
      track.append(fill)
      row.append(label, track)
      root.append(row)
    })
  }

  function renderTrendChart() {
    const root = $('#trendChart')
    if (!root) return
    const map = {}
    monthBills()
      .filter((b) => b.amount < 0)
      .forEach((b) => {
        map[b.date] = (map[b.date] || 0) + Math.abs(Number(b.amount) || 0)
      })
    const entries = Object.entries(map).sort((a, b) => a[0].localeCompare(b[0])).slice(-31)
    if (!entries.length) {
      root.innerHTML = '<p class="chart-empty">记几笔支出后，这里会画出每日趋势。</p>'
      if ($('#trendPeak')) $('#trendPeak').textContent = ''
      return
    }
    const w = 440
    const h = 124
    const pad = 14
    const values = entries.map(([, v]) => v)
    const max = Math.max(...values, 1)
    const coords = values.map((v, i) => {
      const x = pad + (i * (w - pad * 2)) / Math.max(1, values.length - 1)
      const y = h - pad - (v / max) * (h - pad * 2)
      return [x, y]
    })
    const path = coords.map(([x, y], i) => `${i ? 'L' : 'M'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
    const first = coords[0]
    const last = coords[coords.length - 1]
    const area = `${path} L ${last[0].toFixed(1)} ${h - pad} L ${first[0].toFixed(1)} ${h - pad} Z`
    const dots = coords
      .map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === coords.length - 1 ? 3.2 : 1.8}" fill="#27523a"/>`)
      .join('')
    root.innerHTML =
      `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="每日支出趋势">` +
      `<defs><linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#7fae86" stop-opacity="0.35"/><stop offset="100%" stop-color="#7fae86" stop-opacity="0"/></linearGradient></defs>` +
      `<path d="${area}" fill="url(#trendFill)"/><path d="${path}" fill="none" stroke="#43765a" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}</svg>` +
      `<div class="chart-axis"><span>${entries[0][0].slice(5)}</span><span>${entries[entries.length - 1][0].slice(5)}</span></div>`
    if ($('#trendPeak')) $('#trendPeak').textContent = `最高 ${fmt(max)}`
  }

  function renderRecurring() {
    const root = $('#recurringList')
    if (!root) return
    root.replaceChildren()
    if (!recurring.length) {
      root.append(el('p', 'chart-empty', '房租、会员、固定储蓄都可以设为周期账单。'))
      return
    }
    recurring.forEach((rule) => {
      const row = el('div', 'rec-row')
      const info = el('div', 'rec-info')
      info.append(el('b', '', rule.name), el('small', '', `${rule.category || '其他'} · 每月 ${rule.day || 1} 日`))
      const amount = el('b', '', `-${fmt(rule.amount)}`)
      const del = el('button', 'rec-del', '×')
      del.type = 'button'
      del.dataset.id = rule.id
      del.setAttribute('aria-label', '删除周期账单')
      row.append(info, amount, del)
      root.append(row)
    })
  }

  function renderInsight() {
    const list = monthBills()
    const t = totals()
    const ranking = categoryRanking()
    const budget = Number(budgets[selectedMonth]) || 0
    let text = '记录几笔账单后，小满会帮你梳理消费重点。'
    if (list.length) {
      const top = ranking[0]
      text = `这个月记了 ${list.length} 笔，支出 ${fmt(t.expense)}。`
      if (top) text += `${top[0]}花得最多，${fmt(top[1])}${t.expense ? `，占 ${Math.round((top[1] / t.expense) * 100)}%` : ''}。`
      if (budget) text += t.expense > budget ? `预算已经超了 ${fmt(t.expense - budget)}，接下来可以收一收。` : `预算还剩 ${fmt(budget - t.expense)}。`
      else text += '还没设预算，可以给这个月定一个上限。'
    }
    $('#insightText').textContent = text
  }

  function billRow(b, index, withDelete = true) {
    const row = el('div', 'bill')
    row.dataset.index = String(index)
    row.dataset.type = b.amount > 0 ? 'income' : 'expense'
    row.dataset.search = `${b.name} ${b.meta || ''} ${b.category || ''}`.toLowerCase()
    const icon = el('div', 'icon', b.icon || ICONS[b.category] || '📝')
    const info = el('div', 'billinfo')
    info.append(el('b', '', b.name), el('small', '', `${b.category || '其他'} · ${b.meta || prettyDate(b.date)}`))
    const money = el('div', `money ${b.amount > 0 ? 'in' : ''}`, `${b.amount > 0 ? '+' : '−'}${fmt(b.amount)}`)
    row.append(icon, info, money)
    if (withDelete) {
      const del = el('button', 'deleteBill', '×')
      del.type = 'button'
      del.setAttribute('aria-label', '删除账单')
      row.append(del)
    }
    return row
  }

  function renderRecent() {
    const root = $('#recentBills')
    root.replaceChildren()
    const list = monthBills().slice(0, 4)
    if (!list.length) {
      root.append(el('p', 'empty', '这个月还没有账单'))
      return
    }
    list.forEach((b) => root.append(billRow(b, bills.indexOf(b), false)))
  }

  function renderBills() {
    const root = $('#billsList')
    root.replaceChildren()
    const list = monthBills()
    $('#billsCaption').textContent = `${Number(selectedMonth.slice(5))} 月 · ${list.length} 笔`
    $('#billsEmpty').hidden = list.length > 0
    if (!list.length) return
    let lastDay = ''
    list.forEach((b) => {
      if (b.date !== lastDay) {
        lastDay = b.date
        root.append(el('div', 'day', prettyDate(b.date)))
      }
      root.append(billRow(b, bills.indexOf(b), true))
    })
    applyFilters()
  }

  function renderAll() {
    renderSummary()
    renderBudget()
    renderCategories()
    renderCategoryBudgets()
    renderTrendChart()
    renderRecurring()
    renderInsight()
    renderRecent()
    renderBills()
    syncMonthSelect()
  }

  /* ---------------- 月份选择 ---------------- */
  function monthOptions() {
    const set = new Set([selectedMonth, monthKey(today())])
    bills.forEach((b) => b.date && set.add(monthKey(b.date)))
    Object.keys(budgets).forEach((m) => set.add(m))
    return [...set].sort((a, b) => b.localeCompare(a))
  }
  function syncMonthSelect() {
    const select = $('#monthSelect')
    const options = monthOptions()
    select.replaceChildren()
    options.forEach((m) => {
      const opt = el('option', '', `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`)
      opt.value = m
      opt.selected = m === selectedMonth
      select.append(opt)
    })
  }

  /* ---------------- 路由 ---------------- */
  const VIEWS = ['home', 'bills', 'voice', 'agent', 'mine']
  function currentView() {
    const hash = location.hash.replace(/^#\/?/, '')
    return VIEWS.includes(hash) ? hash : 'home'
  }
  function go(view) {
    if (!VIEWS.includes(view)) view = 'home'
    if (location.hash !== `#${view}`) {
      location.hash = view
      return
    }
    applyView(view)
  }
  function applyView(view) {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === view))
    document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.go === view))
    if (view === 'agent' && window.XiaomanAgent) window.XiaomanAgent.enter()
    if (view === 'mine' && window.XiaomanAgent) window.XiaomanAgent.renderDiagnostics()
  }
  window.addEventListener('hashchange', () => applyView(currentView()))

  /* ---------------- 顶部 / 底部 ---------------- */
  document.querySelectorAll('[data-go]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      go(btn.dataset.go)
    })
  })

  $('#monthSelect').addEventListener('change', (e) => {
    selectedMonth = e.target.value
    renderAll()
  })

  /* ---------------- 预算 ---------------- */
  $('#budgetEdit').addEventListener('click', () => {
    const form = $('#budgetForm')
    form.hidden = !form.hidden
    if (!form.hidden) {
      $('#budgetInput').value = budgets[selectedMonth] || ''
      $('#budgetInput').focus()
    }
  })
  $('#budgetCancel').addEventListener('click', () => {
    $('#budgetForm').hidden = true
  })
  $('#budgetForm').addEventListener('submit', (e) => {
    e.preventDefault()
    const raw = $('#budgetInput').value
    const amount = Number(raw)
    if (raw === '' || !Number.isFinite(amount) || amount < 0) return
    if (amount === 0) delete budgets[selectedMonth]
    else budgets[selectedMonth] = amount
    saveBudgets()
    $('#budgetForm').hidden = true
    renderAll()
    toast(amount === 0 ? '已清除本月预算' : `本月预算设为 ${fmt(amount)}`)
  })

  $('#catBudgetEdit').addEventListener('click', () => {
    const form = $('#catBudgetForm')
    form.hidden = !form.hidden
    if (!form.hidden) {
      const select = $('#catBudgetCategory')
      select.replaceChildren()
      CATEGORIES.filter((c) => c !== '工资').forEach((name) => {
        const opt = el('option', '', name)
        opt.value = name
        select.append(opt)
      })
      $('#catBudgetInput').focus()
    }
  })
  $('#catBudgetCancel').addEventListener('click', () => {
    $('#catBudgetForm').hidden = true
  })
  $('#catBudgetForm').addEventListener('submit', (e) => {
    e.preventDefault()
    const name = $('#catBudgetCategory').value
    const amount = Number($('#catBudgetInput').value)
    if (!name || !Number.isFinite(amount) || amount <= 0) return
    const monthMap = categoryBudgets[selectedMonth] || (categoryBudgets[selectedMonth] = {})
    monthMap[name] = amount
    saveCategoryBudgets()
    $('#catBudgetForm').hidden = true
    renderAll()
    toast(`${name} 分类预算设为 ${fmt(amount)}`)
  })

  $('#detailAccessToggle').addEventListener('click', () => {
    setDetailAccess(!detailAccess)
    toast(detailAccess ? '已允许工具查询逐笔账单' : '已关闭详细账单授权')
  })

  $('#recurringToggle').addEventListener('click', () => {
    const form = $('#recurringForm')
    form.hidden = !form.hidden
    if (!form.hidden) $('#recurringName').focus()
  })
  $('#recurringCancel').addEventListener('click', () => {
    $('#recurringForm').hidden = true
  })
  $('#recurringForm').addEventListener('submit', (e) => {
    e.preventDefault()
    const name = $('#recurringName').value.trim()
    const amount = Number($('#recurringAmount').value)
    const day = Math.min(28, Math.max(1, Number($('#recurringDay').value) || 1))
    if (!name || !Number.isFinite(amount) || amount <= 0) return
    recurring.push({
      id: 'r-' + Math.random().toString(36).slice(2, 9),
      name,
      amount,
      category: $('#recurringCategory').value,
      day,
      cycle: 'monthly',
      lastGenerated: '',
    })
    saveRecurring()
    generateRecurring()
    e.target.reset()
    $('#recurringForm').hidden = true
    renderAll()
    toast(`已添加周期账单「${name}」`)
  })
  $('#recurringList').addEventListener('click', (e) => {
    const del = e.target.closest('.rec-del')
    if (!del) return
    recurring = recurring.filter((r) => r.id !== del.dataset.id)
    saveRecurring()
    renderAll()
    toast('已删除周期账单')
  })

  /* ---------------- 账单筛选 / 删除 ---------------- */
  function applyFilters() {
    const q = $('#search').value.trim().toLowerCase()
    const only = $('#filterExpense').dataset.only === '1'
    const root = $('#billsList')
    const rows = [...root.querySelectorAll('.bill')]
    rows.forEach((row) => {
      const match = (!only || row.dataset.type === 'expense') && (!q || row.dataset.search.includes(q))
      row.hidden = !match
    })
    ;[...root.querySelectorAll('.day')].forEach((day) => {
      let next = day.nextElementSibling
      let visible = false
      while (next && !next.classList.contains('day')) {
        if (next.classList.contains('bill') && !next.hidden) visible = true
        next = next.nextElementSibling
      }
      day.hidden = !visible
    })
  }
  $('#search').addEventListener('input', applyFilters)
  $('#filterExpense').addEventListener('click', (e) => {
    const on = e.currentTarget.dataset.only === '1'
    e.currentTarget.dataset.only = on ? '0' : '1'
    e.currentTarget.textContent = on ? '只看支出' : '显示全部'
    applyFilters()
  })

  function toast(text, undo = false) {
    $('#toastText').textContent = text
    $('#undoDelete').hidden = !undo
    const box = $('#toast')
    box.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => box.classList.remove('show'), undo ? 5200 : 2600)
  }
  $('#undoDelete').addEventListener('click', () => {
    if (deletedBill) {
      bills.splice(deletedBill.index, 0, deletedBill.bill)
      deletedBill = null
      save()
      renderAll()
    }
    $('#toast').classList.remove('show')
  })
  $('#billsList').addEventListener('click', (e) => {
    const del = e.target.closest('.deleteBill')
    if (del) {
      const row = del.closest('.bill')
      const index = Number(row.dataset.index)
      deletedBill = { bill: bills[index], index }
      bills.splice(index, 1)
      save()
      renderAll()
      toast('已删除这笔账单', true)
      return
    }
    const row = e.target.closest('.bill')
    if (!row) return
    beginEdit(Number(row.dataset.index))
  })
  $('#recentBills').addEventListener('click', () => go('bills'))

  /* ---------------- 记账表单 ---------------- */
  function renderCategoryPicker() {
    const root = $('#entryCategory')
    root.replaceChildren()
    CATEGORIES.forEach((name) => {
      const btn = el('button', name === entryCategory ? 'active' : '', name)
      btn.type = 'button'
      btn.addEventListener('click', () => {
        entryCategory = name
        renderCategoryPicker()
      })
      root.append(btn)
    })
  }
  function setEntryType(type) {
    entryType = type
    document.querySelectorAll('#entryType .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.type === type))
  }
  document.querySelectorAll('#entryType .seg-btn').forEach((b) => {
    b.addEventListener('click', () => setEntryType(b.dataset.type))
  })

  function resetEntryForm() {
    editingIndex = null
    $('#entryTitle').textContent = '手动填写'
    $('#entryReset').hidden = true
    $('#entryForm').reset()
    $('#entryDate').value = today()
    setEntryType('expense')
    entryCategory = '餐饮'
    renderCategoryPicker()
  }
  $('#entryReset').addEventListener('click', () => {
    resetEntryForm()
    toast('已退出编辑')
  })

  function beginEdit(index) {
    const b = bills[index]
    if (!b) return
    editingIndex = index
    $('#entryTitle').textContent = '编辑账单'
    $('#entryReset').hidden = false
    setEntryType(b.amount > 0 ? 'income' : 'expense')
    $('#entryAmount').value = Math.abs(b.amount)
    $('#entryNote').value = b.name
    $('#entryDate').value = b.date || today()
    entryCategory = CATEGORIES.includes(b.category) ? b.category : '其他'
    renderCategoryPicker()
    go('voice')
    setTimeout(() => $('#entryAmount').focus(), 120)
  }

  $('#entryForm').addEventListener('submit', (e) => {
    e.preventDefault()
    const amount = Number($('#entryAmount').value)
    const date = $('#entryDate').value
    if (!Number.isFinite(amount) || amount <= 0 || !date) return
    const note = $('#entryNote').value.trim() || entryCategory
    const signed = entryType === 'expense' ? -amount : amount
    const wasEditing = editingIndex !== null
    if (wasEditing) {
      const old = bills[editingIndex]
      bills[editingIndex] = {
        ...old,
        date,
        name: note,
        category: entryCategory,
        icon: ICONS[entryCategory],
        amount: signed,
        meta: `${entryType === 'expense' ? '支出' : '收入'} · 已修改`,
      }
    } else {
      bills.unshift({
        date,
        name: note,
        category: entryCategory,
        icon: ICONS[entryCategory],
        amount: signed,
        meta: `${entryType === 'expense' ? '支出' : '收入'} · 刚刚`,
      })
    }
    bills.sort((a, b) => String(b.date).localeCompare(String(a.date)))
    selectedMonth = monthKey(date)
    save()
    resetEntryForm()
    renderAll()
    toast(wasEditing ? '已更新这笔账单' : '记好了，已保存')
    go('home')
  })

  /* ---------------- 语音 ---------------- */
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
  let recognition = null
  let listening = false

  function setVoiceState(text, live = false) {
    $('#voiceState').textContent = text
    const tr = $('#voiceTranscript')
    if (live) tr.classList.add('live')
    else tr.classList.remove('live')
  }

  function fillDraft(draft, source) {
    if (!draft) return
    pendingDraft = draft
    $('#draftCard').hidden = false
    $('#draftSource').textContent = source || '智能体'
    $('#draftAmount').textContent = fmt(draft.amount)
    $('#draftCategory').textContent = draft.category || '其他'
    $('#draftDate').textContent = prettyDate(draft.date)
    $('#draftNote').textContent = draft.note || ''
    $('#draftCard').scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  $('#draftDiscard').addEventListener('click', () => {
    pendingDraft = null
    $('#draftCard').hidden = true
  })
  $('#draftSave').addEventListener('click', () => {
    if (!pendingDraft) return
    applyDraft(pendingDraft)
    pendingDraft = null
    $('#draftCard').hidden = true
  })

  function applyDraft(draft) {
    const amount = Number(draft.amount)
    if (!Number.isFinite(amount) || amount <= 0) return
    const date = draft.date || today()
    bills.unshift({
      date,
      name: draft.note || draft.category || '语音记账',
      category: CATEGORIES.includes(draft.category) ? draft.category : '其他',
      icon: ICONS[draft.category] || '📝',
      amount: draft.direction === 'income' ? amount : -amount,
      meta: `${draft.direction === 'income' ? '收入' : '支出'} · 语音`,
    })
    bills.sort((a, b) => String(b.date).localeCompare(String(a.date)))
    selectedMonth = monthKey(date)
    save()
    renderAll()
    setVoiceState('已记下这笔，接着说下一笔也可以')
    $('#voiceTranscript').textContent = `“${draft.note || draft.category}” ${fmt(amount)} 已入账`
    toast('记好了，已保存')
    go('home')
  }

  function applyBudgetDraft(draft) {
    if (!draft || !Number.isFinite(Number(draft.amount)) || Number(draft.amount) <= 0) return false
    const month = /^\d{4}-\d{2}$/.test(draft.month || '') ? draft.month : selectedMonth
    const amount = Math.round(Number(draft.amount) * 100) / 100
    if (draft.category && CATEGORIES.includes(draft.category)) {
      const map = categoryBudgets[month] || (categoryBudgets[month] = {})
      map[draft.category] = amount
      saveCategoryBudgets()
      toast(`${draft.category} 预算已设为 ${fmt(amount)}`)
    } else {
      budgets[month] = amount
      saveBudgets()
      toast(`${Number(month.slice(5))} 月预算已设为 ${fmt(amount)}`)
    }
    selectedMonth = month
    renderAll()
    return true
  }

  function parseLocal(text) {
    const numberMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:元|块|块钱|圆)?/)
    const amount = numberMatch ? Number(numberMatch[1]) : NaN
    if (!Number.isFinite(amount) || amount <= 0) return null
    const income = /(工资|收入|进账|入账|收到|报销|退款|红包|奖金)/.test(text)
    const map = [
      [/餐|饭|面|粉|咖啡|奶茶|早餐|午饭|晚饭|外卖|吃/, '餐饮'],
      [/地铁|公交|打车|出租|滴滴|骑车|加油|高铁|火车|机票/, '交通'],
      [/买|购|超市|衣服|鞋|日用品|快递/, '购物'],
      [/房租|水费|电费|燃气|物业|宽带/, '居住'],
      [/电影|游戏|演出|门票|唱歌/, '娱乐'],
      [/药|医院|看病|体检/, '医疗'],
      [/工资|薪水|奖金|报销/, '工资'],
    ]
    const category = (map.find(([re]) => re.test(text)) || [null, '其他'])[1]
    let date = today()
    if (/前天/.test(text)) date = shiftDate(-2)
    else if (/昨天|昨晚/.test(text)) date = shiftDate(-1)
    const dayMatch = text.match(/(\d{1,2})\s*号/)
    if (dayMatch) date = `${today().slice(0, 7)}-${String(Number(dayMatch[1])).padStart(2, '0')}`
    const note = text.replace(/[，。,.]/g, ' ').replace(/\d+(\.\d+)?\s*(元|块|块钱|圆)?/g, '').trim().slice(0, 20)
    return {
      direction: income ? 'income' : 'expense',
      amount,
      category,
      note: note || category,
      date,
    }
  }
  function shiftDate(days) {
    const d = new Date()
    d.setDate(d.getDate() + days)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  async function handleSpeech(text) {
    $('#voiceTranscript').textContent = text
    $('#voiceTranscript').classList.add('live')
    setVoiceState('小满正在整理…')
    try {
      if (window.XiaomanAgent && window.XiaomanAgent.available()) {
        const draft = await window.XiaomanAgent.bookkeep(text, ledgerContext())
        if (draft) {
          fillDraft(draft, '智能体整理')
          setVoiceState('确认一下，没问题就入账')
          return
        }
        const reply = window.XiaomanAgent.lastVoiceReply()
        if (reply) {
          setVoiceState(reply.length > 40 ? reply.slice(0, 40) + '…' : reply)
          return
        }
      }
      throw new Error('agent unavailable')
    } catch (err) {
      const draft = parseLocal(text)
      if (draft) {
        fillDraft(draft, '本地规则')
        setVoiceState('智能体没连上，先用本地规则整理')
      } else {
        setVoiceState('没听清金额，再说一次试试')
      }
    }
  }

  function startListening() {
    if (!SpeechRec) {
      setVoiceState('这个浏览器不支持语音识别，请用 Chrome / Edge，或直接手动填写')
      return
    }
    if (listening) {
      recognition && recognition.stop()
      return
    }
    recognition = new SpeechRec()
    recognition.lang = 'zh-CN'
    recognition.interimResults = true
    recognition.continuous = false
    let finalText = ''
    recognition.onstart = () => {
      listening = true
      $('#micBtn').classList.add('listening')
      setVoiceState('正在听… 说完稍等一下', true)
      $('#voiceTranscript').textContent = '…'
    }
    recognition.onresult = (event) => {
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i]
        if (r.isFinal) finalText += r[0].transcript
        else interim += r[0].transcript
      }
      $('#voiceTranscript').textContent = finalText || interim || '…'
    }
    recognition.onerror = (event) => {
      listening = false
      $('#micBtn').classList.remove('listening')
      setVoiceState(event.error === 'not-allowed' ? '麦克风没有权限，请在浏览器里允许后重试' : '没听清，再点一下试试')
    }
    recognition.onend = () => {
      listening = false
      $('#micBtn').classList.remove('listening')
      const text = finalText.trim()
      if (text) handleSpeech(text)
      else setVoiceState('点一下，说出这笔账')
    }
    recognition.start()
  }

  $('#micBtn').addEventListener('click', startListening)
  document.querySelectorAll('#voiceExamples .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.dataset.say
      if (text) handleSpeech(text)
    })
  })

  /* ---------------- 智能体入口（由 harness.js 提供） ---------------- */
  document.querySelectorAll('[data-ask]').forEach((btn) => {
    btn.addEventListener('click', () => {
      go('agent')
      if (window.XiaomanAgent) window.XiaomanAgent.ask(btn.dataset.ask, btn.dataset.mode || 'ask')
    })
  })

  /* ---------------- CSV ---------------- */
  function parseCsv(text) {
    const rows = []
    let row = []
    let field = ''
    let quoted = false
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') {
          field += '"'
          i++
        } else if (c === '"') quoted = false
        else field += c
      } else if (c === '"') quoted = true
      else if (c === ',') {
        row.push(field)
        field = ''
      } else if (c === '\n') {
        row.push(field)
        rows.push(row)
        row = []
        field = ''
      } else if (c !== '\r') field += c
    }
    if (field || row.length) {
      row.push(field)
      rows.push(row)
    }
    return rows
  }

  function exportCsv() {
    const cell = (value) => {
      let text = String(value == null ? '' : value)
      if (/^[=+\-@]/.test(text)) text = "'" + text
      return '"' + text.replaceAll('"', '""') + '"'
    }
    const lines = ['金额,收支类型,商户,分类,时间,来源,备注']
    bills.forEach((b) => {
      lines.push(
        [
          Math.abs(b.amount).toFixed(2),
          b.amount > 0 ? 'income' : 'expense',
          b.name,
          b.category || '其他',
          `${b.date || today()} 00:00:00`,
          '网页',
          b.meta || '',
        ]
          .map(cell)
          .join(','),
      )
    })
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `小满记账-${selectedMonth}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    toast('已导出 CSV')
  }
  $('#exportBtn').addEventListener('click', exportCsv)
  $('#exportBtn2').addEventListener('click', exportCsv)

  $('#importCsvButton').addEventListener('click', () => $('#importCsv').click())
  $('#importCsv').addEventListener('change', async (e) => {
    const file = e.target.files[0]
    if (!file) return
    try {
      const rows = parseCsv((await file.text()).replace(/^\uFEFF/, ''))
      const header = rows.shift().map((v) => v.trim())
      const col = (...names) => {
        for (const n of names) {
          const i = header.indexOf(n)
          if (i >= 0) return i
        }
        return -1
      }
      const amountCol = col('金额')
      const typeCol = col('收支类型', '类型')
      const dateCol = col('时间', '日期')
      const merchantCol = col('商户')
      const categoryCol = col('分类')
      const noteCol = col('备注')
      const sourceCol = col('来源')
      if (amountCol < 0 || typeCol < 0 || dateCol < 0) throw new Error('CSV 至少需要金额、收支类型和日期列')
      const incoming = rows
        .map((r) => {
          const amount = Math.abs(Number(r[amountCol]))
          const rawType = String(r[typeCol] || '').trim().toLowerCase()
          const income = ['收入', 'income', 'in'].includes(rawType)
          const match = String(r[dateCol] || '').trim().match(/^(\d{4}-\d{2}-\d{2})/)
          if (!Number.isFinite(amount) || amount <= 0 || !match) return null
          const category = (categoryCol >= 0 ? r[categoryCol] : '其他') || '其他'
          return {
            date: match[1],
            category,
            name: (noteCol >= 0 ? r[noteCol] : '') || (merchantCol >= 0 ? r[merchantCol] : '') || category,
            meta: `${income ? '收入' : '支出'} · ${(sourceCol >= 0 ? r[sourceCol] : '') || '导入'}`,
            icon: income ? '↗' : ICONS[category] || '📝',
            amount: income ? amount : -amount,
          }
        })
        .filter(Boolean)
      if (!incoming.length) throw new Error('没有找到有效账单')
      bills = [...incoming, ...bills]
      bills.sort((a, b) => String(b.date).localeCompare(String(a.date)))
      selectedMonth = monthKey(incoming[0].date)
      save()
      renderAll()
      toast(`已导入 ${incoming.length} 笔账单`)
    } catch (err) {
      toast(`导入失败：${err.message}`)
    } finally {
      e.target.value = ''
    }
  })

  $('#clearDemo').addEventListener('click', () => {
    const btn = $('#clearDemo')
    if (btn.dataset.armed === '1') {
      localStorage.removeItem('xiaoman-bills')
      localStorage.removeItem('xiaoman-budgets')
      localStorage.removeItem('xiaoman-category-budgets')
      localStorage.removeItem('xiaoman-recurring')
      localStorage.removeItem('xiaoman-agent-detail-access')
      location.reload()
      return
    }
    btn.dataset.armed = '1'
    btn.firstChild.textContent = '再点一次确认清除 '
    toast('这会删除本机所有账单和预算')
    setTimeout(() => {
      btn.dataset.armed = '0'
      btn.firstChild.textContent = '清除本机账单与预算 '
    }, 4000)
  })

  /* ---------------- 版本管理 ---------------- */
  let versionInfo = null

  function renderVersion(info) {
    versionInfo = info
    if (!info) return
    const pill = $('#versionPill')
    const meta = $('#versionMeta')
    const summary = $('#versionSummary')
    const list = $('#changelog')
    const footer = $('#footerVersion')
    if (pill) pill.textContent = `v${info.version} · build ${info.code || 1}`
    if (meta) {
      const date = String(info.releasedAt || '').slice(0, 10).replace(/-/g, '.')
      meta.textContent = `${date} 发布 · ${info.channel || 'local'} 通道`
    }
    if (summary) summary.textContent = info.summary || ''
    if (list) {
      list.replaceChildren()
      const changes = Array.isArray(info.changes) ? info.changes : []
      if (!changes.length) list.append(el('p', 'chart-empty', '这个版本没有记录更新说明。'))
      changes.slice(0, 8).forEach((item) => {
        const row = el('div', 'change-row')
        const tag = el('span', `change-tag ${item.type || 'feat'}`, item.type === 'fix' ? '修复' : item.type === 'perf' ? '优化' : '新增')
        row.append(tag, el('span', '', item.text || ''))
        list.append(row)
      })
    }
    if (footer) footer.textContent = `小满记账 · 网页版 v${info.version} · Harness`
  }

  async function fetchVersion() {
    const res = await fetch(`./version.json?ts=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }

  async function loadVersion() {
    try {
      const info = await fetchVersion()
      renderVersion(info)
      const seen = localStorage.getItem('xiaoman-web-version')
      if (seen && seen !== info.version) toast(`网页版已更新到 v${info.version}`)
      localStorage.setItem('xiaoman-web-version', info.version)
    } catch (err) {
      const meta = $('#versionMeta')
      if (meta) meta.textContent = '版本信息读取失败，请刷新页面重试'
    }
  }

  async function checkUpdate() {
    const btn = $('#checkUpdate')
    if (btn) btn.disabled = true
    try {
      const info = await fetchVersion()
      const current = versionInfo && versionInfo.version
      renderVersion(info)
      if (!current || current === info.version) toast(`已是最新版本 v${info.version}`)
      else toast(`发现新版本 v${info.version}，刷新页面即可使用`)
    } catch (err) {
      toast('检查更新失败：' + err.message)
    } finally {
      if (btn) btn.disabled = false
    }
  }

  async function copyVersion() {
    if (!versionInfo) return
    const lines = [
      `小满记账网页版 v${versionInfo.version}（build ${versionInfo.code || 1}）`,
      `发布日期：${versionInfo.releasedAt || '—'}`,
      versionInfo.summary || '',
      ...(Array.isArray(versionInfo.changes) ? versionInfo.changes.map((c) => `- ${c.text || ''}`) : []),
    ]
    const text = lines.filter(Boolean).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      toast('版本信息已复制')
    } catch {
      const area = el('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.append(area)
      area.select()
      const ok = document.execCommand && document.execCommand('copy')
      area.remove()
      toast(ok ? '版本信息已复制' : '复制失败，请手动选择')
    }
  }

  $('#checkUpdate').addEventListener('click', checkUpdate)
  $('#copyVersion').addEventListener('click', copyVersion)

  /* ---------------- 启动 ---------------- */
  generateRecurring()
  setDetailAccess(detailAccess)
  renderCategoryPicker()
  $('#recurringCategory').replaceChildren(
    ...CATEGORIES.map((name) => {
      const opt = el('option', '', name)
      opt.value = name
      return opt
    }),
  )
  resetEntryForm()
  renderAll()
  applyView(currentView())
  void loadVersion()

  /* ---------------- 对外接口 ---------------- */
  window.Ledger = {
    bills: () => bills,
    month: () => selectedMonth,
    monthLabel: () => `${Number(selectedMonth.slice(5))} 月`,
    context: ledgerContext,
    snapshot: ledgerSnapshot,
    details: ledgerDetails,
    detailAccess: () => detailAccess,
    setDetailAccess,
    applyDraft,
    applyBudgetDraft,
    fillDraft,
    toast,
    go,
    fmt,
    today,
    prettyDate,
    setVoiceState,
    saveBillFromAgent: applyDraft,
  }
})()
