<script lang="ts">
  import Connect from './Connect.svelte'
  import Icon from './Icon.svelte'
  import Daily from './Daily.svelte'
  import Providers from './Providers.svelte'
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

  const local = location.origin === 'https://speaking.invalid'
  let config = $state.raw<Config>()
  let password = $state('')
  let route = $state(location.hash.slice(1))
  let selected = $state.raw<Selection>()
  let section = $derived(route.split('/')[0] || 'daily')
  let id = $derived(encodeURIComponent(route.split('/')[1] || ''))
  const auth = operation()
  const links = { daily: '练习', recordings: '录音', samples: '转录', goals: '复测', providers: '服务' }

  async function workspace() {
    try {
      const value = await api<Config>('/api/config', { signal:AbortSignal.timeout(12000) })
      if (typeof value?.authenticated !== 'boolean' || typeof value.authRequired !== 'boolean' ||
          !Number.isFinite(value.delayHours) || typeof value.aiAvailable !== 'boolean' ||
          (document.documentElement.hasAttribute('data-android') && !value.authRequired)) throw new Error()
      return value
    } catch {
      throw new Error('未能验证工作区，请检查地址、登录保护和网络。手机上可按返回键切换地址。')
    }
  }
  function refresh() {
    return auth.run(async () => { config = await workspace() })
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
    if (!local) void refresh()
    window.addEventListener('sessionexpired', expire)
    return () => window.removeEventListener('sessionexpired', expire)
  })
</script>

<svelte:window onhashchange={navigate} />
<header>
  <div class="wrap mast">
    <a class="brand" href={local ? "#setup" : "#daily"}><img src={mark} alt="" width="32" height="32" />Speaking Lab</a>
    {#if local && route === 'offline'}<a href="#setup" class="logout">返回连接</a>{/if}
    {#if config?.authenticated}
      <nav aria-label="工作区">
        {#each Object.entries(links) as [value, label]}
          <a href={'#' + value} aria-current={section === value || (value === 'goals' && ['attempts','evidence'].includes(section)) ? 'page' : undefined}><Icon name={value}/>{label}</a>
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
  {#if local}
    {#if route === 'offline'}<Daily offline />{:else}<Connect />{/if}
  {:else if !config}
    {#if !auth.error}<p role="status">正在连接…</p>{/if}
  {:else if !config.authenticated}
    <form class="panel stack login" onsubmit={event => {
      event.preventDefault()
      void auth.run(async () => {
        await send('/api/login', { password })
        password = ''
        config = await workspace()
      })
    }}>
      <h1>登录工作区</h1>
      <small>{location.origin}</small>
      <label>访问密码<input type="password" required autocomplete="current-password" bind:value={password} /></label>
      <button class="primary" disabled={auth.busy}>登录</button>
    </form>
  {:else}
    {#key route}
      {#if section === 'daily'}
        <Daily />
      {:else if section === 'providers'}
        <Providers {id} />
      {:else if section === 'samples'}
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
