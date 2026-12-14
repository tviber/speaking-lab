import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { HTTPException } from 'hono/http-exception'

const run = promisify(execFile)
export const MAX_RECORDING_BYTES = 128 * 1024 * 1024
export const MAX_DURATION_MS = 45 * 60 * 1000

function format(bytes: Buffer) {
  const prefix = bytes.toString('latin1')
  if (prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WAVE') return 'wav'
  if (prefix.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)) return 'mp3'
  if (prefix.slice(4, 8) === 'ftyp') return 'mov'
  if (prefix.startsWith('fLaC')) return 'flac'
  if (prefix.startsWith('OggS')) return 'ogg'
  if (bytes.toString('hex').startsWith('1a45dfa3')) return 'matroska'
  throw new HTTPException(415, { message: '音频格式不支持，请使用 WAV、M4A、MP3、FLAC、Ogg 或 WebM。' })
}

export async function writeUpload(req: Request, path: string, maxBytes: number) {
  const type = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (!type?.startsWith('audio/') && type !== 'application/octet-stream') {
    throw new HTTPException(415, { message: '请直接发送录音文件，不使用表单或 JSON。' })
  }
  if (!req.body) throw new HTTPException(400, { message: '录音为空。' })
  const tooLarge = () => new HTTPException(413, { message: '录音文件超过大小限制。' })
  if (Number(req.headers.get('content-length')) > maxBytes) throw tooLarge()

  let size = 0
  let prefix = Buffer.alloc(0)
  const hash = createHash('sha256')
  const input = req.body
  async function* chunks() {
    const reader = input.getReader()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) throw tooLarge()
        if (prefix.length < 12) prefix = Buffer.concat([prefix, value.subarray(0, 12 - prefix.length)])
        hash.update(value)
        yield value
      }
    } finally {
      reader.releaseLock()
    }
  }
  const file = await open(path, 'wx', 0o600)
  try { await pipeline(chunks(), file.createWriteStream()) }
  finally { await file.close() }
  return { hash: hash.digest('hex'), demuxer: format(prefix) }
}

// Force a known demuxer rather than accepting playlists or references to remote streams.
// Decode at most the time budget + 1s; count samples, not the untrusted duration tag.
export async function makePlayback(source: string, destination: string, demuxer: string, maxDurationMs: number) {
  try {
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
      '-f', demuxer, ...(demuxer === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []), '-threads', '1', '-i', source, '-map', '0:a:0',
      '-t', String(maxDurationMs / 1000 + 1), '-ac', '1', '-ar', '16000',
      '-c:a', 'pcm_s16le', '-map_metadata', '-1', '-bitexact', '-f', 'wav', '-n', destination,
    ], { timeout: 90_000, maxBuffer: 64 * 1024, killSignal: 'SIGKILL' })
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new HTTPException(503, { message: '请在本机安装 FFmpeg 后重试。' })
    }
    throw new HTTPException(415, { message: '无法解码录音；请确认文件可播放或转成 WAV 后重试。' })
  }
  const samples = (await stat(destination)).size - 44 // bitexact mono PCM WAV header
  if (samples <= 0) throw new HTTPException(415, { message: '录音里没有音频数据。' })
  if (samples > maxDurationMs * 32) throw new HTTPException(413, { message: '录音时间超过限制。' })
  return Math.ceil(samples / 32)
}

export async function playback(path: string, req: Request) {
  const { size } = await stat(path)
  const range = req.headers.get('range')
  const headers = new Headers({
    'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
  })
  let start = 0, end = size - 1
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    const invalid = () => new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
    if (!match || !(match[1] || match[2])) return invalid()
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
    if (match[1] && match[2]) end = Math.min(end, Number(match[2]))
    if (end < start || start >= size) return invalid()
    headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  }
  headers.set('Content-Length', String(end - start + 1))
  const body = req.method === 'HEAD' ? null : Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
  return new Response(body, { status: range ? 206 : 200, headers })
}
