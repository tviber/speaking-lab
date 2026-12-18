<script lang="ts">
  import { api, captures, recordingPath, tasks } from '../api'
  import type { Recording, Capture, Task } from '../../../packages/protocol'
  import { operation } from '../requests.svelte'
  import Modal from '../Modal.svelte'
  import Icon from '../Icon.svelte'
  let { tile = false }: { tile?: boolean } = $props()
  const action = operation()
  let capture = $state<Capture>('duplex')
  let task = $state<Task | ''>('')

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
</script>
  <Modal buttonClass={tile ? 'tile' : 'primary'} label="导入录音" description="支持 WAV、M4A、MP3、FLAC、Ogg 和 WebM。重复录音会打开已有记录。">
    {#snippet trigger()}
      {#if tile}
        <span class="glyph"><Icon name="upload" size={25}/></span>
        <span class="fill">导入录音<small>从另一部手机或本机导入音频</small></span><Icon name="next" size={18}/>
      {:else}导入录音{/if}
    {/snippet}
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
