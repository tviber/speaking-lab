<script lang="ts">
  import { onMount } from 'svelte'
  import { api, captures, date, recordingPath, tasks, time } from '../api'
  import type { Recording, Capture, Task } from '../../../packages/protocol'
  import { operation, pages } from '../requests.svelte'
  import Modal from '../Modal.svelte'
  import Pager from '../Pager.svelte'

  const list = pages<Recording>(() => recordingPath)
  const action = operation()
  let capture = $state<Capture>('duplex')
  let task = $state<Task | ''>('')
  const statuses = { ready: '可校对', failed: '处理失败', queued: '排队中', processing: '处理中' }

  function upload(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    const file = new FormData(event.currentTarget).get('recording')
    if (!(file instanceof File)) return
    void action.run(async () => {
      const result = await api<Recording>(recordingPath, {
        method: 'POST', body: file,
        headers: {
          'Content-Type': file.type.startsWith('audio/') ? file.type : 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name), 'X-Capture': capture,
          ...(task ? { 'X-Task': task } : {}),
        },
      })
      location.hash = 'recordings/' + result.id
    })
  }
  onMount(() => { void list.first() })
</script>

<div class="heading">
  <div><h1>录音库</h1><p>回听原音，校对自己的发言，再挑一句练习。</p></div>
  <Modal label="导入录音" description="支持 WAV、M4A、MP3、FLAC、Ogg 和 WebM。重复录音会打开已有记录。">
    <form class="stack" onsubmit={upload}>
      <label>选择录音<input name="recording" required type="file" accept="audio/*,.m4a,.webm,.ogg,.flac" /></label>
      <label>录音模式
        <select bind:value={capture}>
          {#each Object.entries(captures) as [value, label]}<option {value}>{label}</option>{/each}
        </select>
      </label>
      <label>录音任务
        <select bind:value={task}>
          <option value="">自由聊天，不计入趋势</option>
          {#each Object.entries(tasks) as [value, label]}<option {value}>{label}</option>{/each}
        </select>
      </label>
      {#if action.error}<p role="alert" class="error">{action.error}</p>{/if}
      <button class="primary" disabled={action.busy}>{action.busy ? '正在上传…' : '开始导入'}</button>
    </form>
  </Modal>
</div>
<section class="panel">
  <div class="row between"><h2>最近录音</h2><button class="plain" disabled={list.busy} onclick={list.reload}>刷新</button></div>
  {#if list.loaded && !list.items.length}
    <div class="empty">
      <svg viewBox="0 0 180 72" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" aria-hidden="true">
        {#each [3,7,12,6,18,29,19,8,12,17,6,10,25,32,17,13,21,8,4,9,3] as h, i}
          <path d={'M' + (10 + i * 8) + ' ' + (36 - h) + 'v' + h * 2} />
        {/each}
      </svg>
      <h3>还没有录音</h3>
      <p>只有对话文字？<a href="#samples">粘贴转录</a> 也能开始训练。</p>
    </div>
  {:else if !list.loaded && !list.error}<p>正在读取…</p>{/if}
  {#each list.items as item (item.id)}
    <a class="entry" href={'#recordings/' + item.id}>
      <div>
        <strong>{item.name}</strong>
        <small>{date(item.createdAt)} · {item.task ? tasks[item.task] : '自由聊天'} · {captures[item.capture]}{item.durationMs ? ' · ' + time(item.durationMs) : ''}</small>
      </div>
      <span class="badge">{item.metric?.wpm != null ? Math.round(item.metric.wpm) + ' WPM' : statuses[item.status]}</span>
    </a>
  {/each}
  <Pager {list} />
</section>
