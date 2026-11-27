import type { EngineInterface, Register, Timer } from 'claude-code'

// Plays a clip from Whiplash on a loop under the thinking spinner.
//
// The media is not in the repo: the first session downloads it from the
// GitHub release MEDIA_TAG into the plugin's data folder (curl + tar), and a
// checkout with its own media/ folder (development) uses that instead.
//
// Terminals with inline images (kitty, Ghostty; iTerm2 3.5+ and tmux with
// passthrough, by bytes) get real pictures: the PNG frames in frames/.
// Every other terminal gets a character video from short.rgb (raw rgb24,
// RAW_WIDTH x RAW_HEIGHT pixels a frame), drawn as 'quadrant' cells (2x2
// pixels split into the two colours that fit best) or 'half' cells (upper-half
// block, 1x2 pixels). If a terminal turns out not to draw images, the mod
// drops to the character video by itself.

// The clip's own rate (NTSC 29.97 fps); frames are picked by elapsed time, so
// a terminal that can't keep up skips frames instead of playing slow.
const FPS = 30000 / 1001
// Bump the tag when the clip changes: a new name is downloaded once.
const MEDIA_TAG = 'media-v1'
const MEDIA_URL = `https://github.com/Jaksy-dev/cc-whiplash-plugin/releases/download/${MEDIA_TAG}/whiplash-media.tar.gz`
const FRAME_COUNT = 479
// PNG frames: frames/001.png .. 479.png, 960x402 (2.39:1).
const PNG_WIDTH = 960
const PNG_HEIGHT = 402
// Character-video source pixels.
const WIDTH = 256
const HEIGHT = 108
const FRAME_BYTES = WIDTH * HEIGHT * 3
const MAX_IMAGE_COLUMNS = 160
const MAX_RASTER_COLUMNS = 128
const KEY = 'whiplash'
const HALF_BLOCK = 0x2580
// Quadrant glyph by mask of foreground pixels: 1 top-left, 2 top-right,
// 4 bottom-left, 8 bottom-right.
const QUADRANTS = [
  0x20, 0x2598, 0x259d, 0x2580, 0x2596, 0x258c, 0x259e, 0x259b,
  0x2597, 0x259a, 0x2590, 0x259c, 0x2584, 0x2599, 0x259f, 0x2588,
]

// 'file': the terminal reads each PNG itself. 'bytes': the mod hands it each
// PNG (iTerm2, tmux). 'raster': character video.
type Mode = 'file' | 'bytes' | 'raster'

// Playback state lives in the module: a reload simply restarts the clip.
const player = {
  // The folder holding frames/ and short.rgb, once it is there.
  media: null as string | null,
  fetching: null as Promise<string> | null,
  mode: 'raster' as Mode,
  style: 'quadrant' as 'quadrant' | 'half',
  frames: null as Uint8Array | null,
  loading: null as Promise<Uint8Array> | null,
  pngs: new Map<number, string>(),
  frame: 0,
  timers: new Map<string, Timer>(),
  hasLoggedDeny: false,
  columns: 56,
  rows: 16,
}

// The module's lib is es2023, so base64 is done by hand.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_INDEX = new Uint8Array(128)
for (let i = 0; i < B64.length; i++) B64_INDEX[B64.charCodeAt(i)] = i

function toBase64(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const n = bytes[i]! << 16
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + '=='
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + '='
  }
  return out
}

function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/=+$/, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let o = 0
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64_INDEX[clean.charCodeAt(i)]! << 18) |
      (B64_INDEX[clean.charCodeAt(i + 1)]! << 12) |
      ((B64_INDEX[clean.charCodeAt(i + 2)] ?? 0) << 6) |
      (B64_INDEX[clean.charCodeAt(i + 3)] ?? 0)
    if (o < out.length) out[o++] = n >> 16
    if (o < out.length) out[o++] = (n >> 8) & 255
    if (o < out.length) out[o++] = n & 255
  }
  return out
}

