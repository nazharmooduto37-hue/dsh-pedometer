/**
 * 计步器 (pedometer) — Host half.
 *
 * 每个会话独立计步：`tool/result` 与 `assistant/message` 各算一步，
 * 步数与「距上一步多久」由会话日志增量扫描得到（只读，不写任何事件）。
 *
 * 「猛踹」：会话在跑且距上一步 ≥5 分钟时，把最近的事件时间线交给当前
 * 最便宜的模型判断「是卡死还是正常等待」，给出依据与建议。同样是
 * 一次性生成，不追加会话事件，不进上下文。
 *
 * Client 通道（同源 HTTP）：
 *   GET  /pedometer/state?session=ID -> { ok, steps, lastAt, lastLabel, events, resetAt, idleMs }
 *   POST /pedometer/reset  { session } -> state
 *   POST /pedometer/kick   { session } -> { ok, text }
 */

export const name = 'pedometer'
export const inject = ['llm', 'webServer', 'sessions']

/** 一步 = 一件事干完了：工具返回，或助手这条消息完成。 */
const STEP_EVENTS = new Set(['tool/result', 'assistant/message'])

const SYSTEM_KICK = [
  '你是"计步器"的卡住分析器。用户是急性子，正盯着一个 AI 编程 agent 干活，',
  '已经 5 分钟没看到新步骤，想知道它到底是卡死、在等什么、还是正常在跑长任务。',
  '',
  '你只看到事件时间线（工具调用、工具结果、助手消息、重试、轮次）。据此输出三行，不要客套：',
  '【判断】卡住 / 正常等待 / 需要干预 —— 选一个，最多再补 15 字理由',
  '【依据】时间线里支撑这个判断的两条事实，一条一句',
  '【建议】最多两句：等多久、或换线路/换方法/停掉重来，给可执行的那一个',
  '',
  '中文，全文不超过 160 字。看不出异常就直说"没异常，在跑长任务"，不要编。',
].join('\n')

const readBody = req => new Promise(resolve => {
  const chunks = []
  req.on('data', chunk => { chunks.push(chunk) })
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  req.on('error', () => resolve(''))
})

