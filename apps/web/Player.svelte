<script lang="ts">
  import { recordingPath, time } from './api'
  import type { Interval } from '../../packages/protocol'

  let { id, clip }: { id: string; clip?: Interval } = $props()
  let player: HTMLAudioElement
  let stop: number | undefined
  let error = $state(false)
  let playing = $state(false)

  export function position() { return Math.round(player.currentTime * 1000) }
  export function play(interval: Interval) {
    error = false
    stop = interval.endMs / 1000
    player.currentTime = interval.startMs / 1000
    void player.play().catch(() => { error = true })
  }
</script>

{#if clip}
  <button class="plain" onclick={() => clip && (playing ? player.pause() : play(clip))}>
    {playing ? '暂停' : '回听原音'} · {time(clip.startMs)} – {time(clip.endMs)}
  </button>
{/if}
<audio bind:this={player} controls={!clip} preload={clip ? 'none' : 'metadata'} src={recordingPath + '/' + id + '/audio'}
  ontimeupdate={() => { if (stop !== undefined && player.currentTime >= stop) player.pause() }}
  onpause={() => { playing = false; stop = undefined }}
  onplay={() => { playing = true }}
  onerror={() => { error = true }}
></audio>
{#if error}<small role="alert" class="danger">无法播放，请重新加载或检查原文件。</small>{/if}
