# cache-keeper

A Claude Code mod that watches your prompt cache. A band above the prompt (and the status line) shows whether the cache is warm and how long until it goes cold, read from each request's real cache usage and TTL (5 minutes or 1 hour). When the session is idle and the cache is about to expire, it refreshes it: by default with a tiny keep-alive fork that re-reads the cached conversation, or with `/compact` if you choose. Refreshes stop after a set number per idle stretch, so it never burns money overnight.

It also registers two cheap subagents, `cache-keeper:light` (Haiku) and `cache-keeper:standard` (Sonnet), and tells a large main model to hand mechanical parts of a task to them and use their reports.

`/cache` shows the state; `/cache ping|compact|off`, `/cache max 5` change the keep-warm behaviour.

## Install

At the prompt of a Claude Code session, type:

```
/plugin install cache-keeper --marketplace johnbyrneaus/cache-keeper
```

Answer `y` to add the marketplace, then pick a scope.

## Use

- The line above the prompt shows whether the cache is warm and how long is left.
- `/cache` shows the current state; `/cache ping`, `/cache compact` or `/cache off` picks how it keeps the cache warm; `/cache max 5` changes how many refreshes it makes per idle stretch.
- A keep-alive ping re-reads the cached conversation (a cache read, roughly 10% of normal input price). `/compact` mode replaces the conversation with a summary instead, which starts a new, smaller cache.

## License

MIT
