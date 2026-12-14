<script lang="ts">
  import { untrack } from 'svelte'
  import type { Interval, Span } from '../../../packages/protocol'
  import { operation } from '../requests.svelte'
  let { initial, duration, save, play, cancel }: {
    initial: Span; duration: number; save: (value: Span) => Promise<void>; play: (clip: Interval) => void; cancel: () => void
  } = $props()
  const action = operation()
  let { text, speaker, overlap } = $state(untrack(() => ({text: initial.text, speaker: initial.speaker, overlap: initial.overlap})))
  let start = $state(untrack(() => initial.startMs / 1000))
  let end = $state(untrack(() => initial.endMs / 1000))
  const startMs = $derived(Math.round(start * 1000))
  const endMs = $derived(Math.round(end * 1000))
  const valid = $derived(startMs >= 0 && startMs < endMs && endMs <= duration)
</script>

<form class="edit stack" onsubmit={event => {
  event.preventDefault()
  if (valid) void action.run(() => save({ startMs, endMs, text, speaker, overlap }))
}}>
  <div class="grid">
    <label>开始（秒）<input required type="number" min="0" max={duration / 1000} step="0.001" bind:value={start} /></label>
    <label>结束（秒）<input required type="number" min="0" max={duration / 1000} step="0.001" bind:value={end} /></label>
    <label>说话人<select bind:value={speaker}>
      <option value="unknown">不确定</option><option value="user">本人</option><option value="assistant">对方</option>
    </select></label>
    <label class="check"><input type="checkbox" bind:checked={overlap} />重叠或被打断</label>
  </div>
  <label>片段转录<textarea rows="3" lang="en" bind:value={text} required maxlength="12000"></textarea></label>
  {#if !valid}<p class="error" role="alert">结束时间应晚于开始时间，且不能超过录音长度。</p>{/if}
  {#if action.error}<p class="error" role="alert">{action.error}</p>{/if}
  <div class="row">
    <button class="primary" disabled={action.busy || !valid || !text.trim()}>保存校对</button>
    <button type="button" disabled={!valid} onclick={() => play({startMs, endMs})}>回听</button>
    <button type="button" class="plain" disabled={action.busy} onclick={cancel}>取消</button>
  </div>
</form>
