<script lang="ts">
  import { onMount } from 'svelte'
  import { date, send, trainingPath, type Selection } from '../api'
  import { operation, pages } from '../requests.svelte'
  import type { TextSample } from '../../../packages/protocol'
  import Remove from '../Remove.svelte'
  import Pager from '../Pager.svelte'

  let { choose }: { choose: (value: Selection) => void } = $props()
  let text = $state('')
  const path = trainingPath + '/samples'
  const list = pages<TextSample>(() => path)
  const action = operation()
  function select(sample: TextSample) {
    choose({ source: { type: 'text', id: sample.id }, text: sample.text })
  }
  onMount(() => { void list.first() })
</script>

<div class="heading"><div><h1>文字转录</h1><p>只粘贴你说的英语，保留原本的停顿词、重复和错误。</p></div></div>
<form class="panel stack" onsubmit={event => {
  event.preventDefault()
  void action.run(async () => select(await send<TextSample>(path, { text })))
}}>
  <label>我的英文转录<textarea bind:value={text} lang="en" rows="5" required maxlength="12000" placeholder="I try to let one foot away from the wall…"></textarea></label>
  <div class="row between">
    <small>没有时间戳，不计算语速或停顿。</small>
    <button class="primary" disabled={action.busy || !text.trim()}>保存转录</button>
  </div>
  {#if action.error}<p role="alert" class="error">{action.error}</p>{/if}
</form>
<section class="panel">
  <h2>已保存的转录</h2>
  {#if list.loaded && !list.items.length}<p class="muted">保存第一段转录后，可以反复从中添加训练目标。</p>{/if}
  {#each list.items as sample (sample.id)}
    <div class="entry">
      <button class="plain excerpt" onclick={() => select(sample)}>
        <span lang="en">{sample.text.slice(0, 110)}{sample.text.length > 110 ? '…' : ''}</span>
        <small>{date(sample.createdAt)} · 从这里添加证据</small>
      </button>
      <Remove path={path + '/' + sample.id} label="删除转录" done={list.first} />
    </div>
  {/each}
  <Pager {list} />
</section>
