import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CacheEntry, KeepMode, Settings } from '../types'

const P = 'cache-keeper'
const FIVE_MIN = 5 * 60_000
const ONE_HOUR = 60 * 60_000
const TICK_MS = 5_000
const DEFAULTS: Settings = { mode: 'ping', maxRefreshes: 3 }

const cache = atom({ plugin: 'cache-keeper', key: 'cache' } as const, null)
const now = atom({ plugin: 'cache-keeper', key: 'now' } as const, 0)
const refreshes = atom({ plugin: 'cache-keeper', key: 'refreshes' } as const, 0)
const settings = atom({ plugin: 'cache-keeper', key: 'settings' } as const, DEFAULTS)

const KEEPALIVE_PROMPT =
  'Cache keep-alive ping from the cache-keeper mod. You have no tools. ' +
  'Reply with the single word "ok" straight away, without thinking it over.'

/** Refresh this long before expiry: 30 s on a 5-minute cache, 90 s on a 1-hour one. */
const leadMs = (ttlMs: number) => (ttlMs >= ONE_HOUR ? 90_000 : 30_000)

const fmt = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

const ttlOf = (u: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number }, prev: number) =>
  (u.ephemeral_1h_input_tokens ?? 0) > 0 ? ONE_HOUR : (u.ephemeral_5m_input_tokens ?? 0) > 0 ? FIVE_MIN : prev

const tierOf = (model: string) =>
  /haiku/i.test(model) ? 'small' : /sonnet/i.test(model) ? 'mid' : 'large'

const DELEGATION_LARGE = `# Delegating to cheaper models (cache-keeper mod)
You are running on a large, expensive model. When part of a task is mechanical or low-judgement, hand that part to a subagent on a cheaper model with the Agent tool, then use its report:
- \`cache-keeper:light\` (Haiku): searching or listing files, reading and summarising files or logs, fetching and summarising a web page, renaming, formatting, boilerplate, running a command and reporting its output.
- \`cache-keeper:standard\` (Sonnet): routine, well-specified code changes, writing straightforward tests, small refactors whose design is already decided.
Keep for yourself: planning, architecture, ambiguous requirements, subtle debugging, security-sensitive work, and reviewing what a subagent hands back. Give each subagent a self-contained prompt (paths, goal, what to report) since it does not see this conversation. Do not delegate a step that is quicker to do directly than to describe.`

const DELEGATION_MID = `# Delegating to cheaper models (cache-keeper mod)
When part of a task is purely mechanical (searching files, summarising files or logs, boilerplate, running a command and reporting output), you may hand it to the \`cache-keeper:light\` subagent (Haiku) with the Agent tool and use its report. Give it a self-contained prompt. Do not delegate what is quicker to do directly.`

const SUBAGENT_PROMPT = (role: string) => `You are a ${role} subagent working for a more capable parent agent. Do exactly the task in your prompt, efficiently, using the tools you have. Do not widen the scope or redesign anything. Finish with a concise report the parent can act on: what you did, what you found (with file paths and line numbers where relevant), and anything that blocked you or looked wrong. If the task needs judgement beyond its instructions, say so in the report instead of guessing.`

// Module state: starts over on a reload, which is fine for these.
let busy = false
let refreshing = false

async function loadSettings($: EngineInterface): Promise<Settings> {
  try {
    const stored = (await $.store.get('settings')) as Partial<Settings> | undefined
    return { ...DEFAULTS, ...(stored ?? {}) }
  } catch {
    return DEFAULTS
  }
}

async function refresh($: EngineInterface, entry: CacheEntry, mode: KeepMode) {
  refreshing = true
  try {
    await update($, refreshes, n => n + 1)
    if (mode === 'compact') {
      $.ui.toast('Cache about to go cold: running /compact')
      const r = await $.session.compact()
      if ('skip' in r && r.skip) $.ui.toast(`Compact skipped: ${r.skip}`)
      // The transcript is now a summary: the next request writes a new, smaller cache.
      await update($, cache, () => null)
      return
    }
    const at = await $.clock.now()
    const r = await $.model.fork({ prompt: KEEPALIVE_PROMPT })
    if (!('usage' in r) || !r.usage) {
      $.ui.toast(`Cache keep-alive failed (${'reason' in r ? r.reason : 'no response'})`)
      return
    }
    const read = r.usage.cache_read_input_tokens
    const write = r.usage.cache_creation_input_tokens
    if (read === 0 && write === 0) {
      await update($, cache, () => null)
      return
    }
    await update($, cache, () => ({
      ...entry,
      at,
      ttlMs: ttlOf(r.usage as never, entry.ttlMs),
      readTokens: read,
      writeTokens: write,
    }))
  } finally {
    refreshing = false
  }
}

