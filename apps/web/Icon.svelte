<script lang="ts">
  let { name, size = 22 }: { name: string; size?: number } = $props()
  const paths: Record<string,string> = {
    daily:'M3 10 12 2l9 8v11h-6v-7H9v7H3z',
    recordings:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1 M12 18v4 M9 22h6',
    samples:'M6 2h9l4 4v14q0 2-2 2H6q-2 0-2-2V4q0-2 2-2Z M8 9h7M8 13h7M8 17h4',
    goals:'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2',
    providers:'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5M2 17l10 5 10-5',
    upload:'M7 18H6a5 5 0 0 1-.5-10A7 7 0 0 1 19 9a4.6 4.6 0 0 1-1 9h-1 M12 21V11m-4 4 4-4 4 4',
    target:'M21 10a9 9 0 1 1-7-7 M17 12a5 5 0 1 1-5-5 M12 12l6-6m0 0V3l3-2v3h2l-3 2Z',
    next:'M9 6l6 6-6 6', back:'M20 12H4m7-7-7 7 7 7',
    shield:'M12 2 3 5v6q0 7 9 11 9-4 9-11V5z M8 12l3 3 5-6',
    dashscope:'M9 3h6l5 3-8 5-8-5zM4 9l7 4v8l-7-4zM20 9l-7 4v8l7-4z',
    openai:'M10 2h4v7l6-3 2 4-6 3 6 3-2 4-6-4v6h-4v-6l-6 4-2-4 6-3-6-3 2-4 6 3z',
    check:'M5 12l5 5 9-10', swap:'M3 6h17l-4-4m5 16H4l4 4'
  }
</script>
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
