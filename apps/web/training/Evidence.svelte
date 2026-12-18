<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { type Provider, kind as capability } from '../../../packages/protocol/providers'
  import { api, send, trainingPath, type Selection } from '../api'
  import { operation, pages } from '../requests.svelte'
  import type { Goal, GoalKind, Theme, Candidate } from '../../../packages/protocol'
  import { kinds, themes } from './labels'
  import Pager from '../Pager.svelte'

  let { selection, aiAvailable }: { selection: Selection; aiAvailable: boolean } = $props()
  const goals = pages<Goal>(() => trainingPath + '/goals', 30)
  const save = operation()
  const ai = operation()
  let reviewers = $state.raw<{provider: string; model: string; label: string}[]>([])
  let reviewer = $state(-1)
  let consent = $state(false)
  let candidates = $state.raw<Candidate[]>()
  let quote = $state(untrack(() => selection.text.length <= 320 ? selection.text : ''))
  let target = $state('')
  let goalId = $state('')
  let name = $state('')
  let kind = $state<GoalKind>('grammar')
  let theme = $state<Theme>('general')
  const existing = $derived(goals.items.find(goal => goal.id === goalId))
  const chunk = $derived((existing?.kind ?? kind) === 'chunk')

  function suggest() {
    if (!consent) return
    void ai.run(async () => {
      candidates = undefined
      consent = false
      const selected = reviewers[reviewer]
      const result = await send<{ items: Candidate[] }>(trainingPath + '/candidates', { source: selection.source, expectedText: selection.text, consent: true, provider:selected?.provider, model:selected?.model })
      candidates = result.items
    })
  }
  function apply(candidate: Candidate) {
    goalId = ''
    ;({ name, quote, target, kind, theme } = candidate)
  }
  function add(event: SubmitEvent) {
    event.preventDefault()
    void save.run(async () => {
      const result = await send<{ goalId: string }>(trainingPath + '/evidence', {
        source: selection.source, expectedText: selection.text, reviewed: true, quote, target: chunk && !target.trim() ? quote : target,
        ...(existing ? { goalId: existing.id } : { name, kind, theme }),
      })
      location.hash = 'goals/' + result.goalId
    })
  }
  onMount(() => {
    void goals.first()
    void ai.run(async () => {
      const list = await api<Provider[]>('/api/providers')
      reviewers = list.filter(p => p.enabled && p.configured).flatMap(p =>
        p.models.filter(m => m.selected && capability(m) === 'text').map(m =>
          ({provider:p.id, model:m.id, label:p.id + ' · ' + m.id})))
      if (!aiAvailable && reviewers.length) reviewer = 0
    })
  })
</script>

<a href={selection.source.type === 'text' ? '#samples' : '#recordings'}>← 返回素材</a>
<div class="heading"><h1>从原话添加证据</h1></div>
<section class="panel stack">
  <h2>我的原话</h2>
  <blockquote lang="en">{selection.text}</blockquote>
  {#if aiAvailable || reviewers.length}
    <label>文字评测模型
      <select bind:value={reviewer} disabled={ai.busy} onchange={() => { consent = false; candidates = undefined }}>
        {#if aiAvailable}<option value={-1}>服务器默认模型</option>{/if}
        {#each reviewers as r,i (r.label)}<option value={i}>{r.label}</option>{/each}
      </select>
    </label>
    <label class="check"><input type="checkbox" bind:checked={consent} disabled={ai.busy} />同意仅发送以上文字，生成最多两条建议，可能产生费用。</label>
    <button class="fit" disabled={!consent || ai.busy} onclick={suggest}>{ai.busy ? '分析中…' : '生成候选目标'}</button>
    {#if ai.error}<p role="alert" class="error">{ai.error}</p>{/if}
    {#if candidates}
      {#each candidates as suggestion}
        <div class="stack notice">
          <strong>{suggestion.name} · {kinds[suggestion.kind]}</strong>
          <span lang="en">{suggestion.quote} → {suggestion.target}</span>
          <button class="fit" onclick={() => apply(suggestion)}>填入表单，核对后保存</button>
        </div>
      {:else}<p role="status">没有可核对的候选，可以手动标记。</p>{/each}
    {/if}
  {/if}
</section>
<form class="panel stack" onsubmit={add}>
  <label>原句（逐字摘录）<textarea lang="en" required maxlength="320" rows="2" bind:value={quote}></textarea></label>
  <label>归入目标
    <select bind:value={goalId}>
      <option value="">新建训练目标</option>
      {#each goals.items as goal (goal.id)}
        {#if goal.kind && goal.status !== 'ready'}<option value={goal.id}>{kinds[goal.kind]} · {goal.name}</option>{/if}
      {/each}
    </select>
  </label>
  {#if !existing}
    <Pager list={goals} />
    <div class="grid">
      <label>类型<select bind:value={kind}>
        {#each Object.entries(kinds) as [value, label]}<option {value}>{label}</option>{/each}
      </select></label>
      <label>练习情境<select bind:value={theme}>
        {#each Object.entries(themes) as [value, label]}<option {value}>{label}</option>{/each}
      </select></label>
    </div>
    <label>目标名称<input required maxlength="100" placeholder="例如：描述身体动作" bind:value={name} /></label>
    <small>同类型的同名目标会合并，保留之前的练习情境。</small>
  {/if}
  <label>{chunk ? '想练的语块（留空沿用原句）' : '最小改法'}
    <textarea lang="en" required={!chunk} rows="2" maxlength="320" bind:value={target}></textarea>
  </label>
  {#if save.error}<p class="error" role="alert">{save.error}</p>{/if}
  <button class="primary fit" disabled={save.busy || goals.busy}>已核对，加入训练</button>
</form>
