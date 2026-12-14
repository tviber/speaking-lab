import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from 'bun:sqlite'
import { createApp } from '../apps/server/app.ts'
import { dbName } from '../apps/server/storage.ts'

test('missing or empty database never deletes finalized user media', async () => {
  const dir = await mkdtemp(join(tmpdir(),'speaking-missing-db-'))
  const name = join(dir,'media',crypto.randomUUID()+'.source')
  try {
    await mkdir(join(dir,'media'))
    await Bun.write(name,'personal audio bytes')
    expect(() => createApp({dataDir:dir})).toThrow(/missing/)
    expect(await Bun.file(join(dir,dbName)).exists()).toBe(false)
    new Database(join(dir,dbName)).close()
    expect(() => createApp({dataDir:dir})).toThrow(/empty/)
    expect(await Bun.file(name).text()).toBe('personal audio bytes')
  } finally { await rm(dir,{recursive:true,force:true}) }
})

test('backup refuses active storage and its copy restores both data and media', async () => {
  const dir = await mkdtemp(join(tmpdir(),'speaking-backup-test-'))
  const dataDir = join(dir,'original')
  const copy = join(dir,'copy')
  const backup = async () => {
    const p = Bun.spawn([process.execPath,'scripts/backup.ts',copy], {
      env:{...process.env,SPEAKING_DATA_DIR:dataDir}, stdout:'ignore', stderr:'pipe',
    })
    const stderr = await new Response(p.stderr).text()
    return {code:await p.exited, stderr}
  }
  const app = createApp({dataDir})
  let restored: ReturnType<typeof createApp> | undefined
  try {
    const sample = await app.app.request('http://localhost/api/training/samples',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Yesterday I tried to keep my feet together.'})
    })
    expect(sample.status).toBe(201)
    const bytes = Buffer.alloc(44+32000)
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVEfmt ',8)
    bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(1,22); bytes.writeUInt32LE(16000,24)
    bytes.writeUInt32LE(32000,28); bytes.writeUInt16LE(2,32); bytes.writeUInt16LE(16,34)
    bytes.write('data',36); bytes.writeUInt32LE(32000,40)
    const recording = await app.app.request('http://localhost/api/recordings',{method:'POST',headers:{'Content-Type':'audio/wav'},body:bytes})
    expect(recording.status).toBe(201)
    const {id} = await recording.json() as {id:string}
    expect((await backup()).stderr).toContain('already using')
    await app.stop()
    expect(await backup()).toEqual({code:0,stderr:''})
    expect((await backup()).code).not.toBe(0)
    restored = createApp({dataDir:copy})
    const samples = await restored.app.request('http://localhost/api/training/samples')
    expect(await samples.text()).toContain('Yesterday I tried')
    const original = await restored.app.request('http://localhost/api/recordings/'+id+'/original')
    expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes)
  } finally {
    await restored?.stop()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  }
})
