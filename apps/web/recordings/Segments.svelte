<script lang="ts">
  import { onMount } from 'svelte'
  import { pages } from '../requests.svelte'
  import { recordingPath, send, time, type Selection } from '../api'
  import type { Interval, Segment, Span, Transcript } from '../../../packages/protocol'
  import Edit from './Edit.svelte'
  import Pager from '../Pager.svelte'

  let { id, transcript, raw = false, duration, play, choose, updated, editing = $bindable(false) }: {
    id: string; transcript: Transcript; raw?: boolean; duration: number;
    play: (clip: Interval) => void; choose: (value: Selection) => void;
    updated: (value: Transcript) => void; editing?: boolean
  } = $props()
  const base = $derived(recordingPath + '/' + id + '/transcripts/' + transcript.id + '/segments')
  const list = pages<Segment>(() => base + (raw ? '?raw=1' : ''), 12)
  let active = $state('')
  const speakers = { user: '本人', assistant: '对方', unknown: '待确认' }
  function edit(id: string) { active = id; editing = Boolean(id) }
  async function patch(id: string, span: Span) {
    const result = await send<{ segment: Segment; transcript: Transcript }>(
      base + '/' + id, { revision: transcript.revision, ...span }, 'PATCH')
    updated(result.transcript)
    const before = list.items.find(s => s.id === id)
    if (before?.startMs !== result.segment.startMs || before.endMs !== result.segment.endMs) await list.reload()
    else list.replace(result.segment, (s) => s.id === id)
    edit('')
  }
  onMount(() => { void list.first() })
</script>

{#if raw}<p class="muted">原始转录只读，人工改动仅保存在校对稿。</p>
{:else}<p class="muted">确认说话人和时间。只有本人且没有重叠的发言可以用于训练。</p>{/if}
{#each list.items as segment (segment.id)}
  <article class="line">
    {#if active === segment.id}
      <Edit initial={segment} {duration} save={span => patch(segment.id, span)} {play} cancel={() => edit('')} />
    {:else}
      <div class="row between">
        <button class="plain stamp" onclick={() => play(segment)}>▶ {time(segment.startMs)} – {time(segment.endMs)}</button>
        <small>{speakers[segment.speaker]}{segment.overlap ? ' · 重叠' : ''}</small>
      </div>
      <p lang="en">{segment.text}</p>
      {#if !raw}
        <div class="row">
          <button class="plain" disabled={editing} onclick={() => edit(segment.id)}>编辑片段</button>
          {#if segment.speaker === 'user' && !segment.overlap}
            <button class="plain" disabled={editing} onclick={() => choose({
              text: segment.text, source: { type: 'segment', transcriptId: transcript.id, id: segment.id },
            })}>只练这段 →</button>
          {/if}
        </div>
      {/if}
    {/if}
  </article>
{:else}
  {#if list.loaded}<p class="muted">暂无片段。</p>{/if}
{/each}
{#if !editing}<Pager {list} />{/if}
