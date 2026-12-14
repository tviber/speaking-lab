import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'

function wav(seconds: number) {
  const rate = 16_000, length = rate * 2 * seconds, audio = Buffer.alloc(44 + length)
  audio.write('RIFF'); audio.writeUInt32LE(36 + length,4); audio.write('WAVEfmt ',8)
  audio.writeUInt32LE(16,16); audio.writeUInt16LE(1,20); audio.writeUInt16LE(1,22)
  audio.writeUInt32LE(rate,24); audio.writeUInt32LE(rate*2,28); audio.writeUInt16LE(2,32)
  audio.writeUInt16LE(16,34); audio.write('data',36); audio.writeUInt32LE(length,40)
  for (let i=0; i<length/2; i++) audio.writeInt16LE(Math.round(900 * Math.sin(i*0.12)), 44+i*2)
  return audio
}

test('mobile modal focus, real FFmpeg upload, protected evidence and range playback', async ({page}) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('/')
  const open = page.getByRole('button', {name:'导入录音'})
  await open.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(open).toBeFocused()
  await open.click()
  const audio = wav(18)
  await dialog.getByLabel('选择录音').setInputFiles({name:'practice.wav',mimeType:'audio/wav',buffer:audio})
  const imported = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/recordings')
  await dialog.getByRole('button',{name:'开始导入'}).click()
  const upload = await imported
  expect(upload.ok()).toBeTruthy()
  const { id } = await upload.json()
  await expect.poll(async () => (await (await page.request.get(`/api/recordings/${id}/status`)).json()).status).toBe('ready')
  const file = await page.request.get(`/api/recordings/${id}/audio`,{headers:{Range:'bytes=0-127'}})
  expect(file.status()).toBe(206)
  expect((await file.body()).byteLength).toBe(128)
  await page.goto(`/#recordings/${id}`)
  await expect(page.locator('audio')).toBeVisible()
  await page.locator('audio').evaluate(el => { el.currentTime = 4 })
  await expect.poll(() => page.locator('audio').evaluate(el => el.currentTime)).toBeCloseTo(4, 0)
  const sidecar = {
    sha256:createHash('sha256').update(audio).digest('hex'),engine:'test',model:'reference',version:'1',
    spans:[{startMs:2000,endMs:8000,text:'Yesterday I goed to the court.',speaker:'user',overlap:false}]
  }
  const recognized = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/transcripts'))
  await page.getByLabel('转录 JSON').setInputFiles({name:'transcript.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sidecar))})
  await page.getByRole('button',{name:'导入转录'}).click()
  expect((await recognized).ok()).toBeTruthy()
  await expect(page.getByText(sidecar.spans[0]!.text,{exact:true}).first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(errors).toEqual([])
})

test('text evidence and blind retest preserve not-observed after reload', async ({page}) => {
  const utterance = 'Yesterday I goed to the court.'
  const correction = 'Yesterday I went to the court.'
  await page.goto('/#samples')
  await page.getByLabel('我的英文转录').fill(utterance)
  await page.getByRole('button',{name:'保存转录'}).click()
  await expect(page).toHaveURL(/#evidence$/)
  await page.getByLabel('原句（逐字摘录）').fill(utterance)
  await page.getByLabel('最小改法').fill(correction)
  await page.getByLabel('目标名称').fill('过去事件动词')
  await page.getByRole('button',{name:'已核对，加入训练'}).click()
  await page.getByRole('button',{name:'已练习，安排无提示复测'}).click()
  const start = page.getByRole('link',{name:/开始复测/})
  await start.click()
  await expect(page.getByRole('heading',{name:'无提示复测',exact:true})).toBeVisible()
  await expect(page.getByText(correction,{exact:true})).toHaveCount(0)
  await page.getByLabel('我的回答').fill('I usually practice in the evening.')
  await page.getByRole('button',{name:'提交回答'}).click()
  await expect(page.getByText(correction,{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'未观察到',exact:true}).click()
  const history = page.getByRole('status').filter({hasText:'已记录：未观察到'})
  await expect(history.first()).toBeVisible()
  await page.reload()
  await expect(history.first()).toBeVisible()
})
