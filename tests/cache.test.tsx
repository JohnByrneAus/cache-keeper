import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'cache-keeper',
  component: 'AbovePrompt',
  props: { hasSurvey: false },
} as const

test('band says cold before any request', async $ => {
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as never)
    expect((await ui.find({ type: 'Text', text: /cold/ }))?.text).toBe('○ Prompt cache cold')
    await ui.unmount()
  }
})

test('band shows time left once a request has used the cache', async ($, on) => {
  on('state.get', (_, e, next) =>
    (e as { key: string }).key === 'cache'
      ? { value: { value: { at: 0, ttlMs: 300_000, model: 'm', readTokens: 10, writeTokens: 0 }, version: 1 } }
      : (e as { key: string }).key === 'now'
        ? { value: { value: 60_000, version: 1 } }
        : next(e),
  )
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toBe(' 4:00 left')
  await ui.unmount()
})