function halfCellsFor(data: Uint8Array, index: number, columns: number, rows: number): string {
  const words = new Uint32Array(columns * rows * 3)
  const base = index * FRAME_BYTES
  const pixelRows = rows * 2
  let w = 0
  for (let row = 0; row < rows; row++) {
    const top = base + Math.floor(((row * 2) * HEIGHT) / pixelRows) * WIDTH * 3
    const bottom = base + Math.floor(((row * 2 + 1) * HEIGHT) / pixelRows) * WIDTH * 3
    for (let col = 0; col < columns; col++) {
      const x = Math.floor((col * WIDTH) / columns) * 3
      const t = top + x
      const b = bottom + x
      words[w++] = HALF_BLOCK
      words[w++] = (data[t]! << 16) | (data[t + 1]! << 8) | data[t + 2]!
      words[w++] = (data[b]! << 16) | (data[b + 1]! << 8) | data[b + 2]!
    }
  }
  return toBase64(new Uint8Array(words.buffer))
}

function quadrantCellsFor(data: Uint8Array, index: number, columns: number, rows: number): string {
  const words = new Uint32Array(columns * rows * 3)
  const base = index * FRAME_BYTES
  const pw = columns * 2
  const ph = rows * 2
  const xs = new Int32Array(pw)
  for (let x = 0; x < pw; x++) xs[x] = Math.floor((x * WIDTH) / pw) * 3
  const r = new Float64Array(4)
  const g = new Float64Array(4)
  const b = new Float64Array(4)
  let w = 0
  for (let row = 0; row < rows; row++) {
    const y0 = base + Math.floor((row * 2 * HEIGHT) / ph) * WIDTH * 3
    const y1 = base + Math.floor(((row * 2 + 1) * HEIGHT) / ph) * WIDTH * 3
    for (let col = 0; col < columns; col++) {
      const offsets = [y0 + xs[col * 2]!, y0 + xs[col * 2 + 1]!, y1 + xs[col * 2]!, y1 + xs[col * 2 + 1]!]
      for (let i = 0; i < 4; i++) {
        const o = offsets[i]!
        r[i] = data[o]!
        g[i] = data[o + 1]!
        b[i] = data[o + 2]!
      }
      // Try every split of the 4 pixels into two groups; keep the one whose
      // group averages are closest to the pixels.
      let bestMask = 15
      let bestError = Infinity
      let bestFg = 0
      let bestBg = 0
      for (let mask = 1; mask < 16; mask += 1) {
        if (mask !== 15 && mask & 8) continue // a mask and its complement are the same split
        let fr = 0, fg = 0, fb = 0, fn = 0, br = 0, bg = 0, bb = 0, bn = 0
        for (let i = 0; i < 4; i++) {
          if (mask & (1 << i)) { fr += r[i]!; fg += g[i]!; fb += b[i]!; fn++ }
          else { br += r[i]!; bg += g[i]!; bb += b[i]!; bn++ }
        }
        fr /= fn; fg /= fn; fb /= fn
        if (bn > 0) { br /= bn; bg /= bn; bb /= bn }
        let error = 0
        for (let i = 0; i < 4; i++) {
          const isFg = (mask & (1 << i)) !== 0
          const dr = r[i]! - (isFg ? fr : br)
          const dg = g[i]! - (isFg ? fg : bg)
          const db = b[i]! - (isFg ? fb : bb)
          error += dr * dr + dg * dg + db * db
        }
        if (error < bestError) {
          bestError = error
          bestMask = mask
          bestFg = (Math.round(fr) << 16) | (Math.round(fg) << 8) | Math.round(fb)
          bestBg = bn > 0 ? (Math.round(br) << 16) | (Math.round(bg) << 8) | Math.round(bb) : bestFg
        }
      }
      words[w++] = QUADRANTS[bestMask]!
      words[w++] = bestFg
      words[w++] = bestBg
    }
  }
  return toBase64(new Uint8Array(words.buffer))
}

function cellsFor(data: Uint8Array, index: number, columns: number, rows: number): string {
  return player.style === 'half'
    ? halfCellsFor(data, index, columns, rows)
    : quadrantCellsFor(data, index, columns, rows)
}

