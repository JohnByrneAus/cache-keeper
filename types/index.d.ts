export type CacheEntry = {
  /** When the request that last read or wrote the cache was sent (ms). */
  at: number
  /** How long the cache lives from `at`. */
  ttlMs: number
  model: string
  readTokens: number
  writeTokens: number
}

export type KeepMode = 'ping' | 'compact' | 'off'

export type Settings = {
  mode: KeepMode
  /** Most automatic refreshes in one idle stretch (resets when you type). */
  maxRefreshes: number
}

declare module 'claude-code' {
  interface PluginState {
    'cache-keeper': {
      cache: CacheEntry | null
      now: number
      refreshes: number
      settings: Settings
    }
  }
}
