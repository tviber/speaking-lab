<script lang="ts">
  import { onMount } from 'svelte'
  import { api, send, trainingPath } from '../api'
  import { operation } from '../requests.svelte'
  import type { Attempt } from '../../../packages/protocol'
  import { outcomes } from './labels'
  let { id }: { id: string } = $props()
  let attempt = $state.raw<Attempt>()
  let response = $state('')
  const path = $derived(trainingPath + '/attempts/' + id)
  const action = operation()
  onMount(() => { void action.run(async () => { attempt = await api<Attempt>(path) }) })
</script>

<a href="#goals">← 全部目标</a>
<div class="heading"><h1>{attempt?.response ? '核对回答' : '无提示复测'}</h1></div>
{#if action.error}<p class="error" role="alert">{action.error}</p>{/if}
{#if attempt}
  <section class="panel stack">
    <h2>{attempt.prompt}</h2>
    {#if !attempt.response}
      <p class="muted">先开口说，再按原话写下答案。提交后不能覆盖。</p>
      <form class="stack" onsubmit={event => {
        event.preventDefault()
        void action.run(async () => { attempt = await send<Attempt>(path + '/answer', { response }) })
      }}>
        <label>我的回答<textarea required lang="en" rows="5" maxlength="12000" bind:value={response}></textarea></label>
        <button class="primary fit" disabled={action.busy || !response.trim()}>提交回答</button>
      </form>
    {:else}
      <blockquote lang="en">{attempt.response}</blockquote>
      <div class="line"><small>原话</small><p lang="en">{attempt.quote}</p></div>
      <div><small>目标表达</small><p lang="en" class="accent">{attempt.target}</p></div>
      {#if attempt.outcome}
        <p class="notice" role="status">已记录：{outcomes[attempt.outcome]}</p>
        <a href="#goals">返回训练目标</a>
      {:else}
        <p>这次是否用上了目标表达？选定后不能更改。</p>
        <div class="grid">
          {#each Object.entries(outcomes) as [outcome, label]}
            <button disabled={action.busy} onclick={() => action.run(async () => {
              attempt = await send<Attempt>(path + '/outcome', { outcome })
            })}>{label}</button>
          {/each}
        </div>
        <small>如果话题没有给你使用它的机会，选择「未观察到」，这次不计入正确率。</small>
      {/if}
    {/if}
  </section>
{/if}
