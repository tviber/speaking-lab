<script lang="ts">
  import Icon from './Icon.svelte'
  let address = $state('')
  let error = $state('')
  function connect(event: SubmitEvent) {
    event.preventDefault()
    try {
      const url = new URL(address)
      if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
          url.search || url.hash || url.hostname.endsWith('.invalid')) throw new Error()
      location.assign('/connect?origin=' + encodeURIComponent(url.origin))
    } catch { error = '请输入完整 HTTPS 地址，不含路径、用户名或密钥。' }
  }
</script>

<section class="story welcome">
  <svg class="waves" viewBox="0 0 400 250" preserveAspectRatio="none" aria-hidden="true">
    {#each Array(32) as _,i}
      <path d={'M60 255 C 160 120 191 ' + (315-i*3) + ' 270 165 S 370 ' + (i*6) + ' 410 ' + (40+i*5)} stroke="#abffc7" opacity={.72-i*.02} fill="none" stroke-width=".8"/>
    {/each}
  </svg>
  <h1>开口，从今天开始。</h1>
  <div class="dash"></div>
  <h2 lang="en">One story<br/>a day.</h2>
</section>
<form class="panel stack" onsubmit={connect}>
  <h2>连接工作区</h2>
  <label>Speaking Lab 服务器<input type="url" autocomplete="url" required placeholder="https://speak.example.com" bind:value={address}/></label>
  <small>只连接你信任的服务器。登录密码和录音会发送到这个地址。</small>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <button class="primary">连接并登录 <Icon name="next" size={17}/></button>
</form>
<a class="tile" href="#offline"><span class="glyph"><Icon name="recordings"/></span><span class="fill">先练一题<small>离线录音和回听，离开后清除</small></span><Icon name="next"/></a>
