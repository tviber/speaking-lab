<script lang="ts">
  import { onMount } from 'svelte'
  import { Checkbox, CheckboxIndicator } from '@ui-sdk/svelte/checkbox'
  import { Switch, SwitchThumb } from '@ui-sdk/svelte/switch'
  import { api, send } from './api'
  import { operation } from './requests.svelte'
  import { kind, kinds, model, validId, type Provider } from '../../packages/protocol/providers'
  import Icon from './Icon.svelte'

  let { id }: { id: string } = $props()
  const action = operation()
  const path = '/api/providers'
  let providers = $state<Provider[]>([])
  let draft = $state<Provider>()
  let q = $state(''), manual = $state(''), notice = $state(''), issue = $state('')
  let adding = $state(false), dirty = $state(false), page = $state(0)
  const matches = $derived(draft?.models.filter(m => m.id.toLowerCase().includes(q.trim().toLowerCase())) ?? [])
  const size = 12
  function edit() { dirty = true; notice = ''; issue = '' }
  function all(value: boolean) {
    for (const m of matches) m.selected = value
    edit()
  }
  function add() {
    const mid = manual.trim()
    if (!draft || !validId(mid)) { issue = '请输入有效模型 ID，不能填写密钥。'; return }
    if (draft.models.some(m => m.id === mid)) { issue = '这个模型已在列表中。'; return }
    draft.models.unshift(model(mid,true))
    adding = false
    manual = q = ''
    page = 0
    edit()
  }
  async function sync() {
    notice = '正在拉取模型…'
    try {
      draft = await send<Provider>(path + '/' + id + '/sync')
      notice = '已更新列表，原有选择与手动设置已保留。'
    } catch (e) { notice = ''; throw e }
  }
  function save() {
    void action.run(async () => {
      if (!draft) return
      const { name, enabled, models, revision } = draft
      draft = await send<Provider>(path + '/' + id, { name, enabled, revision,
        models: models.map(({id,selected,override}) => ({id,selected,override})) }, 'PUT')
      dirty = false
      notice = '已保存设置'
    })
  }
  onMount(() => {
    void action.run(async () => {
      if (!id) { providers = await api<Provider[]>(path); return }
      draft = await api<Provider>(path + '/' + id)
      if (draft.enabled && draft.configured && (!draft.synced || Date.now() - draft.synced > 86400000)) await sync()
    })
  })
</script>

{#if !id}
  <div class="heading"><div><h1>模型服务</h1><p>Providers</p></div></div>
  {#each providers as p (p.id)}
    <a class="tile" href={'#providers/' + p.id}>
      <span class={'glyph ' + p.id}><Icon name={p.id} size={26}/></span>
      <span class="fill">{p.name}<small>{p.id === 'dashscope' ? 'DashScope' : 'OpenAI'} · 已选 {p.models.filter(m => m.selected).length} / {p.models.length}</small></span>
      <span class="pill" class:off={!p.configured || !p.enabled}>{!p.enabled ? '已停用' : p.configured ? '已配置' : '待配置'}</span>
      <Icon name="next" size={16}/>
    </a>
  {/each}
  <aside class="security"><Icon name="shield" size={24}/><div><strong>安全与隐私</strong>
    <p class="muted">密钥仅在服务器配置。实时对话使用百炼按量 API，普通音频模型不能用于通话。</p></div></aside>
{:else}
  <div class="row detail-title"><a href="#providers" aria-label="返回模型服务"><Icon name="back"/></a><h1>{draft?.name ?? '服务详情'}</h1></div>
  {#if draft}
    <fieldset disabled={action.busy}>
      <section class="panel config">
        <div class="row between"><h2>服务配置</h2>
          <label class="check">{draft.enabled ? '启用' : '停用'}
            <Switch class="switch" aria-label="启用服务" checked={draft.enabled} onCheckedChange={v => { if (draft) draft.enabled = v; edit() }}><SwitchThumb /></Switch>
          </label>
        </div>
        <label>显示名称<input maxlength="48" bind:value={draft.name} oninput={edit}/></label>
        <details><summary>固定端点 · {new URL(draft.endpoint).hostname}</summary>
          <small>{draft.endpoint}</small>
          {#if id === 'dashscope'}<small>{new URL(draft.endpoint).origin.replace('https:', 'wss:')}/api-ws/v1/realtime</small>{/if}
        </details>
        <small>API Key · {draft.configured ? '服务器已配置' : '请在服务器设置 ' + (id === 'dashscope' ? 'DASHSCOPE_API_KEY' : 'OPENAI_API_KEY')}</small>
      </section>
      <section class="panel config">
        <div class="row between"><h2>可用模型</h2>
          <button class="plain" onclick={() => action.run(sync)} disabled={dirty}>拉取模型</button>
          <button class="plain" onclick={() => { adding = !adding; issue = '' }}>{adding ? '取消' : '＋ 添加模型'}</button>
        </div>
        {#if adding}
          <form class="bar" onsubmit={e => { e.preventDefault(); add() }}>
            <input aria-label="模型 ID" placeholder="模型 ID" maxlength="128" bind:value={manual} required/>
            <button>添加</button>
          </form>
          {#if issue}<p class="error" role="alert">{issue}</p>{/if}
        {/if}
        <div class="bar">
          <input type="search" aria-label="搜索模型" placeholder="搜索模型" bind:value={q} oninput={() => page = 0}/>
          <button disabled={!matches.length} onclick={() => all(true)}>全选</button>
          <button disabled={!matches.length} onclick={() => all(false)}>清空</button>
        </div>
        <small>已选 {draft.models.filter(m => m.selected).length} / {draft.models.length}{q.trim() ? ' · 批量操作仅影响 ' + matches.length + ' 个匹配项' : ''}</small>
        {#each matches.slice(page*size,(page+1)*size) as m (m.id)}
          <div class="model">
            <label><Checkbox class="box" checked={m.selected} onCheckedChange={v => { m.selected = v === true; edit() }}>
              <CheckboxIndicator><Icon name="check" size={17}/></CheckboxIndicator></Checkbox>
              <span>{m.id}</span>
            </label>
            <div class="bar">
              <span class={'badge ' + kind(m)}>{kinds[kind(m)]}</span>
              {#if m.manual}<button class="plain danger" onclick={() => {
                if (draft) draft.models = draft.models.filter(x => x.id !== m.id)
                page = 0
                edit()
              }}>移除</button>{/if}
              <select aria-label={m.id + ' 能力'} bind:value={m.override} onchange={edit}>
                <option value={null}>自动</option>
                {#each Object.entries(kinds) as [value,label]}<option {value}>{label}</option>{/each}
              </select>
            </div>
          </div>
        {:else}<p class="muted">{q ? '没有匹配项。' : '拉取模型或手动添加模型 ID。'}</p>{/each}
        {#if matches.length > size}
          <div class="row between">
            <button disabled={!page} onclick={() => page--}>上一页</button>
            {page+1} / {Math.ceil(matches.length / size)}
            <button disabled={(page+1)*size >= matches.length} onclick={() => page++}>下一页</button>
          </div>
        {/if}
      </section>
    </fieldset>
  {/if}
{/if}
{#if !draft && action.error}<p role="alert" class="error">{action.error}</p>{/if}
{#if draft}
  <div class="savebar">
    {#if action.error}<small role="alert" class="error">{action.error}</small>{/if}
    {#if notice}<small role="status">{notice}</small>{/if}
    {#if dirty}<button class="primary" disabled={action.busy || !draft.name.trim()} onclick={save}>保存更改</button>{/if}
  </div>
{/if}