async function readFrames($: EngineInterface): Promise<Uint8Array> {
  const path = `${player.media}/short.rgb`
  const { size } = await $.fs.stat(path)
  const all = new Uint8Array(size)
  const chunk = 4 * 1024 * 1024 - ((4 * 1024 * 1024) % FRAME_BYTES)
  for (let offset = 0; offset < size; offset += chunk) {
    const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: chunk })
    all.set(fromBase64(base64), offset)
  }
  player.frames = all
  return all
}

function loadRaster($: EngineInterface): Promise<Uint8Array> {
  player.loading ??= readFrames($)
  return player.loading
}

function pngPath($: EngineInterface, index: number): string {
  return `${player.media}/frames/${String(index + 1).padStart(3, '0')}.png`
}

// The PNG bytes of one frame, kept once read (479 frames, ~75 MB).
async function pngBytes($: EngineInterface, index: number): Promise<string> {
  const cached = player.pngs.get(index)
  if (cached !== undefined) return cached
  const { base64 } = await $.fs.read(pngPath($, index), { as: 'bytes' })
  player.pngs.set(index, base64)
  return base64
}

async function run($: EngineInterface, argv: string[]) {
  const { exitCode, stderr } = await $.process.run(argv, { timeoutMs: 10 * 60 * 1000 })
  if (exitCode !== 0) throw new Error(`${argv[0]} exited ${exitCode}: ${stderr.trim()}`)
}

// Where the media is: the checkout's media/ when it has one, else the data
// folder's copy, downloaded and unpacked the first time.
async function fetchMedia($: EngineInterface): Promise<string> {
  const local = `${$.plugin.root}/media`
  if (await $.fs.exists(`${local}/short.rgb`)) return local
  const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!data) throw new Error('no plugin data folder')
  const dir = `${data}/${MEDIA_TAG}`
  const done = `${dir}/.complete`
  if (await $.fs.exists(done)) return dir
  $.ui.log(`whiplash: downloading the clip (~100 MB, once) to ${dir}`)
  const archive = `${data}/${MEDIA_TAG}.tar.gz`
  await $.fs.write(`${dir}/.unpacking`, '') // makes the folder for tar
  await run($, ['curl', '-fsSL', '--retry', '2', '-o', archive, MEDIA_URL])
  await run($, ['tar', '-xzf', archive, '-C', dir])
  await $.fs.write(archive, '') // no delete call: empty it instead
  await $.fs.write(done, MEDIA_TAG)
  $.ui.log('whiplash: clip ready')
  return dir
}

// Starts the download once a session; a failure waits for the next session.
function ensureMedia($: EngineInterface) {
  if (player.fetching !== null) return
  player.fetching = fetchMedia($).then(async dir => {
    player.media = dir
    if (player.mode === 'raster') await loadRaster($)
    return dir
  })
  player.fetching
    .then(() => $.ui.invalidate('ui.render'))
    .catch(err => $.ui.log(`whiplash: no clip this session: ${err}`))
}

// Which way to draw, from what the environment says about the terminal.
async function detectMode($: EngineInterface): Promise<Mode> {
  const term = (await $.env.get('TERM')) ?? ''
  const program = (await $.env.get('TERM_PROGRAM')) ?? ''
  const isKitty = (await $.env.get('KITTY_WINDOW_ID')) !== undefined || term === 'xterm-kitty'
  const isGhostty = (await $.env.get('GHOSTTY_RESOURCES_DIR')) !== undefined
    || term === 'xterm-ghostty' || program === 'ghostty'
  const isITerm = program === 'iTerm.app'
  const isTmux = (await $.env.get('TMUX')) !== undefined
  if ((isKitty || isGhostty) && !isTmux) return 'file'
  if (isKitty || isGhostty || isITerm) return 'bytes'
  return 'raster'
}

async function imageSource($: EngineInterface, index: number) {
  return player.mode === 'file'
    ? { file: pngPath($, index), format: 'png' as const }
    : { png: await pngBytes($, index) }
}

// Fit the clip into the terminal: at most maxColumns wide, ~60% of its height.
// A cell is about twice as tall as wide, so rows = columns * aspect / 2.
function sizeFor(viewport: { columns: number; rows: number } | undefined, maxColumns: number) {
  let columns = Math.max(16, Math.min(maxColumns, (viewport?.columns ?? 80) - 4))
  let rows = Math.round((columns * PNG_HEIGHT) / PNG_WIDTH / 2)
  const maxRows = Math.max(8, Math.floor((viewport?.rows ?? 40) * 0.6))
  if (rows > maxRows) {
    rows = maxRows
    columns = Math.round((rows * 2 * PNG_WIDTH) / PNG_HEIGHT)
  }
  return { columns, rows }
}

