<script lang="ts">
  import { onMount } from 'svelte'
  import { Tabs, TabsList, TabsTab, TabsPanel } from '@ui-sdk/svelte/tabs'
  import type { RecordingDetail, Recording, Transcript, Span, Interval } from '../../../packages/protocol'
  import { api, date, captures, tasks, recordingPath, send, type Selection } from '../api'
  import { operation } from '../requests.svelte'
  import Segments from './Segments.svelte'
  import Edit from './Edit.svelte'
  import Metrics from './Metrics.svelte'
  import Player from '../Player.svelte'
  import Remove from '../Remove.svelte'

  let { id, initialVersion, choose }: { id: string; initialVersion: string; choose: (value: Selection) => void } = $props()
  const path = $derived(recordingPath + '/' + id)
  const request = operation()
  let detail = $state.raw<RecordingDetail>()
  let selected = $state('')
  let current = $derived(detail?.transcripts.find(t => t.id === selected))
  let pending = $derived(detail?.status === 'processing' || detail?.status === 'queued')
  let player = $state<Player>()
  let timer: number
  let disposed = false
  let draft = $state.raw<Span>()
  let editing = $state(false)
  let refreshSegments = $state(0)
  const play = (interval: Interval) => player?.play(interval)

  function poll() {
    window.clearTimeout(timer)
    if (!disposed && pending) timer = window.setTimeout(() => request.run(async () => {
      const result = await api<Pick<Recording, 'status' | 'error'>>(path + '/status')
      if (result.status === 'processing' || result.status === 'queued') poll()
      else await load()
    }), 1300)
  }
  async function load(transcriptId?: string) {
    detail = await api<RecordingDetail>(path)
    selected = detail.transcripts.find(t => t.id === (transcriptId ?? initialVersion))?.id
      ?? detail.transcriptId ?? detail.transcripts[0]?.id ?? ''
    poll()
  }
  function update(transcript: Transcript) {
    if (detail) detail = { ...detail, transcripts: detail.transcripts.map(t => t.id === transcript.id ? transcript : t) }
  }
  function importFile(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    const form = event.currentTarget
    const file = new FormData(form).get('transcript')
    if (!(file instanceof File)) return
    void request.run(async () => {
      if (file.size > 8 * 1024 * 1024) throw new Error('转录文件不能超过 8 MiB。')
      const result = await api<Transcript>(path + '/transcripts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: file,
      })
      await load(result.id)
      form.reset()
    })
  }
  function add() {
    if (!detail?.durationMs || !player) return
    const startMs = Math.min(player.position(), detail.durationMs - 1)
    draft = { startMs, endMs: Math.min(startMs + 10000, detail.durationMs), speaker: detail.capture === 'headset' ? 'user' : 'unknown', overlap: false, text: '' }
  }
  async function save(span: Span) {
    if (!detail) return
    if (!current) {
      const result = await send<Transcript>(path + '/transcripts', {
        engine: 'manual', model: 'human', version: '1', sha256: detail.sha256, spans: [span],
      })
      await load(result.id)
    } else {
      const result = await send<{ transcript: Transcript }>(path + '/transcripts/' + current.id + '/segments', {
        revision: current.revision, ...span,
      })
      update(result.transcript)
      refreshSegments++
    }
    draft = undefined
  }
  onMount(() => {
    void request.run(() => load())
    return () => { disposed = true; window.clearTimeout(timer) }
  })
</script>

<a href="#recordings">← 全部录音</a>
{#if request.error}
  <p class="error" role="alert">{request.error} <button class="plain" onclick={() => request.run(() => load())}>重新读取</button></p>
{/if}
{#if detail}
  <div class="heading">
    <div>
      <h1>{detail.name}</h1>
      <p>{date(detail.createdAt)} · {captures[detail.capture]} · {detail.task ? tasks[detail.task] : '自由聊天'}</p>
    </div>
  </div>
  <section class="panel stack">
    {#if pending}<p role="status">正在处理录音，可离开此页，任务会继续。</p>
    {:else if detail.status === 'failed'}
      <p class="error" role="alert">{detail.error ?? '处理失败。'}</p>
      <button class="fit" disabled={request.busy || editing || !!draft} onclick={() => request.run(async () => {
        await send(path + '/retry')
        await load()
      })}>重试处理</button>
    {/if}
    {#if detail.durationMs && !pending}
      <Player {id} bind:this={player} />
      <div class="row">
        <a href={path + '/original'} download>下载原音</a>
        {#if current}
          {@const exportPath = path + '/transcripts/' + current.id + '/export'}
          <a href={exportPath} download>校对稿 JSON</a>
          <a href={exportPath + '?raw=1'} download>原始转录 JSON</a>
        {/if}
      </div>
      <details open={!current}>
        <summary>导入逐字转录</summary>
        <p class="muted">选择与本录音匹配的 JSON。不同模型的结果并存，不覆盖之前的校对。</p>
        <form class="row" onsubmit={importFile}>
          <label class="grow">转录 JSON<input name="transcript" type="file" accept=".json,application/json" required /></label>
          <button disabled={request.busy || editing || !!draft}>导入转录</button>
        </form>
        <small>SHA-256 · {detail.sha256}</small>
      </details>
      {#if detail.transcripts.length}
        <label>转录版本<select disabled={editing || !!draft} bind:value={selected}>
          {#each detail.transcripts as t (t.id)}<option value={t.id}>{t.engine} · {t.model} · {t.version}</option>{/each}
        </select></label>
        {#if detail.transcripts.length > 1}
          <details>
            <summary>比较各版本</summary>
            {#each detail.transcripts as t (t.id)}
              <p>{t.model} · {t.version}：{t.metric?.words ?? 0} 词，{t.metric?.wpm?.toFixed(1) ?? '—'} WPM，{t.metric?.pausesPer100?.toFixed(1) ?? '—'} 次停顿 / 百词</p>
            {/each}
          </details>
        {/if}
      {/if}
      {#if draft}
        <Edit initial={draft} duration={detail.durationMs} {save} {play} cancel={() => { draft = undefined }} />
      {:else}
        <button class="fit" disabled={editing || request.busy} onclick={add}>从播放位置添加片段</button>
      {/if}
    {/if}
  </section>
  {#if current && detail.durationMs && !pending}
    {#key current.id + ':' + current.revision}<Metrics recording={detail} transcript={current} {play} />{/key}
    <section class="panel">
      {#key current.id + ':' + refreshSegments}
        <Tabs defaultValue="review">
          <TabsList aria-label="转录内容" class="row tabs">
            <TabsTab value="review">校对稿</TabsTab>
            <TabsTab value="raw" disabled={editing}>原始转录</TabsTab>
          </TabsList>
          <TabsPanel value="review">
            <Segments {id} transcript={current} duration={detail.durationMs} {play} {choose} updated={update} bind:editing />
          </TabsPanel>
          <TabsPanel value="raw">
            <Segments {id} transcript={current} duration={detail.durationMs} {play} {choose} updated={update} raw />
          </TabsPanel>
        </Tabs>
      {/key}
    </section>
  {/if}
  <Remove {path} label="删除录音" done={() => { location.hash = 'recordings' }} />
{:else if request.busy}<p role="status">正在读取录音…</p>{/if}
