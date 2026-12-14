// Self-contained: the upload-only listener must never serve the local review application.
export function uploadPage(nonce: string, maxBytes: number) {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>提交录音 · Speaking Lab</title>
<style nonce="${nonce}">
:root{font:17px/1.6 system-ui,sans-serif;color:#172e42;background:#f2f6f9;accent-color:#09645a}
main{margin:5vh auto;max-width:26rem;background:white;padding:1.3rem;border-radius:1rem}
h1{font-size:1.55rem;margin:.5rem 0}p{font-size:.9rem;color:#446173}
label,small,output{display:block;margin:.9rem 0}small{color:#09645a;font-weight:bold}
select,input,button{font:inherit;max-width:100%;box-sizing:border-box}
select,input:not([type=checkbox]),button{display:block;padding:.7rem;width:100%;border:1px solid #b4c5d2;border-radius:.55rem;margin-top:.35rem}
input[type=checkbox]{width:1rem;height:1rem;vertical-align:middle}
button{color:white;background:#09645a;font-weight:bold}button:disabled{opacity:.56}
progress{width:100%}
</style>
<main>
<small>Speaking Lab / 录音收件箱</small>
<h1>把对话发到电脑</h1>
<p>仅提交有权录制的音频。手机不会读取电脑上的训练记录。上传后，请在电脑上确认转录和说话人。</p>
<form autocomplete="off">
<label>上传密钥<input id="key" type="password" required autocomplete="off" spellcheck="false" autocapitalize="off"></label>
<label>选择录音（最多 ${Math.floor(maxBytes / 1048576)} MiB）<input id="audio" type="file" accept="audio/*,.m4a,.wav,.mp3,.flac,.webm" required></label>
<label><input id="single" type="checkbox"> 录音里只有我说话</label>
<label>录音类型<select id="protocol">
<option value="">自由聊天</option>
<option value="narrative-60s-v1">60 秒标准叙述</option>
<option value="explanation-60s-v1">60 秒标准解释</option>
</select></label>
<button>上传录音</button>
<progress hidden max="100"></progress>
<output aria-live="polite"></output>
</form>
</main>
<script nonce="${nonce}">
const select = s => document.querySelector(s)
const button = select('button'), progress = select('progress'), output = select('output')
const message = text => output.textContent = text
if (!window.isSecureContext) {
  message('只能在 HTTPS 或本机页面上传。')
  button.disabled = true
}
const labels = {
  queued: '已收到，正在排队。', processing: '正在转录，请稍候。',
  manual: '录音已保存，请在电脑上手动标注。', ready: '转录完成。请在电脑上复核。',
  failed: '录音已保存，但转录失败。请在电脑上检查并重试。'
}
async function track(job, authorization) {
  let status = job.status
  for (let i = 0; i < 90; i++) {
    message((job.duplicate ? '已有相同录音。' : '') + (labels[status] || '已收到录音。'))
    if (status !== 'processing' && status !== 'queued') return
    await new Promise(resolve => setTimeout(resolve, 3000))
    const response = await fetch('/api/jobs/' + encodeURIComponent(job.id), {
      headers: {Authorization:authorization, 'X-Upload-Receipt':job.receipt},
      credentials:'omit', redirect:'error', signal:AbortSignal.timeout(10000)
    })
    if (!response.ok) throw Error()
    status = (await response.json()).status
  }
  message('录音已保存，可在电脑上查看进度。')
}
select('form').onsubmit = event => {
  event.preventDefault()
  if (button.disabled) return
  const file = select('#audio').files[0]
  if (!file || !file.size || file.size > ${maxBytes}) return message('请选择有效且未超限的录音。')
  const token = select('#key').value.trim()
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) return message('请检查上传密钥。')
  const authorization = 'Bearer ' + token
  const xhr = new XMLHttpRequest()
  xhr.open('POST','/api/recordings')
  xhr.timeout = 280000
  xhr.responseType = 'json'
  xhr.setRequestHeader('Authorization',authorization)
  xhr.setRequestHeader('Content-Type',file.type.startsWith('audio/') ? file.type : 'application/octet-stream')
  if (select('#single').checked) xhr.setRequestHeader('X-Single-Speaker','1')
  if (select('#protocol').value) xhr.setRequestHeader('X-Protocol',select('#protocol').value)
  button.disabled = true
  progress.hidden = false
  progress.value = 0
  message('上传中，请保持页面打开。')
  xhr.upload.onprogress = e => { if(e.lengthComputable) progress.value = e.loaded / e.total * 100 }
  const finish = () => { button.disabled = false; progress.hidden = true }
  xhr.onload = async () => {
    progress.hidden = true
    try {
      if (xhr.status !== 200 && xhr.status !== 202) return message(xhr.response?.error || '未上传，请稍后重试。')
      select('form').reset()
      await track(xhr.response,authorization)
    } catch { message('录音已收到。请在电脑上查看处理进度。') }
    finally { finish() }
  }
  xhr.onerror = xhr.ontimeout = () => { finish(); message('网络中断，请重新上传同一文件，系统会去重。') }
  xhr.send(file)
}
</script></html>`
}
