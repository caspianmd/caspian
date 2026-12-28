/**
 * The Caspian wave as terminal pixel art, for the session header — sampled from
 * caspian-logo.png at 18×18: each pixel is the navy/teal mix of its patch of the image, so the
 * outline, the curling crest and the stripes survive at this size. Two pixels stack in each
 * character cell using half blocks (▀ / ▄ with foreground and background colours), so it takes
 * 9 lines and pixels stay square. `......` is transparent.
 */

const PIXELS = [
  '...... ...... ...... ...... ...... ...... ...... 184a6c 184a6c 184a6c 184a6c 184a6c ...... ...... ...... ...... ...... ......',
  '...... ...... ...... ...... ...... 184a6c ...... ...... ...... ...... ...... ...... 184b6c 184a6c ...... ...... ...... ......',
  '...... ...... ...... ...... 184a6c 194b6d 2e7088 3d899a 4191a0 367e92 215977 ...... ...... ...... 184b6c ...... ...... ......',
  '...... ...... ...... 184a6c 1d5272 4495a3 4ca3ad 367d92 367d92 347b90 388194 245f7b ...... ...... 184a6c ...... ...... ......',
  '...... ...... ...... 194b6d 4495a3 408f9f 3b8698 3f8d9d 347b90 25617d 1a4e6f 1c5171 ...... ...... ...... 184a6c ...... ......',
  '...... ...... ...... 2b6b85 4ba1ac 3b8698 3e8c9c 4395a3 34798f 479aa7 31748b 1a4d6e ...... ...... ...... 184a6c ...... ......',
  '...... ...... 184b6c 4aa0ab 34798f 56b4ba 347a8f 4292a1 479ba7 33788e ...... ...... 184a6c ...... ...... 184a6c ...... ......',
  '...... ...... 2f7188 4ea7b0 3c889a 3b8598 4394a2 377f93 5ec2c4 235e7a ...... ...... ...... 184a6c 184a6c ...... ...... ......',
  '1f5775 34798f 57b6bb 32768c 58b8bc 286580 479aa7 367e92 5ec2c4 205776 ...... ...... ...... ...... ...... ...... ...... ......',
  '347b90 4da6af 32768c 4fa9b2 398295 4598a5 3e8b9b 398295 56b5ba 2b6a83 ...... ...... ...... ...... ...... ...... ...... 205775',
  '235d7a 3e8b9c 59b9be 3a8597 4393a2 5ec2c4 357b90 50a9b2 3a8597 53afb6 184a6c 184a6c ...... ...... ...... 215977 3e8b9c 33788d',
  '235c79 3b8698 25617d 1e5373 25607c 30738a 2d6e86 50a9b2 388195 4ca4ae 489ca8 215a78 31758b 388194 4393a2 58b8bc 41909f 205776',
  '...... 34798f 5abbbf 4ea6af 53afb6 5ec2c4 2f7188 26627e 59b9be 377f93 4293a1 5bbdc0 388194 32768c 378094 32778d 1f5574 ......',
  '...... 215977 357c90 408e9e 3b8799 33798e 4a9fab 489da9 2b6a83 55b3b9 4597a4 357b90 378093 398396 367d92 367e92 25607c ......',
  '...... ...... 2e7088 378093 378093 4ba1ac 3b8698 418f9f 55b2b8 25607c 3c8899 55b3b9 5bbdc0 56b5ba 489ca8 2b6a84 ...... ......',
  '...... ...... ...... 30738a 58b7bc 3d8a9b 3a8497 4292a1 388194 58b8bd 4aa0ab 2e6f87 2e7088 31768c 245e7a ...... ...... ......',
  '...... ...... ...... ...... 25607c 408e9e 499da9 347a8f 4da4ae 377f93 367d92 357c91 2d6d86 1f5775 ...... ...... ...... ......',
  '...... ...... ...... ...... ...... ...... 205775 2a6882 1d5372 30728a 2e7088 205776 ...... ...... ...... ...... ...... ......'
].map((row) => row.split(' ').map((c) => (c === '......' ? null : c)))

type Rgb = [number, number, number]

const rgbOf = (hex: string): Rgb => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb

/** For terminals without 24-bit colour: a navy-to-teal ramp from the xterm 256-colour cube.
 *  Mapping each pixel to the nearest of these (not the whole palette) keeps the logo clean
 *  instead of speckled with the cube's stray blues and greys. */
const RAMP_256: { code: number; rgb: Rgb }[] = [
  { code: 23, rgb: [0, 95, 95] },
  { code: 24, rgb: [0, 95, 135] },
  { code: 30, rgb: [0, 135, 135] },
  { code: 31, rgb: [0, 135, 175] },
  { code: 73, rgb: [95, 175, 175] },
  { code: 80, rgb: [95, 215, 215] }
]

export function ansi256(hex: string): number {
  const [r, g, b] = rgbOf(hex)
  let best = RAMP_256[0]
  let bestD = Infinity
  for (const c of RAMP_256) {
    const d = (c.rgb[0] - r) ** 2 + (c.rgb[1] - g) ** 2 + (c.rgb[2] - b) ** 2
    if (d < bestD) {
      bestD = d
      best = c
    }
  }
  return best.code
}

/** 24-bit colour where the terminal says so (or is one known to support it), else 256 colours. */
export function supportsTrueColor(env: NodeJS.ProcessEnv = process.env): boolean {
  return /truecolor|24bit/i.test(env.COLORTERM ?? '') || !!env.WT_SESSION || env.TERM_PROGRAM === 'vscode' || env.TERM_PROGRAM === 'iTerm.app'
}

function fg(hex: string, trueColor: boolean): string {
  return trueColor ? `\x1b[38;2;${rgbOf(hex).join(';')}m` : `\x1b[38;5;${ansi256(hex)}m`
}

function bg(hex: string, trueColor: boolean): string {
  return trueColor ? `\x1b[48;2;${rgbOf(hex).join(';')}m` : `\x1b[48;5;${ansi256(hex)}m`
}

/** The logo as terminal lines, each exactly `logoWidth` columns wide. */
export function logoLines(trueColor = supportsTrueColor()): string[] {
  const lines: string[] = []
  for (let y = 0; y < PIXELS.length; y += 2) {
    const top = PIXELS[y]
    const bottom = PIXELS[y + 1] ?? top.map(() => null)
    let line = ''
    for (let x = 0; x < top.length; x++) {
      const t = top[x]
      const b = bottom[x]
      if (!t && !b) line += ' '
      else if (!t) line += `${fg(b!, trueColor)}▄\x1b[0m`
      else if (!b) line += `${fg(t, trueColor)}▀\x1b[0m`
      else line += `${fg(t, trueColor)}${bg(b, trueColor)}▀\x1b[0m`
    }
    lines.push(line)
  }
  return lines
}

export const logoWidth = PIXELS[0].length