const sendJson = (res, status, payload) => {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

const textOf = content => {
  if (!Array.isArray(content)) return ''
  return content
    .map(block => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @param ctx - plugin context exposing `llm`, `webServer`, `sessions`.
 * @param config - row configuration from cordis.patch.yml.
 */
export function apply(ctx, config) {
  const cfg = {
    provider: String(config?.provider ?? '').trim(),
    model: String(config?.model ?? '').trim(),
    maxTokens: Math.max(120, Number(config?.maxTokens ?? 520) || 520),
    timeoutMs: Math.max(5000, Number(config?.timeoutMs ?? 45000) || 45000),
    idleMs: Math.max(30000, Number(config?.idleMs ?? 300000) || 300000),
    window: Math.max(8, Number(config?.eventWindow ?? 24) || 24),
    temperature: Number.isFinite(Number(config?.temperature)) ? Number(config?.temperature) : 0.2,
  }

  /** sessionId -> 增量扫描游标与计数。进程内状态，重启归零。 */
  const counters = new Map()

  const counterOf = id => {
    let state = counters.get(id)
    if (state === undefined) {
      state = { seq: 0, steps: 0, lastAt: 0, lastLabel: '', resetAt: Date.now(), callNames: new Map() }
      counters.set(id, state)
    }
    return state
  }

  const sessionOf = id => {
    try {
      return ctx.sessions.get(id)
    } catch {
      return undefined
    }
  }

  /** 增量推进：只读新的那一段事件，避免每次轮询扫整条日志。 */
  const advance = id => {
    const state = counterOf(id)
    const session = sessionOf(id)
    if (session === undefined) return state
    const total = Number(session.seq ?? 0)
    if (total < state.seq) {
      state.seq = 0
      state.steps = 0
      state.lastAt = 0
      state.lastLabel = ''
    }
    if (total > state.seq) {
      let fresh = []
      try {
        fresh = session.snapshotEvents(state.seq)
      } catch {
        fresh = []
      }
      for (const event of fresh) {
        const type = String(event?.type ?? '')
        const time = Number(event?.time ?? 0)
        if (type === 'tool/call') {
          const callId = String(event?.data?.callId ?? '')
          if (callId !== '') state.callNames.set(callId, String(event?.data?.name ?? 'tool'))
          continue
        }
        if (!STEP_EVENTS.has(type)) continue
        state.steps += 1
        state.lastAt = time || Date.now()
        if (type === 'tool/result') {
          const callId = String(event?.data?.message?.toolCallId ?? '')
          const named = state.callNames.get(callId)
          const inline = String(event?.data?.message?.name ?? '')
          state.lastLabel = `tool · ${named ?? (inline || 'call')}`
          if (callId !== '') state.callNames.delete(callId)
        } else {
          state.lastLabel = 'assistant'
        }
      }
      state.seq = total
    }
    return state
  }

  const viewOf = id => {
    const state = advance(id)
    const session = sessionOf(id)
    const now = Date.now()
    const anchor = state.lastAt > 0 ? state.lastAt : state.resetAt
    return {
      ok: true,
      session: id,
      steps: state.steps,
      lastAt: state.lastAt,
      lastLabel: state.lastLabel,
      resetAt: state.resetAt,
      events: session === undefined ? 0 : Number(session.seq ?? 0),
      idleMs: Math.max(0, now - anchor),
      thresholdMs: cfg.idleMs,
    }
  }

  /** 最近事件压成时间线，供模型判断是否卡住。 */
  const timelineOf = id => {
    const session = sessionOf(id)
    if (session === undefined) return { lines: [], lastAt: 0, pending: [] }
    const total = Number(session.seq ?? 0)
    const from = Math.max(0, total - 400)
    let events = []
    try {
      events = session.snapshotEvents(from).slice(-cfg.window)
    } catch {
      events = []
    }
    const now = Date.now()
    const names = new Map()
    const answered = new Set()
    const lines = []
    for (const event of events) {
      const type = String(event?.type ?? '')
      const time = Number(event?.time ?? 0)
      const ago = time > 0 ? `${Math.round((now - time) / 1000)}s前` : '时间未知'
      let detail = ''
      if (type === 'tool/call') {
        const callId = String(event?.data?.callId ?? '')
        const toolName = String(event?.data?.name ?? 'tool')
        if (callId !== '') names.set(callId, toolName)
        const args = String(event?.data?.arguments ?? '').replace(/\s+/g, ' ').slice(0, 70)
        detail = `${toolName} ${args}`
      } else if (type === 'tool/result') {
        const callId = String(event?.data?.message?.toolCallId ?? '')
        if (callId !== '') answered.add(callId)
        const error = event?.data?.error
        const head = textOf(event?.data?.message?.content).slice(0, 70)
        detail = error ? `ERROR ${String(error.code ?? '')} ${String(error.reason ?? '')}`.trim() : (head || 'ok')
      } else if (type === 'assistant/message') {
        detail = textOf(event?.data?.message?.content).slice(0, 90) || '(空回复)'
      } else if (type === 'step/start' || type === 'step/end' || type === 'turn/start' || type === 'turn/end') {
        detail = `turn ${event?.data?.turn ?? '?'} step ${event?.data?.step ?? '?'}`
      } else if (type === 'llm/retry') {
        detail = '模型请求重试'
      } else if (type === 'user/message') {
        detail = textOf(event?.data?.content).slice(0, 60)
      }
      lines.push(`${ago} ${type}${detail === '' ? '' : ' · ' + detail}`)
    }
    const pending = [...names.entries()]
      .filter(([callId]) => !answered.has(callId))
      .map(([, toolName]) => toolName)
    const lastAt = events.length > 0 ? Number(events[events.length - 1]?.time ?? 0) : 0
    return { lines, lastAt, pending }
  }

  const route = () => {
    if (cfg.provider !== '' && cfg.model !== '') return { provider: cfg.provider, model: cfg.model }
    try {
      const selection = ctx.agentDefaultModel?.currentSelection?.()
      if (selection?.provider && selection?.model) {
        return { provider: String(selection.provider), model: String(selection.model) }
      }
    } catch {
      // 没有默认模型服务时用下面的兜底。
    }
    return { provider: cfg.provider || 'deepseek-account', model: cfg.model || 'deepseek-flash' }
  }

  const reasoningOff = async (provider, model) => {
    try {
      const info = await ctx.llm.resolveModelInfo(provider, model)
      return info?.reasoning?.efforts?.some(effort => effort?.id === 'off') ?? false
    } catch {
      return false
    }
  }

  /** 一次性生成：问模型「它卡住了吗」。不 append 任何会话事件。 */
  const analyze = async (id, view) => {
    const { provider, model } = route()
    const off = await reasoningOff(provider, model)
    const timeline = timelineOf(id)
    const idleSeconds = Math.round(view.idleMs / 1000)
    const userText = [
      `【会话】${id}`,
      `【步数】${view.steps} 步，最后一步：${view.lastLabel || '（还没有完成任何步骤）'}`,
      `【静默】距最后一步 ${idleSeconds} 秒（解锁阈值 ${Math.round(cfg.idleMs / 1000)} 秒）`,
      `【最近事件】共 ${view.events} 条，最后一条在 ${timeline.lastAt > 0 ? Math.round((Date.now() - timeline.lastAt) / 1000) + ' 秒前' : '未知'}`,
      timeline.pending.length > 0 ? `【未返回的工具】${timeline.pending.join('、')}` : '【未返回的工具】无',
      '',
      '【时间线，旧 → 新】',
      ...timeline.lines,
    ].join('\n')

    const signal = AbortSignal.timeout(cfg.timeoutMs)
    const options = {
      provider,
      model,
      sessionId: 'dsh-pedometer',
      messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
      system: SYSTEM_KICK,
      temperature: cfg.temperature,
      maxTokens: cfg.maxTokens,
      signal,
      ...off ? { reasoningEffort: 'off' } : {},
    }
    const parts = new Map()
    let finish
    for await (const chunk of ctx.llm.stream(options)) {
      if (chunk?.type === 'text-delta') {
        const index = Number(chunk.index ?? 0)
        parts.set(index, `${parts.get(index) ?? ''}${String(chunk.text ?? '')}`)
      } else if (chunk?.type === 'block-end' && chunk.block?.type === 'text') {
        const index = Number(chunk.index ?? 0)
        if (!parts.has(index)) parts.set(index, String(chunk.block.text ?? ''))
      } else if (chunk?.type === 'finish') {
        finish = chunk.reason
      }
    }
    const text = [...parts.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(entry => entry[1])
      .join('')
      .trim()
    if (text === '') {
      const reason = finish?.kind === 'error' ? (finish.failure?.message ?? '模型调用失败')
        : finish?.kind === 'aborted' ? '调用超时'
          : '模型未返回正文'
      throw new Error(reason)
    }
    return text
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/pedometer',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const path = url.pathname
      try {
        if (path === '/pedometer/live' && req.method === 'GET') {
          let ids = []
          try {
            ids = ctx.sessions.list().map(session => ({ id: String(session.id), seq: Number(session.seq ?? 0) }))
          } catch (error) {
            ids = [{ error: error instanceof Error ? error.message : String(error) }]
          }
          sendJson(res, 200, { ok: true, count: ids.length, sessions: ids })
          return
        }
        if (path === '/pedometer/state' && (req.method === 'GET' || req.method === 'HEAD')) {          const id = url.searchParams.get('session') ?? ''
          if (id === '') { sendJson(res, 400, { ok: false, message: 'session required' }); return }
          sendJson(res, 200, viewOf(id))
          return
        }
        if (path === '/pedometer/reset' && req.method === 'POST') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const id = String(body?.session ?? '')
          if (id === '') { sendJson(res, 400, { ok: false, message: 'session required' }); return }
          const state = counterOf(id)
          const session = sessionOf(id)
          state.seq = session === undefined ? state.seq : Number(session.seq ?? 0)
          state.steps = 0
          state.lastAt = 0
          state.lastLabel = ''
          state.resetAt = Date.now()
          sendJson(res, 200, viewOf(id))
          return
        }
        if (path === '/pedometer/kick' && req.method === 'POST') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const id = String(body?.session ?? '')
          if (id === '') { sendJson(res, 400, { ok: false, message: 'session required' }); return }
          const view = viewOf(id)
          if (view.idleMs < cfg.idleMs) {
            sendJson(res, 200, { ok: false, message: `还没到 ${Math.round(cfg.idleMs / 60000)} 分钟，先看着`, state: view })
            return
          }
          const text = await analyze(id, view)
          sendJson(res, 200, { ok: true, text, state: view })
          return
        }
        sendJson(res, 404, { ok: false, message: 'not-found' })
      } catch (error) {
        sendJson(res, 200, { ok: false, message: error instanceof Error ? error.message : String(error) })
      }
    },
  }), 'pedometer: http routes')
}
