<script lang="ts">
  import { onMount } from 'svelte'
  import type { Interval, Recording, Transcript } from '../../../packages/protocol'
  import { api, date, recordingPath, time } from '../api'
  import { operation } from '../requests.svelte'

  let { recording, transcript, play }: {
    recording: Recording; transcript: Transcript; play: (interval: Interval) => void
  } = $props()
  const metric = $derived(transcript.metric)
  const reasons = {
    invalid: '时间信息不完整，请检查片段边界。',
    unknown: '没有明确属于你且不重叠的片段。',
    coverage: '可用片段覆盖率不足 80%，请先核对说话人。',
    short: '样本太短。至少需要 20 个词、10 秒有效发言。',
    unaligned: '缺少完整的逐词时间戳，不估算长停顿。',
  }
  let trend = $state.raw<Recording[]>([])
  const request = operation()
  onMount(() => {
    if (recording.task && metric?.wpm != null) void request.run(async () => {
      const response = await api<{ items: Recording[] }>(recordingPath + '/' + recording.id + '/trend?transcriptId=' + transcript.id)
      trend = response.items
    })
  })
</script>
{#if metric}
  <section class="panel stack">
    <h2>流畅度估算</h2>
    <dl class="metrics">
      <div><dt>词 / 分钟</dt><dd>{metric.wpm?.toFixed(1) ?? '—'}</dd></div>
      <div><dt>长停顿 / 百词</dt><dd>{metric.pausesPer100?.toFixed(1) ?? '—'}</dd></div>
      <div><dt>覆盖率</dt><dd>{Math.round(metric.coverage * 100)}%</dd></div>
    </dl>
    {#if metric.reason}<p class="muted">{reasons[metric.reason]}</p>{/if}
    <details>
      <summary>计算依据与趋势</summary>
      <p>{metric.words} 词 · {(metric.turnMs / 1000).toFixed(1)} 秒 · 对齐 {metric.alignedWords} 词 · 停顿阈值 {metric.thresholdMs} ms · {metric.version}</p>
      {#each metric.pauses.slice(0, 20) as pause}
        <button class="plain stamp" onclick={() => play({ startMs: Math.max(0, pause.startMs - 600), endMs: pause.endMs + 600 })}>
          ▶ {time(pause.startMs)} · {(pause.endMs - pause.startMs) / 1000} 秒
        </button>
      {/each}
      {#if metric.pauses.length > 20}<small>仅列出前 20 次长停顿。</small>{/if}
      {#if !recording.task}<p>自由聊天不计入趋势。</p>
      {:else if request.error}<p class="error" role="alert">{request.error}</p>
      {:else if trend.length < 2}<p>相同任务、录音模式、转录版本和计算规则下，暂无足够的可比样本。</p>
      {:else}
        {#each trend as item (item.id)}
          <a class="entry" href={'#recordings/' + item.id + '/' + (item.transcriptId ?? '')}>
            <span>{date(item.createdAt)}</span><span>{item.metric?.wpm?.toFixed(1)} WPM · {item.metric?.pausesPer100?.toFixed(1) ?? '—'} 次 / 百词</span>
          </a>
        {/each}
      {/if}
    </details>
  </section>
{/if}
