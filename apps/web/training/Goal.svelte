<script lang="ts">
  import { onMount } from 'svelte'
  import { api, date, send, trainingPath } from '../api'
  import { operation } from '../requests.svelte'
  import type { GoalDetail } from '../../../packages/protocol'
  import { kinds, outcomes } from './labels'
  import Player from '../Player.svelte'
  let { id }: { id: string } = $props()
  const path = $derived(trainingPath + '/goals/' + id)
  let detail = $state.raw<GoalDetail>()
  const action = operation()
  onMount(() => { void action.run(async () => { detail = await api<GoalDetail>(path) }) })
</script>

<a href="#goals">← 全部目标</a>
{#if action.error}<p class="error" role="alert">{action.error}</p>{/if}
{#if detail}
  {@const {goal, evidence, practice, summary, history} = detail}
  <div class="heading">
    <div><h1>{goal.name}</h1><p>{goal.kind && kinds[goal.kind]} · {goal.sessionCount} 次会话 · {goal.evidenceCount} 条证据</p></div>
  </div>
  <section class="panel stack">
    <h2>目标表达</h2>
    <blockquote lang="en">{evidence[0]?.target}</blockquote>
    {#if goal.status === 'practice'}
      <p>{practice}</p>
      <small>围绕这个情境说 60–90 秒，尝试自然地用上这句话。</small>
      <button class="primary fit" disabled={action.busy} onclick={() => action.run(async () => {
        await send(path + '/practice')
        location.hash = 'goals'
      })}>已练习，安排无提示复测</button>
    {:else if goal.status === 'submitted'}<a href={'#attempts/' + goal.attemptId}>继续自评</a>
    {:else if goal.dueAt}<p>复测时间：{date(goal.dueAt)}</p>{/if}
  </section>
  <section class="panel stack">
    <h2>原话与用法</h2>
    {#each evidence as e (e.id)}
      <div class="line">
        <small>{date(e.createdAt)} · {e.recordingId ? '录音' : '文字'}</small>
        <p lang="en">{e.quote}</p>
        {#if e.target !== e.quote}<p lang="en" class="accent">→ {e.target}</p>{/if}
        {#if e.recordingId && e.startMs !== null && e.endMs !== null}
          <Player id={e.recordingId} clip={{ startMs:e.startMs, endMs:e.endMs }} />
        {/if}
      </div>
    {/each}
    {#if (goal.evidenceCount ?? 0) > evidence.length}<small>仅展示最近 {evidence.length} 条证据。</small>{/if}
  </section>
  <section class="panel stack">
    <h2>复测记录</h2>
    <p>{summary.observed ? '独立使用正确 ' + summary.independent + ' / ' + summary.observed + ' 次。' : '暂无可判断的结果。'}
      未观察到 {summary.total - summary.observed} 次，不计入分母。</p>
    {#each history as attempt (attempt.id)}
      <details>
        <summary>{date(attempt.dueAt)} · {attempt.outcome && outcomes[attempt.outcome]}</summary>
        <p>{attempt.prompt}</p>
        <blockquote lang="en">{attempt.response}</blockquote>
      </details>
    {/each}
    {#if summary.total > history.length}<small>仅展示最近 {history.length} 次复测。</small>{/if}
  </section>
{/if}