async function tick($: EngineInterface) {
  const t = await $.clock.now()
  await update($, now, () => t)
  const entry = await read($, cache)
  if (!entry) {
    $.ui.status('cache: cold')
    return
  }
  const left = entry.at + entry.ttlMs - t
  if (left <= 0) {
    $.ui.status('cache: cold')
    await update($, cache, () => null)
    $.ui.toast('Prompt cache went cold')
    return
  }
  $.ui.status(`cache: warm ${fmt(left)}`)
  const { mode, maxRefreshes } = (await read($, settings)) as Settings
  if (mode === 'off' || busy || refreshing || left > leadMs(entry.ttlMs)) return
  if ((await read($, refreshes)) >= maxRefreshes) return
  void refresh($, entry, mode)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const s = await loadSettings($)
    await update($, settings, () => s)
    await $.command.register({
      name: 'cache',
      description: 'Prompt cache keeper: /cache [ping|compact|off] [max N]',
    })
    for (const [name, role, model] of [
      ['light', 'fast, low-cost (Haiku)', 'haiku'],
      ['standard', 'mid-tier (Sonnet)', 'sonnet'],
    ] as const) {
      try {
        await $.agent.register({
          name,
          description:
            name === 'light'
              ? 'Cheap Haiku worker for mechanical work: searching files, summarising files/logs/pages, boilerplate, running commands and reporting output.'
              : 'Mid-cost Sonnet worker for routine, well-specified code changes, straightforward tests and small decided refactors.',
          prompt: SUBAGENT_PROMPT(role),
          model,
        })
      } catch (err) {
        $.ui.log(`${P}: could not register ${name} agent: ${String(err)}`)
      }
    }
    $.clock.every(TICK_MS, () => void tick($))
    return next(e)
  })

  // Track the main thread's cache from each request's usage.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)
    const at = await $.clock.now()
    const result = yield* next(e)
    const u = result.usage
    if (u && u.cache_read_input_tokens + u.cache_creation_input_tokens > 0) {
      const prev = await read($, cache)
      await update($, cache, () => ({
        at,
        ttlMs: ttlOf(u, prev?.ttlMs ?? FIVE_MIN),
        model: u.model,
        readTokens: u.cache_read_input_tokens,
        writeTokens: u.cache_creation_input_tokens,
      }))
    }
    return result
  })

  on('turn.start', ($, e, next) => {
    if (!e.agentId) busy = true
    return next(e)
  })
  on('turn.complete', ($, e, next) => {
    if (!e.agentId) busy = false
    return next(e)
  })

  // Your own message resets the refresh budget, so keep-alives stop after a long absence.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'composer') await update($, refreshes, () => 0)
    return next(e)
  })

  on('command.run', { command: 'cache' }, async ($, e) => {
    const words = e.args.trim().toLowerCase().split(/\s+/).filter(Boolean)
    let s = (await read($, settings)) as Settings
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      if (w === 'ping' || w === 'compact' || w === 'off') s = { ...s, mode: w }
      else if (w === 'on') s = { ...s, mode: 'ping' }
      else if (w === 'max' && /^\d+$/.test(words[i + 1] ?? '')) s = { ...s, maxRefreshes: Number(words[++i]) }
    }
    await update($, settings, () => s)
    try {
      await $.store.set('settings', s)
    } catch {}
    const entry = await read($, cache)
    const t = await $.clock.now()
    const state = entry
      ? `warm, ${fmt(entry.at + entry.ttlMs - t)} left (${entry.ttlMs >= ONE_HOUR ? '1h' : '5m'} TTL, last read ${entry.readTokens.toLocaleString()} tokens)`
      : 'cold'
    return {
      text: `Prompt cache: ${state}. Keep-warm: ${s.mode}, up to ${s.maxRefreshes} refreshes per idle stretch (${await read($, refreshes)} used).`,
    }
  })

  // Tell the main model to farm out low-judgement work to cheaper subagents.
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!e.tools.includes('Agent')) return r
    const tier = tierOf(e.model)
    if (tier === 'small') return r
    const text = tier === 'large' ? DELEGATION_LARGE : DELEGATION_MID
    return { sections: [...r.sections, { id: `${P}:delegation`, text, scope: 'session' as const }] }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const entry = await read($, cache)
    const t = await read($, now)
    const s = (await read($, settings)) as Settings
    const used = await read($, refreshes)
    const left = entry ? entry.at + entry.ttlMs - t : 0
    if (!entry || left <= 0) {
      return (
        <Box>
          <Text color="gray">○ Prompt cache cold</Text>
          <Text dimColor> · next message re-writes the cache</Text>
        </Box>
      )
    }
    const soon = left <= leadMs(entry.ttlMs) * 2
    return (
      <Box>
        <Text color={soon ? 'yellow' : 'green'}>● Prompt cache warm</Text>
        <Text> {fmt(left)} left</Text>
        <Text dimColor>
          {' '}
          · {entry.ttlMs >= ONE_HOUR ? '1h' : '5m'} TTL · keep-warm {s.mode}
          {s.mode === 'off' ? '' : ` ${used}/${String(s.maxRefreshes)}`}
        </Text>
      </Box>
    )
  })
}
