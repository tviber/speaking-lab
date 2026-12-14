<script lang="ts">
  import { api } from './api'
  import { operation } from './requests.svelte'
  import Modal from './Modal.svelte'
  let { path, label, done }: { path: string; label: string; done: () => void } = $props()
  const action = operation()
</script>

<Modal {label} title={label + '？'} buttonClass="plain danger"
  description="原始内容、关联证据及相关复测记录将一并删除，无法撤销。">
  {#if action.error}<p role="alert" class="error">{action.error}</p>{/if}
  <button class="destructive" disabled={action.busy} onclick={() => action.run(async () => {
    await api(path, { method: 'DELETE' })
    done()
  })}>确认删除</button>
</Modal>
