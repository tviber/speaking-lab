<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@ui-sdk/svelte/dialog'
  let { label, title = label, description, children, buttonClass = 'primary' }: {
    label: string; title?: string; description: string; children: Snippet; buttonClass?: string
  } = $props()
</script>

<Dialog>
  <DialogTrigger class={buttonClass}>{label}</DialogTrigger>
  <DialogBackdrop class="shade" />
  <DialogContent class="dialog">
    <div class="row between">
      <DialogTitle class="dialog-title">{title}</DialogTitle>
      <DialogClose aria-label="关闭" class="plain close">×</DialogClose>
    </div>
    <DialogDescription class="muted">{description}</DialogDescription>
    {@render children()}
  </DialogContent>
</Dialog>
