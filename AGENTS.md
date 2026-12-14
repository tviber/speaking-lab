# Speaking Lab engineering rules

- Svelte 5 runes and Vite only. Use Vercel UI SDK behaviors for shared
  interaction primitives. Prefer `$derived` over effects that copy state.
  Keep rows keyed, page large lists and keep audio playback state local.
- Bun/Hono is a single same-origin app. No ORM, extra frontend server,
  unbounded history endpoints, or global audio recalculation in read paths.
- Keep protocols and pure metric logic independent of UI and persistence.
  New metric policies need a version, deterministic tests and explicit
  comparability rules. Missing evidence is never a zero score.
- Stream originals with byte/duration limits and use the durable serial worker.
  Preserve machine originals, revisions and provenance; deleting user media or
  transcript text must remove evidence derived from it. Never send audio to the
  configured LLM or text without consent.
- Add observable regression tests. Before shipping run `bun run build`,
  `bun test`, and `bun run test:e2e`. Include a scale fixture for changes to
  list/segment queries. Don't change thresholds or fixtures just to make CI pass.
