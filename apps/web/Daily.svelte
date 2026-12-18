<script lang="ts">
  import { onMount } from 'svelte'
  import { api } from './api'
  import { operation } from './requests.svelte'
  import { topics, canCall, type Provider } from '../../packages/protocol/providers'
  import { record, saveTake, type Take } from './voice'
  import Import from './recordings/Import.svelte'
  import Icon from './Icon.svelte'

  let { offline = false }: { offline?: boolean } = $props()
  const action = operation()
  const now = new Date()
  let topic = $state(Math.floor(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()) / 86400000) % topics.length)
  let setup = $state(false), status = $state(''), caption = $state(''), reason = $state('')
  let provider = $state.raw<Provider>()
  let choices = $derived(provider?.enabled && provider.configured ? provider.models.filter(canCall) : [])
  let model = $state('')
  let call = $state.raw<ReturnType<typeof record>>()
  let take = $state.raw<Take>()
  let preview = $state('')
  let alive = true
  function clear() {
    if (preview) URL.revokeObjectURL(preview)
    preview = reason = caption = ''
    take = undefined
  }
  function start(remote: boolean) {
    clear()
    setup = false
    status = '等待麦克风权限…'
    call = record(remote ? model : '',topic,{
      status: value => status = value,
      caption: value => caption = value,
      finish: (result, error) => {
        call = undefined
        if (!alive) return
        take = result
        if (take) preview = URL.createObjectURL(take.blob)
        reason = error
        setup = !take
      }
    })
  }
  function hide() { if (document.hidden) call?.stop('已切到后台，录音已停止。') }
  onMount(() => {
    if (!offline) void action.run(async () => {
      provider = await api<Provider>('/api/providers/dashscope')
      model = choices[0]?.id ?? ''
    })
    document.addEventListener('visibilitychange', hide)
    return () => { alive = false; document.removeEventListener('visibilitychange', hide); call?.stop(); clear() }
  })
</script>

<section class="story">
  <svg class="waves" viewBox="0 0 400 270" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="mint"><stop stop-color="#72eeae" stop-opacity="0"/><stop offset=".55" stop-color="#96ffbc"/><stop offset="1" stop-color="#beffd6"/></linearGradient></defs>
    {#each Array(38) as _,i}
      <path d={'M0 194 C 140 92 169 ' + (356-i*4) + ' 251 ' + (174+i*.94) + ' S 350 ' + (4+i*8) + ' 430 ' + (44+i*4)} stroke="url(#mint)" opacity={.85-i*.018} fill="none" stroke-width=".85"/>
    {/each}
  </svg>
  <div class="row between"><h1>今日练习</h1>
    {#if !call && !take}<button class="plain swap" onclick={() => topic = (topic + 1) % topics.length}><Icon name="swap" size={16}/>换一题</button>{/if}
  </div>
  <div class="dash"></div>
  <span>Daily Story</span>
  <h2 lang="en">{topics[topic]}</h2>
  {#if call}
    <p role="status">{status}</p>
    <div class="row">
      {#if model && status !== '本地录音中'}<button onclick={() => call?.interrupt()}>插话</button>{/if}
      <button class="mint" onclick={() => call?.stop()}>结束并回听</button>
    </div>
  {:else if take}
    <p>回听我的录音{#if take.model} · {take.spans.length} 段转录{/if}</p>
    <!-- svelte-ignore a11y_media_has_caption -->
    <audio src={preview} controls></audio>
  {:else}
    {#if offline}
      <button class="mint" onclick={() => start(false)}><Icon name="recordings"/>开始录音</button>
    {:else}
    <button class="mint" onclick={() => setup = !setup}><Icon name="recordings"/>{setup ? '收起选项' : '开始对话'}</button>
    {#if !setup}<button class="plain pick" onclick={() => setup = true}>选择语音模型 <Icon name="next" size={16}/></button>{/if}
    {/if}
  {/if}
</section>
{#if reason}<p class="notice" role="status">{reason}</p>{/if}
{#if action.error}<p role="alert" class="error">{action.error}</p>{/if}
{#if call}
  <div class="panel stack"><p>{caption || '先讲讲今天发生的一件事。'}</p><small>离开页面将丢弃未保存的录音。</small></div>
{:else if take}
  <div class="panel stack">
    {#if offline}
      <small>录音只在本页临时保留，离开后清除。</small>
    {:else}
    <small>只保存麦克风原音和可用的本人转录。入库后核对原话，选择「只练这段」添加训练目标。</small>
    <button class="primary" disabled={action.busy} onclick={() => action.run(async () => {
      if (!take) return
      const id = await saveTake(take)
      if (alive) location.hash = 'recordings/' + id
    })}>{action.busy ? '正在保存…' : '保存到录音库'}</button>
    {/if}
    <button disabled={action.busy} onclick={clear}>放弃这次录音</button>
  </div>
{:else if offline}
  <p class="notice">离线练习 · 录音仅供这次回听，不会上传。</p>
{:else}
  {#if setup}
    <section class="panel stack">
      {#if choices.length}
        <label>百炼 · 实时语音<select bind:value={model}>{#each choices as m (m.id)}<option value={m.id}>{m.id}</option>{/each}</select></label>
        <small>接通后会将麦克风音频实时发送给阿里云百炼，按量计费。最长 10 分钟，建议戴耳机。</small>
        <button class="primary" disabled={!model} onclick={() => start(true)}>同意并接通</button>
      {:else}
        <p>实时对话需要百炼按量密钥，并启用 Qwen Audio 3.0 或 3.1 的实时模型。</p>
      {/if}
      <a href="#providers/dashscope">管理百炼模型</a>
      <button onclick={() => start(false)}>仅在本机录音</button>
    </section>
  {/if}
  <Import tile/>
  <a href="#goals" class="tile"><span class="glyph goal"><Icon name="target" size={25}/></span><span class="fill">训练目标<small>练习原句，换个话题再复测</small></span><Icon name="next" size={18}/></a>
{/if}