function stop(requestId: string) {
  player.timers.get(requestId)?.cancel()
  player.timers.delete(requestId)
}

// The terminal can't draw the picture: switch to the character video.
function fallBack($: EngineInterface, deny: string) {
  $.ui.log(`whiplash: images not shown here (${deny}); playing the character version`)
  player.mode = 'raster'
  for (const id of [...player.timers.keys()]) stop(id)
  loadRaster($)
    .then(() => $.ui.invalidate('ui.render'))
    .catch(err => $.ui.log(`whiplash: could not load short.rgb: ${err}`))
}

function play($: EngineInterface, requestId: string) {
  if (player.timers.has(requestId)) return
  let isBusy = false
  let misses = 0
  let start: number | undefined
  const timer = $.clock.every(Math.round(1000 / FPS), async () => {
    if (isBusy) return
    const mode = player.mode
    const frames = player.frames
    if (mode === 'raster' && frames === null) return
    isBusy = true
    try {
      const now = await $.clock.now()
      start ??= now - player.frame * (1000 / FPS)
      const next = Math.floor(((now - start) * FPS) / 1000) % FRAME_COUNT
      if (next === player.frame) return
      const { deny } = mode === 'raster'
        ? await $.ui.blit({
            requestId,
            key: KEY,
            columns: player.columns,
            rows: player.rows,
            cells: cellsFor(frames!, next % Math.floor(frames!.length / FRAME_BYTES), player.columns, player.rows),
          })
        : await $.ui.blit({ requestId, key: KEY, source: await imageSource($, next) })
      if (deny === undefined) {
        player.frame = next
        misses = 0
        return
      }
      // The terminal draws the Image's alt: no image support after all.
      if (mode !== 'raster' && /alt|placeholder|cannot read/i.test(deny)) {
        fallBack($, deny)
        return
      }
      // A refusal right after the render is the element not mounted yet; only
      // give up after ~2s of refusals (the spinner is really gone).
      if (++misses === 1 && !player.hasLoggedDeny) {
        player.hasLoggedDeny = true
        $.ui.log(`whiplash: frame refused (${deny}); retrying`)
      }
      if (misses > FPS * 2) stop(requestId)
    } finally {
      isBusy = false
    }
  })
  player.timers.set(requestId, timer)
}

export const register: Register = (on, options) => {
  player.style = options.style === 'half' ? 'half' : 'quadrant'

  on('session.start', async ($, e, next) => {
    player.mode = await detectMode($)
    // Fetch (first time) and read the media up front so the first spinner
    // plays at once.
    ensureMedia($)
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    for (const id of [...player.timers.keys()]) stop(id)
    return next(e)
  })

  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { Box, Raster, Image } = $.ui.resolve(e)
    const line = await next(e)
    // Until the media is there (downloading, or it failed): the plain spinner.
    if (player.media === null) {
      ensureMedia($)
      return line
    }
    if (player.mode === 'raster') {
      const data = player.frames
      if (data === null) return line
      const { columns, rows } = sizeFor(e.viewport, MAX_RASTER_COLUMNS)
      player.columns = columns
      player.rows = rows
      play($, e.requestId)
      const index = player.frame % Math.floor(data.length / FRAME_BYTES)
      return (
        <Box flexDirection="column">
          {line}
          <Raster key={KEY} columns={columns} rows={rows} cells={cellsFor(data, index, columns, rows)} />
        </Box>
      )
    }
    const { columns, rows } = sizeFor(e.viewport, MAX_IMAGE_COLUMNS)
    player.columns = columns
    player.rows = rows
    const source = await imageSource($, player.frame)
    play($, e.requestId)
    return (
      <Box flexDirection="column">
        {line}
        <Image key={KEY} columns={columns} rows={rows} source={source} alt=" " />
      </Box>
    )
  })
}
