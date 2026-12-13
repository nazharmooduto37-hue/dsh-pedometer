/**
 * 计步器 — browser half (Web + DSH Desktop).
 *
 * 一条常驻在输入框上方的极简状态条：
 *   `步 12 · 40s 前 · 猛踹 · 重置`
 * 每个会话各算各的；「猛踹」在会话进行中且 5 分钟没加步时解锁，
 * 点了先放鸭子/鸡/狗三声尖叫，再开卡片问模型「它卡了吗」。
 */

window.__ModuleLoader__.load({
  id: '@local/pedometer',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'pedometer'
    const zh = {
      steps: '步',
      idle: '前',
      none: '还没走',
      kick: '猛踹',
      locked: '会话在跑、且 5 分钟没加步才解锁',
      reset: '重置',
      done: '焕然一新',
      kicked: '猛踹中…',
      failed: '问不出来',
      close: '关闭',
      again: '再踹一次',
      hint: '卡住分析 · 不进上下文',
      empty: '先让它走两步',
    }
    const en = {
      steps: 'steps',
      idle: 'ago',
      none: 'no steps yet',
      kick: 'Kick',
      locked: 'unlocks while running and 5 min without a step',
      reset: 'Reset',
      done: 'fresh',
      kicked: 'Kicking…',
      failed: 'No answer',
      close: 'Close',
      again: 'Kick again',
      hint: 'stall analysis · not added to context',
      empty: 'let it take a few steps first',
    }

    const CSS = `
.pd-strip{width:100%;max-width:var(--dsh-composer-card-max-width,760px);margin:0 auto;padding:0 4px 2px}
.pd-bar{position:relative;overflow:hidden;display:flex;align-items:center;gap:6px;font-family:var(--dsw-font-family,system-ui,-apple-system,"Segoe UI",sans-serif);font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8b8b8b);user-select:none}
.pd-steps{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#a8a8a8)}
.pd-steps b{font-size:13px;color:var(--dsw-alias-label-primary,#e8e8e8)}
.pd-dot{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.5}
.pd-idle{font-variant-numeric:tabular-nums;min-width:44px}
.pd-idle.pd-hot{color:var(--dsw-alias-state-warning-primary,#e0b341)}
.pd-btn{border:0;background:transparent;color:inherit;font:inherit;padding:0 5px;border-radius:5px;cursor:pointer}
.pd-btn:hover{background:rgba(255,255,255,.08);color:var(--dsw-alias-label-primary,#e8e8e8)}
.pd-kick{color:var(--dsw-alias-label-tertiary,#8b8b8b);border:1px solid transparent}
.pd-kick.pd-on{color:var(--dsw-alias-state-error-primary,#ff6b6b);border-color:rgba(255,107,107,.42);background:rgba(255,107,107,.1)}
.pd-kick.pd-on:hover{background:rgba(255,107,107,.2)}
.pd-kick:disabled{cursor:default;opacity:.55}
.pd-sweep{position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 10%,rgba(226,236,255,.85) 48%,transparent 72%);transform:translateX(-130%);animation:pd-sweep 1.15s ease-out 1}
@keyframes pd-sweep{from{transform:translateX(-130%)}to{transform:translateX(130%)}}
.pd-modal{position:fixed;inset:0;z-index:2147482000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.42);backdrop-filter:blur(2px)}
.pd-card{width:520px;max-width:calc(100vw - 32px);max-height:min(70vh,560px);display:flex;flex-direction:column;border-radius:14px;background:var(--dsw-alias-bg-elevated,var(--dsw-alias-bg-base,#1d1d1f));border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));box-shadow:0 20px 60px rgba(0,0,0,.5);overflow:hidden;font-family:var(--dsw-font-family,system-ui,-apple-system,"Segoe UI",sans-serif)}
.pd-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));font-size:12px;color:var(--dsw-alias-label-tertiary,#8b8b8b)}
.pd-title{font-size:13px;font-weight:600;color:var(--dsw-alias-state-error-primary,#ff6b6b)}
.pd-body{padding:12px 14px;overflow:auto;font-size:13px;line-height:1.75;color:var(--dsw-alias-label-primary,#e8e8e8);white-space:pre-wrap;word-break:break-word;user-select:text}
.pd-foot{display:flex;justify-content:flex-end;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.pd-action{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));background:transparent;color:var(--dsw-alias-label-primary,#e8e8e8);border-radius:7px;padding:5px 12px;font-size:12.5px;cursor:pointer}
.pd-action:hover{background:rgba(255,255,255,.08)}
.pd-action.pd-primary{background:var(--dsw-alias-state-business-primary,#4d7cff);border-color:transparent;color:#fff}
.pd-dim{color:var(--dsw-alias-label-tertiary,#8b8b8b)}
`

    const poll = id => fetch(`/pedometer/state?session=${encodeURIComponent(id)}`, { cache: 'no-store' })
      .then(response => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .catch(() => null)

    const post = (path, body) => fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(response => response.json()).catch(error => ({ ok: false, message: String(error && error.message) }))

    const tr = (t, key) => {
      try {
        const value = typeof t === 'function' ? t(key) : undefined
        if (typeof value === 'string' && value !== '' && value !== key) return value
      } catch {
        // 语言表未就绪时用中文兜底。
      }
      return zh[key] ?? key
    }

    const formatIdle = ms => {
      if (!Number.isFinite(ms) || ms < 0) return '—'
      const seconds = Math.floor(ms / 1000)
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
      return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
    }

    // ---------------------------------------------------------------- sounds

    /** 三声尖叫都用 WebAudio 现场合成，不塞音频文件。 */
    const shriek = () => {
      const AudioCtor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : undefined
      if (AudioCtor === undefined) return
      let audio
      try {
        audio = new AudioCtor()
      } catch {
        return
      }
      if (audio.state === 'suspended') void audio.resume()
      const now = audio.currentTime
      const master = audio.createGain()
      master.gain.value = 0.9
      master.connect(audio.destination)

      const blip = (startAt, duration, type, from, to, q, gain) => {
        const osc = audio.createOscillator()
        const filter = audio.createBiquadFilter()
        const envelope = audio.createGain()
        osc.type = type
        osc.frequency.setValueAtTime(from, startAt)
        osc.frequency.exponentialRampToValueAtTime(to, startAt + duration)
        filter.type = 'bandpass'
        filter.frequency.value = (from + to) / 2
        filter.Q.value = q
        envelope.gain.setValueAtTime(0.0001, startAt)
        envelope.gain.exponentialRampToValueAtTime(gain, startAt + duration * 0.22)
        envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)
        osc.connect(filter)
        filter.connect(envelope)
        envelope.connect(master)
        osc.start(startAt)
        osc.stop(startAt + duration + 0.02)
      }

      // 鸭子：两声下滑的锯齿嘎嘎
      blip(now + 0.02, 0.17, 'sawtooth', 980, 430, 6, 0.28)
      blip(now + 0.24, 0.15, 'sawtooth', 900, 400, 6, 0.24)
      // 鸡：短促高频尖叫，两句
      blip(now + 0.5, 0.1, 'square', 2400, 1150, 3, 0.2)
      blip(now + 0.64, 0.09, 'square', 2600, 1300, 3, 0.18)
      // 狗：低频两声「汪」
      blip(now + 0.86, 0.19, 'sawtooth', 260, 120, 2, 0.34)
      blip(now + 1.12, 0.17, 'sawtooth', 240, 110, 2, 0.3)
      window.setTimeout(() => { try { void audio.close() } catch { /* 已关闭 */ } }, 1800)
    }

    // --------------------------------------------------------------- surface

    function KickModal({ status, text, error, t, onClose, onRetry }) {
      const busy = status === 'loading'
      return h('div', { className: 'pd-modal', onClick: event => { if (event.target === event.currentTarget) onClose() } },
        h('div', { className: 'pd-card', role: 'dialog', 'aria-label': tr(t, 'kick') }, [
          h('div', { key: 'head', className: 'pd-head' }, [
            h('span', { key: 'title', className: 'pd-title' }, tr(t, 'kick')),
            h('span', { key: 'hint' }, tr(t, 'hint')),
          ]),
          h('div', { key: 'body', className: 'pd-body' },
            busy ? h('span', { className: 'pd-dim' }, tr(t, 'kicked'))
              : error !== '' ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary,#ff6b6b)' } }, `${tr(t, 'failed')}：${error}`)
                : text),
          h('div', { key: 'foot', className: 'pd-foot' }, [
            h('button', { key: 'retry', type: 'button', className: 'pd-action', onClick: onRetry, disabled: busy }, tr(t, 'again')),
            h('button', { key: 'close', type: 'button', className: 'pd-action pd-primary', onClick: onClose }, tr(t, 'close')),
          ]),
        ]))
    }

    function Strip(props) {
      // 座位没注入 useSession 时不渲染，避免整条输入区被一个异常组件顶掉。
      if (typeof props.useSession !== 'function') return null
      return h(StripInner, props)
    }

    function StripInner({ useSession, t }) {
      const sessionId = useSession(snapshot => snapshot.sessionId)
      const running = useSession(snapshot => snapshot.running)
      const [state, setState] = React.useState(null)
      const [clock, setClock] = React.useState(Date.now())
      const [sweeping, setSweeping] = React.useState(false)
      const [modal, setModal] = React.useState({ open: false, status: 'idle', text: '', error: '' })

      React.useEffect(() => {
        if (sessionId === undefined || sessionId === null) return
        let alive = true
        const tick = () => {
          void poll(String(sessionId)).then(next => { if (alive && next !== null) setState(next) })
        }
        tick()
        const timer = window.setInterval(tick, 1200)
        return () => { alive = false; window.clearInterval(timer) }
      }, [sessionId])

      React.useEffect(() => {
        const timer = window.setInterval(() => setClock(Date.now()), 250)
        return () => window.clearInterval(timer)
      }, [])

      const threshold = state?.thresholdMs ?? 300000
      const anchor = state !== null && state.lastAt > 0 ? state.lastAt : (state?.resetAt ?? clock)
      const idle = Math.max(0, clock - anchor)
      const unlocked = running === true && idle >= threshold
      const steps = state?.steps ?? 0
      const stepsLabel = typeof steps === 'number' ? steps : 0

      const doReset = () => {
        if (sessionId === undefined || sessionId === null) return
        void post('/pedometer/reset', { session: String(sessionId) }).then(next => {
          if (next && next.ok !== false) setState(next)
          setSweeping(true)
          window.setTimeout(() => setSweeping(false), 1200)
        })
      }

      const doKick = () => {
        if (sessionId === undefined || sessionId === null) return
        shriek()
        setModal({ open: true, status: 'loading', text: '', error: '' })
        void post('/pedometer/kick', { session: String(sessionId) }).then(next => {
          if (next && next.ok === true) {
            setModal({ open: true, status: 'ready', text: String(next.text ?? ''), error: '' })
            if (next.state) setState(next.state)
            return
          }
          setModal({ open: true, status: 'error', text: '', error: String(next?.message ?? '未知原因') })
        })
      }

      React.useEffect(() => {
        if (!modal.open) return
        const onKey = event => { if (event.key === 'Escape') setModal(current => ({ ...current, open: false })) }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [modal.open])

      const idleHot = idle >= threshold

      return h('div', { className: 'pd-strip' }, [
        h('style', { key: 'css' }, CSS),
        h('div', { key: 'bar', className: 'pd-bar' }, [
          h('span', { key: 'steps', className: 'pd-steps' }, [h('b', { key: 'n' }, String(stepsLabel)), ` ${tr(t, 'steps')}`]),
          h('span', { key: 'd1', className: 'pd-dot' }),
          h('span', {
            key: 'idle',
            className: `pd-idle${idleHot ? ' pd-hot' : ''}`,
            title: state?.lastLabel === '' || state === null ? tr(t, 'none') : `最后一步 ${state.lastLabel}`,
          }, `${formatIdle(idle)} ${tr(t, 'idle')}`),
          state !== null && state.lastLabel !== '' ? h('span', { key: 'label', className: 'pd-dim' }, state.lastLabel) : null,
          h('span', { key: 'spacer', style: { flex: '1 1 auto' } }),
          h('button', {
            key: 'kick',
            type: 'button',
            className: `pd-btn pd-kick${unlocked ? ' pd-on' : ''}`,
            disabled: !unlocked || modal.status === 'loading',
            title: unlocked ? tr(t, 'kick') : tr(t, 'locked'),
            onClick: doKick,
          }, modal.status === 'loading' ? tr(t, 'kicked') : tr(t, 'kick')),
          h('button', { key: 'reset', type: 'button', className: 'pd-btn', onClick: doReset, title: tr(t, 'reset') }, tr(t, 'reset')),
          sweeping ? h('span', { key: 'sweep', className: 'pd-sweep' }) : null,
        ]),
        modal.open ? h(KickModal, {
          key: 'modal',
          status: modal.status,
          text: modal.text,
          error: modal.error,
          t,
          onClose: () => setModal(current => ({ ...current, open: false })),
          onRetry: doKick,
        }) : null,
      ])
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'pedometer: dictionaries')
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'pedometer-strip',
          order: 42,
          locale: NS,
        }, Strip))
      },
    }
  },
})
