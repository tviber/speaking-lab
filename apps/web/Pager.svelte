<script lang="ts">
  import type { pages } from './requests.svelte'
  let { list }: { list: Pick<ReturnType<typeof pages>, 'index' | 'back' | 'next' | 'more' | 'busy' | 'error' | 'reload'> } = $props()
</script>
{#if list.error}
  <p role="alert" class="error">{list.error} <button type="button" class="plain" onclick={list.reload}>重试</button></p>
{/if}
{#if list.more || list.index > 1}
  <div class="row between pager">
    <button type="button" disabled={list.busy || list.index <= 1} onclick={list.back}>上一页</button>
    <small>第 {list.index} 页</small>
    <button type="button" disabled={list.busy || !list.more} onclick={list.next}>下一页</button>
  </div>
{/if}
