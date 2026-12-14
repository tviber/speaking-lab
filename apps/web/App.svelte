<script lang="ts">
  import mark from './mark.svg?url'
  import { onMount } from 'svelte'
  import { api, send, type Config, type Selection } from './api'
  import { operation } from './requests.svelte'
  import Library from './recordings/Library.svelte'
  import Recording from './recordings/Recording.svelte'
  import Samples from './training/Samples.svelte'
  import Evidence from './training/Evidence.svelte'
  import Goals from './training/Goals.svelte'
  import Goal from './training/Goal.svelte'
  import Retest from './training/Retest.svelte'

  let config = $state.raw<Config>()
  let password = $state('')
  let route = $state(location.hash.slice(1))
  let selected = $state.raw<Selection>()
  let section = $derived(route.split('/')[0] || 'recordings')
  let id = $derived(encodeURIComponent(route.split('/')[1] || ''))
  const auth = operation()
  const links = { recordings: '录音与校对', samples: '文字转录', goals: '弱点与复测' }

  function refresh() {
    return auth.run(async () => { config = await api<Config>('/api/config') })
  }
  function navigate() {
    route = location.hash.slice(1)
    if (route !== 'evidence') selected = undefined
    window.scrollTo(0, 0)
  }
  function choose(value: Selection) {
    selected = value
    location.hash = 'evidence'
  }
  function expire() {
    selected = undefined
    if (config) config = { ...config, authenticated: false, authRequired: true }
  }
  onMount(() => {
    void refresh()
    window.addEventListener('sessionexpired', expire)
    return () => window.removeEventListener('sessionexpired', expire)
  })
</script>

<svelte:window onhashchange={navigate} />
<header>
  <div class="wrap mast">
    <a class="brand" href="#recordings"><img src={mark} alt="" width="32" height="32" />Speaking Lab</a>
    {#if config?.authenticated}
      <nav aria-label="工作区">
        {#each Object.entries(links) as [value, label]}
          <a href={'#' + value} aria-current={section === value || (value === 'goals' && ['attempts','evidence'].includes(section)) ? 'page' : undefined}>{label}</a>
        {/each}
      </nav>
      {#if config.authRequired}
        <button class="plain logout" disabled={auth.busy} onclick={() => auth.run(async () => {
          await send('/api/logout')
          expire()
          location.hash = 'recordings'
        })}>退出</button>
      {/if}
    {/if}
  </div>
</header>
<main class="wrap">
  {#if auth.error}<div role="alert" class="error">{auth.error} <button class="plain" onclick={refresh}>刷新</button></div>{/if}
  {#if !config}
    {#if !auth.error}<p role="status">正在连接…</p>{/if}
  {:else if !config.authenticated}
    <form class="panel stack login" onsubmit={event => {
      event.preventDefault()
      void auth.run(async () => {
        await send('/api/login', { password })
        password = ''
        config = await api<Config>('/api/config')
      })
    }}>
      <h1>登录工作区</h1>
      <label>访问密码<input type="password" required autocomplete="current-password" bind:value={password} /></label>
      <button class="primary" disabled={auth.busy}>登录</button>
    </form>
  {:else}
    {#key route}
      {#if section === 'samples'}
        <Samples {choose} />
      {:else if section === 'evidence'}
        {#if selected}
          <Evidence selection={selected} aiAvailable={config.aiAvailable} />
        {:else}
          <p>请重新选择要训练的原话。</p>
          <a href="#samples">选择文字转录</a>
        {/if}
      {:else if section === 'goals'}
        {#if id}<Goal {id} />{:else}<Goals delayHours={config.delayHours} />{/if}
      {:else if section === 'attempts' && id}
        <Retest {id} />
      {:else if section === 'recordings' && id}
        <Recording {id} initialVersion={route.split('/')[2] || ''} {choose} />
      {:else}
        <Library />
      {/if}
    {/key}
  {/if}
</main>
