import { HTTPException } from 'hono/http-exception'
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export function filesAt(dataDir: string) {
  const dir = join(dataDir, 'media')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = (id: string) => ({
    upload: join(dir, id + '.part'), source: join(dir, id + '.source'),
    pcm: join(dir, id + '.wav'), staging: join(dir, id + '.tmp'), audio: join(dir, id + '.mp3'),
  })
  function recover(has: (id: string) => boolean) {
    let unlinked = 0
    for (const filename of readdirSync(dir)) {
      const entry = /^([a-f0-9-]{36})\.(part|source|wav|tmp|mp3)$/.exec(filename)
      if (!entry) continue
      if (entry[2] === 'source' || entry[2] === 'mp3') {
        // A restored or mismatched database is not evidence that the user deleted these files.
        if (!has(entry[1])) unlinked++
      } else rmSync(join(dir, filename), { force: true })
    }
    if (unlinked) console.warn('Unlinked media files preserved; check the database and backups:', unlinked)
  }
  function remove(id: string) {
    for (const file of Object.values(path(id))) rmSync(file, { force: true })
  }
  return { path, remove, recover }
}
type Paths = ReturnType<ReturnType<typeof filesAt>['path']>

function demuxer(prefix: Uint8Array) {
  const tag = String.fromCharCode(...prefix)
  if (tag.startsWith('RIFF') && tag.slice(8, 12) === 'WAVE') return 'wav'
  if (tag.startsWith('fLaC')) return 'flac'
  if (tag.startsWith('OggS')) return 'ogg'
  if (tag.slice(4, 8) === 'ftyp') return 'mov'
  if (tag.startsWith('\x1a\x45\xdf\xa3')) return 'matroska'
  if (tag.startsWith('ID3') || (prefix[0] === 255 && (prefix[1] & 224) === 224)) return 'mp3'
  throw new HTTPException(415, { message: '请选择 WAV、MP3、M4A、FLAC、Ogg 或 WebM 文件。' })
}

export async function upload(request: Request, files: Paths, max: number) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (!type.startsWith('audio/') && !['application/octet-stream', 'application/ogg', 'video/webm'].includes(type)) {
    throw new HTTPException(415, { message: '请直接上传音频文件。' })
  }
  if (!request.body) throw new HTTPException(400, { message: '录音为空。' })
  const tooLarge = () => new HTTPException(413, { message: '录音文件超过大小限制。' })
  if (Number(request.headers.get('content-length')) > max) throw tooLarge()
  const sink = Bun.file(files.upload).writer({ highWaterMark: 256 * 1024 })
  const sha = new Bun.CryptoHasher('sha256')
  const prefix = new Uint8Array(12)
  let bytes = 0
  try {
    for await (const chunk of request.body) {
      if (chunk.byteLength + bytes > max) throw tooLarge()
      if (bytes < prefix.length) prefix.set(chunk.subarray(0, prefix.length - bytes), bytes)
      bytes += chunk.byteLength
      sha.update(chunk)
      sink.write(chunk)
      await sink.flush()
    }
    request.signal.throwIfAborted()
  } finally {
    await sink.end()
  }
  const format = demuxer(prefix)
  renameSync(files.upload, files.source)
  return { sha256: sha.digest('hex'), format }
}

// The worker runs one subprocess at a time. Spawn an argv array, never a shell command.
export async function run(argv: string[], signal: AbortSignal, timeout: number) {
  signal.throwIfAborted()
  const child = Bun.spawn(argv, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  const kill = () => child.kill('SIGKILL')
  const timer = setTimeout(kill, timeout)
  signal.addEventListener('abort', kill, { once: true })
  try {
    const decoder = new TextDecoder()
    let size = 0, output = ''
    for await (const chunk of child.stdout) {
      size += chunk.byteLength
      if (size > 4 * 1024 * 1024) throw Error('Command output too large')
      output += decoder.decode(chunk, { stream: true })
    }
    if ((await child.exited) !== 0) throw Error('Command failed')
    signal.throwIfAborted()
    return output + decoder.decode()
  } finally {
    signal.removeEventListener('abort', kill)
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) kill()
    await child.exited
  }
}

export async function decode(files: Paths, format: string, maxDuration: number, signal: AbortSignal) {
  const ffmpeg = ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-threads', '1', '-n']
  // Select a known audio demuxer and cap actual decoded samples rather than trusting container metadata.
  await run([...ffmpeg, '-f', format, ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
    '-i', files.source, '-map', '0:a:0', '-map_metadata', '-1', '-ac', '1', '-ar', '16000',
    '-t', String(maxDuration / 1000 + 1), '-c:a', 'pcm_s16le', '-bitexact', '-f', 'wav', files.pcm], signal, 90_000)
  const bytes = Bun.file(files.pcm).size - 44
  if (bytes <= 0) throw Error('No audio')
  if (bytes > maxDuration * 32) throw new HTTPException(413, { message: '录音时长超过限制。' })
  // The short-lived PCM file doubles as ASR input. Only the original and a compact browser copy persist.
  await run([...ffmpeg, '-f', 'wav', '-i', files.pcm, '-map_metadata', '-1', '-c:a', 'libmp3lame',
    '-b:a', '64k', '-f', 'mp3', files.staging], signal, 120_000)
  signal.throwIfAborted()
  renameSync(files.staging, files.audio)
  return Math.ceil(bytes / 32)
}

export async function playback(file: string, range?: string) {
  const audio = Bun.file(file)
  if (!await audio.exists()) throw new HTTPException(404, { message: '音频尚不可用。' })
  const size = audio.size
  const headers = new Headers({ 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' })
  if (!range) return new Response(audio, { headers })
  const parts = /^bytes=(\d*)-(\d*)$/.exec(range)
  const invalid = () => new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
  if (!parts || (!parts[1] && !parts[2])) return invalid()
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
  if (start > end || start >= size) return invalid()
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  headers.set('Content-Length', String(end - start + 1))
  return new Response(audio.slice(start, end + 1), { headers, status: 206 })
}
