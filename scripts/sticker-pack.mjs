// Original transparent artwork bundled with Cutflow. Regenerate with the
// project's FFmpeg on PATH. No network requests or system fonts are needed.
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const dir = resolve('resources/stickers')
mkdirSync(dir, { recursive: true })
const ink = '#191924',
  white = '#fffdf4',
  gold = '#ffca39',
  rose = '#ff5369',
  mint = '#62edb7'
function paint(name, draw, animated = false) {
  const frames = []
  const size = animated ? 288 : 512
  for (let n = 0; n < (animated ? 20 : 1); n++) {
    const canvas = createCanvas(size, size)
    const c = canvas.getContext('2d')
    c.scale(size / 128, size / 128)
    c.lineCap = c.lineJoin = 'round'
    const path = (d, fill, stroke = ink, w = 4) => {
      const p = new Path2D(d)
      if (fill) {
        c.fillStyle = fill
        c.fill(p)
      }
      if (stroke) {
        c.strokeStyle = stroke
        c.lineWidth = w
        c.stroke(p)
      }
    }
    const dot = (x, y, r, fill) => {
      c.fillStyle = fill
      c.beginPath()
      c.arc(x, y, r, 0, 2 * Math.PI)
      c.fill()
    }
    function decal(d, fill) {
      path(d, null, white, 12)
      path(d, fill)
    }
    draw({ c, path, dot, decal, t: (2 * Math.PI * n) / 20 })
    frames.push(canvas.toBuffer('image/png'))
  }
  writeFileSync(resolve(dir, name + '.png'), frames[0])
  if (animated)
    execFileSync(
      process.env.CUTFLOW_FFMPEG || 'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        '-framerate',
        '20',
        '-i',
        'pipe:0',
        '-filter_complex',
        'split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=dither=none:alpha_threshold=128',
        '-loop',
        '0',
        resolve(dir, name + '.gif'),
      ],
      { input: Buffer.concat(frames) },
    )
}
paint(
  'heart',
  ({ c, t, decal, path }) => {
    const k = 0.93 + 0.06 * Math.cos(2 * t) + 0.035 * Math.sin(t)
    c.translate(64, 66)
    c.scale(k, k)
    c.rotate(-0.12)
    c.translate(-64, -66)
    decal('M64 109C 48 98 11 74 11 45 C11 16 48 5 64 34 C80 5 117 16 117 45 C117 74 80 98 64 109Z', rose)
    path('M24 46 Q25 31 39 31', null, white, 7)
  },
  true,
)
paint(
  'pointer',
  ({ c, t, decal, path }) => {
    c.translate(4 * Math.sin(t), -2 * Math.sin(t))
    decal('M13 101 Q34 49 74 44 L65 19 L115 39 L91 89 L83 64 Q48 66 13 101Z', '#ff6b42')
    path('M51 61 Q65 53 80 52', null, white, 4)
  },
  true,
)
paint(
  'spark',
  ({ c, t, decal }) => {
    for (const [i, x, y, k] of [
      [0, 49, 65, 1],
      [1, 91, 30, 0.44],
      [2, 96, 88, 0.38],
    ]) {
      c.save()
      c.translate(x, y)
      const a = k * (0.9 + 0.13 * Math.cos(t + i * 2))
      c.scale(a, a)
      decal('M0 -49 Q4 -4 36 0 Q4 4 0 49 Q-4 4 -36 0 Q-4 -4 0 -49Z', i === 1 ? '#ffa243' : gold)
      c.restore()
    }
  },
  true,
)
paint(
  'smile',
  ({ c, t, decal, path, dot }) => {
    c.translate(64, 64)
    c.rotate(-0.18 + 0.13 * Math.cos(t))
    c.translate(-64, -64)
    decal('M64 15 A49 49 0 1 1 63.99 15Z', gold)
    dot(46, 51, 6, ink)
    dot(82, 51, 6, ink)
    path('M36 69 Q61 108 92 69', null, ink, 7)
    dot(35, 68, 4, ink)
    dot(93, 68, 4, ink)
  },
  true,
)
paint('bolt', ({ decal, path }) => {
  decal('M65 12 L103 12 L79 50 L105 50 L38 116 L51 72 L24 72Z', gold)
  path('M72 22 L45 60', null, white, 5)
})
paint('check', ({ decal, path }) => {
  decal('M12 66 L29 48 L51 72 L99 22 L116 39 L51 107Z', mint)
  path('M60 75 L95 39', null, white, 4)
})
paint('pin', ({ decal, dot }) => {
  decal('M64 117 C53 100 24 76 24 49 A40 40 0 0 1 104 49 C104 76 75 100 64 117Z', rose)
  dot(64, 49, 20, ink)
  dot(64, 49, 16, white)
})
paint('star', ({ decal, path }) => {
  decal('M64 10 L79 44 L116 45 L87 71 L97 108 L64 88 L30 108 L40 71 L11 45 L49 44Z', '#ba92ff')
  path('M57 51 L65 31', null, white, 5)
})
paint('bubble', ({ decal, dot }) => {
  decal('M13 55 C13 30 35 18 66 18 C97 18 116 32 116 55 Q116 95 61 94 L32 113 L36 89 Q13 80 13 55Z', white)
  for (const x of [41, 64, 87]) dot(x, 56, 6, ink)
})
paint('ring', ({ path }) => {
  path('M94 27 C54 6 0 46 17 83 C29 110 104 104 114 58 C119 27 59 17 26 61', null, white, 12)
  path('M94 27 C54 6 0 46 17 83 C29 110 104 104 114 58 C119 27 59 17 26 61', null, '#ff4059', 7)
})
paint('burst', ({ decal, path, dot }) => {
  decal(
    'M13 39 L38 40 L37 16 L61 33 L76 11 L84 35 L114 25 L101 54 L116 68 L91 75 L103 103 L75 91 L58 117 L47 92 L18 101 L29 76 L10 63 L25 56Z',
    '#ff8862',
  )
  path('M63 48 L75 48 L66 72 L58 72Z', ink)
  dot(59, 82, 5, ink)
})
paint('crown', ({ decal, path, dot }) => {
  decal('M13 36 L46 57 L64 23 L82 57 L115 36 L101 98 L27 98Z', gold)
  path('M27 82 L101 82', null, ink, 4)
  dot(64, 63, 7, rose)
})
