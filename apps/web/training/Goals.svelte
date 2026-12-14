<script lang="ts">
  import { onMount } from 'svelte'
  import { trainingPath, date } from '../api'
  import { pages } from '../requests.svelte'
  import type { Goal } from '../../../packages/protocol'
  import { kinds } from './labels'
  import Pager from '../Pager.svelte'
  let { delayHours }: { delayHours: number } = $props()
  const list = pages<Goal>(() => trainingPath + '/goals')
  onMount(() => { void list.first() })
</script>

<div class="heading">
  <div>
    <h1>弱点与复测</h1>
    <p>练习后{delayHours ? ' ' + delayHours + ' 小时' : '立即'}开放新情境复测，提交回答后再看原句。</p>
  </div>
  <a class="button primary" href="#samples">添加文字转录</a>
</div>
<section class="panel">
  <div class="row between"><h2>训练目标</h2><button class="plain" disabled={list.busy} onclick={list.reload}>刷新</button></div>
  {#each list.items as goal (goal.id)}
    {#if goal.status === 'ready'}
      <a class="entry" href={'#attempts/' + goal.attemptId}>
        <div><strong>无提示复测</strong><small>{goal.dueAt && date(goal.dueAt)} 已到期</small></div>
        <span class="badge">开始复测</span>
      </a>
    {:else}
      <a class="entry" href={goal.status === 'submitted' ? '#attempts/' + goal.attemptId : '#goals/' + goal.id}>
        <div>
          <strong>{goal.name}</strong>
          <small>{goal.kind && kinds[goal.kind]} · {goal.sessionCount} 次会话 · {goal.evidenceCount} 条证据</small>
          {#if goal.status === 'waiting' && goal.dueAt}<small>复测时间：{date(goal.dueAt)}</small>{/if}
        </div>
        <span class="badge">{goal.status === 'submitted' ? '继续自评' : goal.status === 'waiting' ? '等待复测' : '去练习'}</span>
      </a>
    {/if}
  {:else}
    {#if list.loaded}<p class="muted">还没有目标。可以从 <a href="#recordings">录音片段</a> 或 <a href="#samples">文字转录</a> 中选一句。</p>{/if}
  {/each}
  <Pager {list} />
</section>
