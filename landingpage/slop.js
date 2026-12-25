// Paints a parody of an AI-generated picture, pixel by pixel and without any AI model:
// a chrome robot with too many fingers, a neon sandcastle and a banner that can't spell SANDBOX.

const LOOKS = [
  { text: 'SADNBOX', fingers: 7, sky: [[38, 6, 92], [214, 20, 170], [255, 132, 30]], glow: [0, 235, 255], castle: [255, 60, 190] },
  { text: 'SANBDOX', fingers: 6, sky: [[4, 18, 96], [0, 130, 220], [255, 60, 150]], glow: [255, 230, 40], castle: [120, 60, 255] },
  { text: 'SNADBOOX', fingers: 8, sky: [[70, 0, 70], [250, 40, 60], [255, 210, 40]], glow: [60, 255, 150], castle: [0, 170, 255] },
];

const GLYPHS = {
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  N: ['10001', '11001', '11001', '10101', '10011', '10011', '10001'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
};

export const SLOP_RATIO = 1.9;       // width / height
const WHITE = [255, 255, 255];
const clamp = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const add = (a, b, t) => a.map((v, i) => v + b[i] * t);
const dim = (a, t) => a.map(v => v * t);
const falloff = (distance, reach) => Math.exp(-((distance / reach) ** 2));

// A glossy ball: lit from the upper left, with a glowing rim. Returns null outside of it.
function ball(x, y, cx, cy, rx, ry, color, rim) {
  const nx = (x - cx) / rx, ny = (y - cy) / ry, d = nx * nx + ny * ny;
  if (d > 1) return null;
  const nz = Math.sqrt(1 - d), light = clamp(-nx * .5 - ny * .6 + nz * .6);
  let out = dim(color, .18 + light * .95);
  out = add(out, rim, (1 - nz) ** 2 * .9);
  return add(out, WHITE, falloff(Math.hypot(nx + .4, ny + .45), .2));
}

// A glossy tube between two points.
function tube(x, y, ax, ay, bx, by, radius, color, rim) {
  const dx = bx - ax, dy = by - ay;
  const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
  return ball(x, y, ax + dx * t, ay + dy * t, radius, radius, color, rim);
}

function sky(x, y, look) {
  const wave = Math.sin(x * 5 + Math.sin(y * 9 + x * 3) * 1.6) * .5 + Math.sin(y * 17 - x * 8) * .25;
  const t = clamp(y / .68 + wave * .13);
  let out = t < .5 ? mix(look.sky[0], look.sky[1], t * 2) : mix(look.sky[1], look.sky[2], t * 2 - 1);
  out = dim(out, .75 + wave * .35);
  // An oversized planet with a ring, because there is always one.
  const planet = ball(x, y, 1.62, .23, .17, .17, look.sky[2], look.glow);
  const ringX = x - 1.62, ringY = y - .23 + ringX * .25;
  const ring = Math.abs(Math.hypot(ringX / .28, ringY / .055) - 1);
  if (planet) out = planet;
  if (ring < .13 && (ringY > 0 || !planet)) out = mix(look.glow, WHITE, .5);
  return add(out, look.glow, falloff(Math.hypot(x - .62, y - .4), .42) * .65);
}

function floor(x, y, look) {
  const depth = (y - .68) / .32;
  const ripple = Math.sin(depth * 34 + Math.sin(x * 14) * 1.5) * .5 + .5;
  return add(mix(look.sky[2], look.sky[0], clamp(depth * 1.3)), look.glow, ripple * falloff(x - .62, .5) * .55);
}

function castle(x, y, look) {
  let out = null;
  const towers = [[1.12, .5, .075], [1.7, .47, .075], [1.27, .4, .08], [1.55, .38, .08], [1.41, .27, .095]];
  for (const [cx, top, half] of towers) {
    const nx = (x - cx) / half;
    if (Math.abs(nx) < 1 && y > top && y < .86) {
      const battlement = y < top + .035 && Math.floor((nx + 1) * 2.5) % 2;
      if (!battlement) {
        out = dim(look.castle, .3 + clamp(1 - Math.abs(nx + .35)) * 1.05);
        out = add(out, look.glow, clamp(nx) ** 3 * .8);
        if (Math.hypot(nx * half, y - top - .11) < .021) out = mix(look.glow, WHITE, .6);
      }
    }
    // Melting cone roofs.
    const roof = (y - top + .17) / .17;
    if (roof > 0 && roof < 1 && Math.abs(nx) < roof * 1.15) {
      out = add(dim(look.sky[2], .55 + clamp(-nx + .4) * .6), WHITE, falloff(nx + roof * .5, .16) * .7);
    }
  }
  return out;
}

function banner(x, y, look) {
  const left = 1.0, right = 1.84, top = .625 + Math.sin(x * 9) * .012, height = .17;
  if (x < left || x > right || y < top || y > top + height) return null;
  const border = Math.min(x - left, right - x, y - top, top + height - y);
  if (border < .014) return look.glow;
  const columns = look.text.length * 6 - 1;
  const column = Math.floor((x - left - .05) / (right - left - .1) * columns);
  const row = Math.floor((y - top - .032) / (height - .064) * 7);
  const inText = column >= 0 && column < columns && row >= 0 && row < 7 && column % 6 < 5;
  if (inText && GLYPHS[look.text[Math.floor(column / 6)]][row][column % 6] === '1') return WHITE;
  return [26, 4, 48];
}

function robot(x, y, look) {
  const chrome = [186, 200, 236], rim = look.glow;
  let out = null;
  const put = part => { if (part) out = part; };
  put(tube(x, y, .8, .8, .98, .5, .04, chrome, rim));
  put(tube(x, y, .42, .8, .26, .94, .045, chrome, rim));
  put(ball(x, y, .61, .95, .25, .25, chrome, rim));
  put(ball(x, y, .61, .86, .055, .055, look.glow, WHITE));
  // The hand. Nobody counted.
  for (let i = 0; i < look.fingers; i++) {
    const angle = -Math.PI / 2 + (i / (look.fingers - 1) - .5) * 2.7;
    put(tube(x, y, .98, .45, .98 + Math.cos(angle) * .125, .45 + Math.sin(angle) * .15, .017, chrome, rim));
  }
  put(ball(x, y, .98, .46, .058, .06, chrome, rim));
  put(tube(x, y, .61, .2, .61, .09, .012, chrome, rim));
  put(ball(x, y, .61, .08, .03, .03, look.sky[2], WHITE));
  put(ball(x, y, .33, .42, .05, .08, look.castle, rim));
  put(ball(x, y, .89, .42, .05, .08, look.castle, rim));
  put(ball(x, y, .61, .42, .29, .25, chrome, rim));
  const visor = ball(x, y, .61, .44, .23, .165, [30, 16, 62], look.castle);
  if (visor) {
    out = visor;
    for (const eye of [.51, .71]) {
      const d = Math.hypot(x - eye, y - .42);
      out = add(out, look.glow, falloff(d, .075) * 1.2);
      if (d < .042) out = mix(WHITE, look.glow, clamp(d / .042) ** 2);
    }
    const smile = Math.abs(Math.hypot(x - .61, y - .47) - .062);
    if (smile < .009 && y > .49) out = mix(look.glow, WHITE, .4);
  }
  return out;
}

function sparkles(x, y, color) {
  for (const [cx, cy, reach] of [[.13, .16, .1], [1.2, .1, .08], [.17, .62, .06], [1.82, .56, .07], [.42, .25, .07], [1.04, .92, .06]]) {
    const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
    const star = Math.max(falloff(dx, reach) * falloff(dy, .007), falloff(dy, reach) * falloff(dx, .007));
    color = add(color, WHITE, star + falloff(Math.hypot(dx, dy), reach * .25) * .7);
  }
  return color;
}

// Far too much contrast and saturation.
function overcook(color) {
  const grey = (color[0] + color[1] + color[2]) / 3;
  return color.map(v => clamp(((grey + (v - grey) * 1.3) / 255 - .5) * 1.18 + .5) * 255);
}

function frame(x, y) {
  const edge = Math.min(x, y, SLOP_RATIO - x, 1 - y);
  if (edge > .035) return null;
  return mix([150, 84, 14], [255, 226, 120], clamp(Math.sin(edge / .035 * Math.PI) * .8 + (x + y < 1.4 ? .2 : 0)));
}

// Returns width * height RGB values.
export function paintSlop(width, height, version = 0) {
  const look = LOOKS[version % LOOKS.length];
  const pixels = new Uint8ClampedArray(width * height * 3);
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const x = (column + .5) / width * SLOP_RATIO, y = (row + .5) / height;
    const color = frame(x, y) ?? banner(x, y, look) ?? overcook(sparkles(x, y,
      robot(x, y, look) ?? castle(x, y, look) ?? (y < .68 ? sky(x, y, look) : floor(x, y, look))));
    pixels.set(color, (row * width + column) * 3);
  }
  return pixels;
}
