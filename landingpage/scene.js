// The beach: sand that falls, piles up and breaks off a picture. sand.html explains the idea.
// The picture stands at the back. Loose sand and the beach itself live on a grid in front of it.

const EMPTY = 0, SAND = 1, SLOP = 2, WALL = 3;
const BEACH = [239, 215, 166];
const FRAME = [['#7d4f12', 3], ['#f6d777', 2], ['#a8741f', 1]]; // color, outer edge in units of 3 pixels
const PICTURES = ['slop-kitten.webp', 'slop-puppy.webp', 'slop-tiger.webp'];
const MAX_FLYING = 40000;

const canvas = document.getElementById('scene');
const repair = document.getElementById('repair');
const hint = document.getElementById('hint');
const g = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const random = Math.random;
const spread = amount => (random() - .5) * amount;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

let current = Math.floor(random() * PICTURES.length); // a different start on each visit
let photo = new Image(), nextPhoto = null, waiting = false;
let ready = false;               // the picture has loaded, or failed to

let W, H, size, gravity;         // grid size in cells, cell size in pixels, cells per step²
let width, height, ratio;        // canvas size in CSS pixels, device pixel ratio
let front, color, grip;          // per cell in front: kind, RGB, how well a grain holds on a slope
let top;                         // per column: the highest grain
let walls, wallTop, shake;
let buffer, bufferCtx, image;    // one pixel per cell, scaled up when painted
let slop = null, oldSlop = null; // the picture, and the one it replaces
let growRow = -1;                // while regenerating: the next row to restore
let slabs = [], rim = [], shots = [], dust = [], risers = [];
let puff;                        // a soft dot, used for dust
let needsSupport = false, running = false, slice = 0;

// Flying grains, stored in flat arrays because there can be thousands.
const fly = {
  count: 0,
  x: new Float32Array(MAX_FLYING), y: new Float32Array(MAX_FLYING),
  vx: new Float32Array(MAX_FLYING), vy: new Float32Array(MAX_FLYING),
  rgb: new Uint8ClampedArray(MAX_FLYING * 3), kind: new Uint8Array(MAX_FLYING),
};

const groundAt = x => Math.round(H * .83 + Math.sin(x / W * 7) * H * .018);

function newCanvas(w, h) {
  const element = document.createElement('canvas');
  element.width = w;
  element.height = h;
  return element;
}

// ---------- Setting up ----------

function build() {
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  size = width > 1800 ? 3 : 2;
  gravity = .44 / size;
  W = Math.ceil(width / size);
  H = Math.ceil(height / size);
  front = new Uint8Array(W * H);
  color = new Uint8ClampedArray(W * H * 3);
  grip = Uint8Array.from({ length: W * H }, () => random() * 256);
  top = new Int16Array(W);
  const edge = Math.round(W * .055);
  walls = [edge, W - edge];
  wallTop = Math.round(H * .12);
  shake = [0, 0];
  for (let y = 0; y < H; y++) layBeachRow(y);

  buffer = newCanvas(W, H);
  bufferCtx = buffer.getContext('2d');
  image = bufferCtx.createImageData(W, H);
  puff = newCanvas(64, 64);
  const soft = puff.getContext('2d'), fade = soft.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgba(236, 214, 172, .5)');
  fade.addColorStop(1, 'rgba(236, 214, 172, 0)');
  soft.fillStyle = fade;
  soft.fillRect(0, 0, 64, 64);

  slop = framePicture();
  slop?.intact.fill(1);
  oldSlop = null;
  growRow = -1;
  slabs = []; rim = []; shots = []; dust = []; risers = [];
  fly.count = 0;
  repair.hidden = !waiting;
  draw();
}

// One untouched row: beach below the ground line, and the walls.
function layBeachRow(y) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x, isWall = y >= wallTop && walls.some(wall => Math.abs(x - wall) < 2);
    if (y >= groundAt(x)) {
      const light = random() * 22 - 11, keep = front[i] === SAND || front[i] === WALL;
      for (let c = 0; c < 3 && !keep; c++) color[i * 3 + c] = BEACH[c] + light;
      front[i] = isWall ? WALL : SAND;
    } else if (isWall) {
      front[i] = WALL;
    } else if (front[i] === SAND) {
      front[i] = EMPTY; // thrown up from the beach
    }
  }
}

// Frames the photo at full resolution, and shrinks a copy to one pixel per grain.
function framePicture() {
  if (!photo.naturalWidth) return null;
  const proportion = photo.naturalWidth / photo.naturalHeight;
  const ceiling = Math.round(H * .17), floor = Math.round(H * .86);
  const h = Math.min(floor - ceiling, Math.floor((walls[1] - walls[0] - 24 / size) / proportion));
  const w = Math.round(h * proportion);

  const sharp = newCanvas(Math.round(w * size * ratio), Math.round(h * size * ratio));
  const ctx = sharp.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, 0, 0, sharp.width, sharp.height);
  for (const [gold, edge] of FRAME) {
    ctx.strokeStyle = gold;
    ctx.lineWidth = edge * 3 * ratio * 2;
    ctx.strokeRect(0, 0, sharp.width, sharp.height);
  }

  const small = newCanvas(w, h).getContext('2d');
  small.imageSmoothingQuality = 'high';
  small.drawImage(sharp, 0, 0, w, h);
  const mask = newCanvas(w, h);
  return {
    left: Math.round((W - w) / 2), top: floor - h, w, h, sharp, mask,
    intact: new Uint8Array(w * h),
    pixels: small.getImageData(0, 0, w, h).data,
    maskImage: mask.getContext('2d').createImageData(w, h),
    layer: newCanvas(sharp.width, sharp.height),
    edge: newCanvas(sharp.width, sharp.height),
  };
}

// ---------- Breaking things ----------

function launchGrain(x, y, vx, vy, source, from, kind) {
  if (fly.count >= MAX_FLYING) return;
  const n = fly.count++;
  fly.x[n] = x;
  fly.y[n] = y;
  fly.vx[n] = vx;
  fly.vy[n] = vy;
  fly.kind[n] = kind;
  for (let c = 0; c < 3; c++) fly.rgb[n * 3 + c] = source[from + c];
}

function damaged() {
  hideHint();
  repair.hidden = false;
  fetchNext();
}

// Loosens one grain of the picture, given in picture coordinates.
function release(px, py, vx, vy) {
  const i = py * slop.w + px;
  if (!slop.intact[i]) return;
  slop.intact[i] = 0;
  launchGrain(px + slop.left, py + slop.top, vx, vy, slop.pixels, i * 4, SLOP);
}

// A wobbly circle, so that nothing breaks along a perfect curve.
function raggedRadius(radius) {
  const a = random() * 6, b = random() * 6, c = random() * 6;
  return angle => radius * (.86 + .13 * Math.sin(angle * 3 + a) + .09 * Math.sin(angle * 5 + b) + .06 * Math.sin(angle * 11 + c));
}

// Blasts a hole into the picture. Grains fly off along the push and away from the center.
function crater(cx, cy, radius, pushX, pushY, power) {
  if (!slop) return;
  const reach = raggedRadius(radius), px = cx - slop.left, py = cy - slop.top, far = Math.ceil(radius * 1.2) + 2;
  let hit = false;
  for (let y = Math.max(0, py - far); y <= Math.min(slop.h - 1, py + far); y++) {
    for (let x = Math.max(0, px - far); x <= Math.min(slop.w - 1, px + far); x++) {
      if (!slop.intact[y * slop.w + x]) continue;
      const dx = x - px, dy = y - py, distance = Math.hypot(dx, dy), edge = reach(Math.atan2(dy, dx));
      if (distance < edge) {
        const blast = power * (1.1 - distance / radius) * random() / (distance + 1);
        release(x, y, pushX * (.3 + random()) + dx * blast + spread(.2), pushY * (.3 + random()) + dy * blast + spread(.4));
        hit = true;
      } else if (distance < edge + 1.6) {
        rim.push({ x, y, energy: 1 + random() * 6, age: 0 });
      }
    }
  }
  if (!hit) return;
  needsSupport = true;
  damaged();
}

// Cracks a few pieces out of the picture around a hole. They hang on for a moment, then fall.
function breakOff(cx, cy, inner, outer) {
  if (!slop) return;
  const px = cx - slop.left, py = cy - slop.top, pieces = 5 + Math.floor(random() * 3), turn = random() * 6;
  const reach = raggedRadius(outer), wobble = random() * 6, found = Array.from({ length: pieces }, () => []);
  const drops = found.map(() => random() < .55);
  for (let y = Math.max(0, py - outer); y <= Math.min(slop.h - 1, py + outer); y++) {
    for (let x = Math.max(0, px - outer); x <= Math.min(slop.w - 1, px + outer); x++) {
      const i = y * slop.w + x, distance = Math.hypot(x - px, y - py);
      const angle = Math.atan2(y - py, x - px);
      if (!slop.intact[i] || distance < inner * .6 || distance > reach(angle)) continue;
      const bent = angle + turn + Math.sin(distance * .35 + wobble) * .13 + Math.PI * 4;
      const piece = Math.floor(bent / (Math.PI * 2) * pieces) % pieces;
      if (drops[piece]) found[piece].push(i);
    }
  }
  for (const cells of found) makeSlab(cells, 2 + random() * 22);
  needsSupport = true;
}

// Takes cells out of the picture and turns them into one falling piece.
function makeSlab(cells, delay = 0) {
  if (cells.length < 40) {
    for (const i of cells) release(i % slop.w, Math.floor(i / slop.w), spread(.15), random() * .5);
    return;
  }
  let x0 = slop.w, y0 = slop.h, x1 = 0, y1 = 0, sumX = 0, sumY = 0;
  for (const i of cells) {
    const x = i % slop.w, y = Math.floor(i / slop.w);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    sumX += x; sumY += y;
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, cx = sumX / cells.length, cy = sumY / cells.length;
  const maskImage = bufferCtx.createImageData(w, h);
  for (const i of cells) {
    slop.intact[i] = 0;
    maskImage.data[((Math.floor(i / slop.w) - y0) * w + i % slop.w - x0) * 4 + 3] = 255;
  }
  const mask = newCanvas(w, h), scale = size * ratio;
  mask.getContext('2d').putImageData(maskImage, 0, 0);
  const cut = (paint) => {
    const piece = newCanvas(w * scale, h * scale), ctx = piece.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mask, 0, 0, piece.width, piece.height);
    ctx.globalCompositeOperation = 'source-in';
    paint(ctx, piece);
    return piece;
  };
  slabs.push({
    cells: cells.map(i => [i % slop.w - cx, Math.floor(i / slop.w) - cy, i]),
    pixels: slop.pixels, w, h, offsetX: x0 - cx, offsetY: y0 - cy,
    face: cut(ctx => ctx.drawImage(slop.sharp, -x0 * scale, -y0 * scale)),
    side: cut((ctx, piece) => { ctx.fillStyle = '#6e4a22'; ctx.fillRect(0, 0, piece.width, piece.height); }),
    x: cx + slop.left, y: cy + slop.top, vx: spread(.12), vy: 0, angle: 0, spin: spread(.03) * Math.min(1, 500 / cells.length), delay,
  });
  for (const i of cells) {
    const x = i % slop.w, y = Math.floor(i / slop.w);
    if (y > 0 && slop.intact[i - slop.w] && random() < .5) rim.push({ x, y: y - 1, energy: 2 + random() * 8, age: 0 });
  }
  damaged();
}

// The edges of a hole keep trickling for a while, faster where nothing holds them from below.
function crumble() {
  const next = [];
  const { w, h, intact } = slop ?? {};
  for (const grain of rim) {
    const { x, y, energy } = grain, i = y * w + x;
    if (!intact[i] || grain.age++ > 60) continue;
    const hanging = y < h - 1 && !intact[i + w];
    const exposed = hanging || (x > 0 && !intact[i - 1]) || (x < w - 1 && !intact[i + 1]);
    if (!exposed) continue;
    if (random() > (hanging ? .2 : .04)) { next.push(grain); continue; }
    release(x, y, spread(.06), 0);
    for (const [nx, ny] of [[x, y - 1], [x - 1, y], [x + 1, y]]) {
      if (energy > 1 && nx >= 0 && nx < w && ny >= 0) next.push({ x: nx, y: ny, energy: energy - .6 - random(), age: 0 });
    }
    needsSupport = true;
  }
  rim = next;
}

// Whatever is no longer connected to the foot of the picture falls as one piece.
function dropUnsupported() {
  const { w, h, intact } = slop, seen = new Uint8Array(w * h);
  const collect = starts => {
    const found = [];
    const visit = i => { if (intact[i] && !seen[i]) { seen[i] = 1; found.push(i); } };
    starts.forEach(visit);
    for (let n = 0; n < found.length; n++) {
      const i = found[n], x = i % w;
      if (i >= w) visit(i - w);
      if (i < w * (h - 1)) visit(i + w);
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
    }
    return found;
  };
  collect(Array.from({ length: w }, (_, x) => w * (h - 1) + x));
  for (let i = 0; i < intact.length; i++) if (intact[i] && !seen[i]) makeSlab(collect([i]));
}

// Throws up sand that lies in front: the beach, or what has already fallen.
function splash(cx, cy, radius, pushX, pushY, share = 1) {
  const reach = raggedRadius(radius), far = Math.ceil(radius * 1.2);
  let hit = false;
  for (let y = Math.max(0, cy - far); y <= Math.min(H - 3, cy + far); y++) {
    for (let x = Math.max(0, cx - far); x <= Math.min(W - 1, cx + far); x++) {
      const i = y * W + x;
      if ((front[i] !== SAND && front[i] !== SLOP) || random() > share) continue;
      if (Math.hypot(x - cx, y - cy) > reach(Math.atan2(y - cy, x - cx))) continue;
      launchGrain(x, y, pushX * (.3 + random()) + spread(1.4), pushY * (.3 + random()) - random() * 1.2, color, i * 3, front[i]);
      front[i] = EMPTY;
      hit = true;
    }
  }
  if (hit) damaged();
}

function addDust(x, y, radius, strength = 1) {
  if (dust.length < 60) dust.push({ x, y, radius, vx: spread(.5), vy: -.12 - random() * .15, life: strength });
}

// ---------- Moving things ----------

// Loose sand slides off slopes that are too steep. Weaker grips give gentler heaps, up to about 40 degrees.
function settle() {
  let moved = false;
  const move = (i, to) => {
    front[to] = front[i];
    front[i] = EMPTY;
    color.copyWithin(to * 3, i * 3, i * 3 + 3);
    moved = true;
  };
  for (let y = H - 2; y >= 0; y--) {
    const fromLeft = random() < .5;
    for (let k = 0; k < W; k++) {
      const x = fromLeft ? k : W - 1 - k, i = y * W + x, kind = front[i];
      if (kind !== SAND && kind !== SLOP) continue;
      const below = i + W;
      if (front[below] === EMPTY) {
        if (y < H - 2 && front[below + W] === EMPTY) {
          launchGrain(x, y, 0, .8, color, i * 3, kind);
          front[i] = EMPTY;
          moved = true;
        } else {
          move(i, below);
        }
        continue;
      }
      const first = random() < .5 ? 1 : -1;
      for (const side of [first, -first]) {
        if (x + side < 0 || x + side >= W || front[i + side] !== EMPTY) continue;
        if (front[below + side] === EMPTY) { move(i, below + side); break; }
        // On gentler slopes some grains hold on.
        if (grip[i] > 150 || x + side * 2 < 0 || x + side * 2 >= W) continue;
        if (front[i + side * 2] === EMPTY && front[below + side * 2] === EMPTY) { move(i, below + side * 2); break; }
      }
    }
  }
  return moved;
}

function moveGrains() {
  const { x, y, vx, vy, rgb, kind } = fly;
  for (let n = 0; n < fly.count; n++) {
    vy[n] = Math.min(vy[n] + gravity, 26 / size);
    vx[n] *= .992;
    // Nothing crosses a wall, not even over the top.
    if (walls.some(wall => (x[n] < wall) !== (x[n] + vx[n] < wall))) vx[n] *= -.4;
    const steps = Math.ceil(Math.max(Math.abs(vx[n]), Math.abs(vy[n]), 1));
    let gone = false;
    for (let k = 0; k < steps && !gone; k++) {
      const nx = x[n] + vx[n] / steps, ny = y[n] + vy[n] / steps;
      const cx = Math.round(nx), cy = Math.round(ny);
      if (cx < 0 || cx >= W) { gone = true; break; }
      if (cy < 0 || (cy < H && front[cy * W + cx] === EMPTY)) { x[n] = nx; y[n] = ny; continue; }
      const speed = Math.hypot(vx[n], vy[n]);
      if (speed > 2.5 && random() < .2) {
        // Bounce, and sometimes kick up a grain that was already lying there.
        if (cy < H - 2 && random() < .25 && (front[cy * W + cx] === SAND || front[cy * W + cx] === SLOP)) {
          const hit = cy * W + cx, hitKind = front[hit];
          front[hit] = EMPTY;
          launchGrain(cx, cy - 1, spread(speed * .12), -speed * .22 * random(), color, hit * 3, hitKind);
        }
        vx[n] = vx[n] * .4 + spread(speed * .12);
        vy[n] *= -.12 - random() * .16;
      } else {
        land(n);
        gone = true;
      }
      break;
    }
    if (!gone) continue;
    const last = --fly.count;
    x[n] = x[last]; y[n] = y[last]; vx[n] = vx[last]; vy[n] = vy[last]; kind[n] = kind[last];
    rgb.copyWithin(n * 3, last * 3, last * 3 + 3);
    n--;
  }
}

function land(n) {
  // Heaps also spread toward the viewer, so only part of the picture's sand is visible in them.
  if (fly.kind[n] === SLOP && random() < .6) return;
  const x = clamp(Math.round(fly.x[n]), 0, W - 1);
  let y = clamp(Math.round(fly.y[n]), 0, H - 1);
  while (y > 0 && front[y * W + x] !== EMPTY) y--;
  const i = y * W + x;
  if (front[i] !== EMPTY) return;
  front[i] = fly.kind[n];
  for (let c = 0; c < 3; c++) color[i * 3 + c] = fly.rgb[n * 3 + c];
}

function moveSlabs() {
  const falling = [];
  for (const slab of slabs) {
    if (slab.delay > 0) {
      // Still hanging on: slips a little first.
      slab.delay--;
      slab.y += .03;
      slab.angle += slab.spin * .06;
      falling.push(slab);
      continue;
    }
    slab.vy = Math.min(slab.vy + gravity, 22 / size);
    slab.x += slab.vx;
    slab.y += slab.vy;
    slab.angle += slab.spin;
    if (!grind(slab)) falling.push(slab);
  }
  slabs = falling;
}

// Wears a falling piece away where it touches the sand. Its grains stay where they land.
// Returns true once nothing is left of it.
function grind(slab) {
  const cos = Math.cos(slab.angle), sin = Math.sin(slab.angle), scale = size * ratio;
  const before = slab.cells.length, speed = slab.vy, faces = [slab.face, slab.side].map(piece => piece.getContext('2d'));
  const between = x => clamp(x, walls[0] + 2, walls[1] - 2);
  const loosen = (x, y, i, vy) => launchGrain(between(x), y, spread(.24), vy, slab.pixels, i * 4, SLOP);
  slab.cells = slab.cells.filter(([dx, dy, i]) => {
    const x = between(slab.x + dx * cos - dy * sin), y = slab.y + dx * sin + dy * cos;
    const cx = Math.round(x), cy = Math.round(y);
    if (cy < 0 || (cy < H && front[cy * W + cx] === EMPTY)) return true;
    let free = Math.min(cy, H - 1);
    while (free > 0 && front[free * W + cx] !== EMPTY) free--;
    loosen(x, free, i, -random() * random() * speed * .3);
    for (const ctx of faces) ctx.clearRect((dx - slab.offsetX) * scale, (dy - slab.offsetY) * scale, scale, scale);
    return false;
  });
  const lost = before - slab.cells.length;
  if (!lost) return false;
  if (!slab.landed) {
    slab.landed = true;
    slab.size = before;
    for (let k = 0; k < 3; k++) addDust(slab.x + spread(slab.w), slab.y + slab.h / 2, clamp(slab.w * .3, 8, 60 / size));
  }
  slab.vy = Math.max(slab.vy * .9, 1.6 / size);
  slab.vx *= .8;
  slab.spin *= .8;
  if (slab.cells.length > slab.size * .12) return false;
  for (const [dx, dy, i] of slab.cells) loosen(slab.x + dx * cos - dy * sin, slab.y + dx * sin + dy * cos, i, slab.vy);
  return true;
}

function moveShots() {
  for (const shot of shots) {
    shot.x += shot.vx;
    shot.y += shot.vy;
    shot.vy += shot.gravity;
    shot.angle += shot.spin;
    const arrived = shot.vx > 0 ? shot.x >= shot.stop : shot.x <= shot.stop;
    if (shot.blocked || !arrived) continue;
    shot.blocked = true;
    shot.x = shot.stop;
    shot.vx *= -.45;
    shot.vy = -1.5 / size;
    shot.gravity = .27 / size;
    hitWall(shot.wall);
  }
  shots = shots.filter(shot => {
    const x = Math.round(clamp(shot.x, 0, W - 1));
    if (shot.y < groundAt(x)) return true;
    splash(x, groundAt(x), 12 / size, 0, -3 / size, .6);
    addDust(x, groundAt(x), 30 / size);
    return false;
  });
}

// The wall holds, but the shock cracks the nearest half of the picture.
function hitWall(wall) {
  shake[wall] = 1;
  splash(walls[wall] + (wall ? -7 : 7), groundAt(walls[wall]), 14 / size, wall ? -1.2 : 1.2, -3.2 / size, .5);
  if (!slop) return;
  const half = [];
  for (let i = 0; i < slop.intact.length; i++) {
    const x = i % slop.w;
    if (slop.intact[i] && i < slop.w * slop.h * .85 && (x > slop.w / 2) === (wall === 1)) half.push(i);
  }
  if (!half.length) return;
  const i = half[Math.floor(random() * half.length)];
  const x = i % slop.w + slop.left, y = Math.floor(i / slop.w) + slop.top, radius = slop.h * (.06 + random() * .03);
  crater(x, y, radius, wall ? -.5 : .5, -.7, 1.6);
  breakOff(x, y, radius, Math.round(radius * (2.3 + random() * .7)));
  for (let k = 0; k < 3; k++) addDust(x + spread(radius), y + spread(radius), radius * 1.6, .8);
  // A second, smaller hit from the same shock.
  const j = half[Math.floor(random() * half.length)];
  crater(j % slop.w + slop.left, Math.floor(j / slop.w) + slop.top, radius * .6, wall ? -.4 : .4, -.5, 1.2);
}

// Builds the next picture from the bottom, out of sand that streams up from the beach.
function grow() {
  const rows = Math.max(1, Math.round(H / 95));
  for (let k = 0; k < rows && growRow >= 0; k++, growRow--) {
    layBeachRow(growRow);
    const py = slop ? growRow - slop.top : -1;
    if (slop && py >= 0 && py < slop.h) {
      slop.intact.fill(1, py * slop.w, (py + 1) * slop.w);
      if (py > 0 && !reducedMotion) for (let n = 0; n < slop.w / 14; n++) {
        const px = Math.floor(random() * slop.w), x = px + slop.left;
        const goal = Math.max(0, py - 24 - Math.floor(random() * 10));
        risers.push({ x: x + spread(60), y: groundAt(x), toX: x, toY: goal + slop.top, t: 0, from: (goal * slop.w + px) * 4, pixels: slop.pixels });
      }
    }
  }
  // Meanwhile the old heaps sink into the beach.
  for (let i = 0; i < front.length; i++) {
    if (front[i] === SLOP && (growRow < 0 || random() < .06)) front[i] = EMPTY;
  }
  if (growRow >= 0) return;
  // Tidy up what moved while the picture was growing.
  for (let y = 0; y < H; y++) layBeachRow(y);
  fly.count = 0;
  oldSlop = null;
  needsSupport = true; // someone may have cut through the foot meanwhile
  if (!slop || slop.intact.every(Boolean)) repair.hidden = !waiting;
}

function moveRisers() {
  risers = risers.filter(riser => (riser.t += .045) < 1);
}

// Advances the beach by one step and says whether anything is still moving.
function tick() {
  let busy = growRow >= 0;
  if (growRow >= 0) grow();
  moveShots();
  moveSlabs();
  if (slop && rim.length) crumble();
  if (slop && needsSupport) { dropUnsupported(); needsSupport = false; }
  moveGrains();
  moveRisers();
  for (let k = 0; k < 2; k++) busy = settle() || busy;
  for (const cloud of dust) {
    cloud.x += cloud.vx;
    cloud.y += cloud.vy;
    cloud.radius += .35;
    cloud.life -= .018;
  }
  dust = dust.filter(cloud => cloud.life > 0);
  shake = shake.map(v => v < .03 ? 0 : v * .86);
  return busy || fly.count + slabs.length + rim.length + shots.length + dust.length + risers.length > 0 || shake.some(Boolean);
}

function wake() {
  if (reducedMotion) {
    // Show the hole at once, work out the rest in small slices, then show the result.
    draw();
    if (slice) return;
    const work = () => {
      for (let n = 0; n < 12; n++) if (!tick()) { slice = 0; draw(); return; }
      slice = setTimeout(work);
    };
    slice = setTimeout(work);
    return;
  }
  if (running) return;
  running = true;
  let last = performance.now(), due = 1;
  const frame = now => {
    // Always 60 steps per second, whatever the refresh rate of the screen.
    due = Math.min(due + Math.max(0, now - last) * .06, 3);
    last = now;
    for (; due >= 1 && running; due--) running = tick();
    draw();
    if (running) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---------- Painting ----------

function draw() {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawSky();
  drawWalls();
  if (oldSlop) drawPicture(oldSlop, 0, growRow - slop.top + 1);
  if (slop) drawPicture(slop, 0, slop.h);
  if (!reducedMotion) slabs.forEach(drawSlab);
  drawSand();
  if (reducedMotion) return;
  for (const cloud of dust) {
    g.globalAlpha = clamp(cloud.life, 0, 1);
    g.drawImage(puff, (cloud.x - cloud.radius) * size, (cloud.y - cloud.radius) * size, cloud.radius * 2 * size, cloud.radius * 2 * size);
  }
  g.globalAlpha = 1;
  shots.forEach(drawShot);
}

function drawSky() {
  const horizon = height * .52, sunX = width * .76;
  let fill = g.createLinearGradient(0, 0, 0, horizon);
  fill.addColorStop(0, '#cfe6df');
  fill.addColorStop(1, '#f7ecd0');
  g.fillStyle = fill;
  g.fillRect(0, 0, width, horizon);
  g.fillStyle = '#f3bd57';
  g.beginPath();
  g.arc(sunX, horizon - height * .1, height * .2, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#8fbdb5';
  g.beginPath();
  g.moveTo(0, horizon);
  g.quadraticCurveTo(width * .12, horizon - height * .16, width * .33, horizon);
  g.fill();
  fill = g.createLinearGradient(0, horizon, 0, height * .85);
  fill.addColorStop(0, '#3f8f90');
  fill.addColorStop(1, '#8cc8bb');
  g.fillStyle = fill;
  g.fillRect(0, horizon, width, height - horizon);
  g.fillStyle = '#f6dfa3aa';
  for (let i = 0; i < 7; i++) {
    const half = width * (.11 - i * .011);
    g.fillRect(sunX - half + (i % 2 ? 12 : -8), horizon + 6 + i * height * .034, half * 2, 3);
  }
  // Wet sand, visible where someone digs deep.
  g.fillStyle = '#c9a368';
  g.beginPath();
  g.moveTo(0, height);
  for (let x = 0; x <= W; x += 4) g.lineTo(x * size, (groundAt(x) + 2) * size);
  g.lineTo(width, height);
  g.fill();
}

function drawWalls() {
  walls.forEach((wall, i) => {
    const thick = 15, top = wallTop * size, bottom = groundAt(wall) * size + 8;
    const left = wall * size - thick / 2 + Math.sin(shake[i] * 22) * shake[i] * 7;
    g.fillStyle = '#8d7a63';
    g.fillRect(left, top, thick, bottom - top);
    g.fillStyle = '#c4b195';
    g.fillRect(left, top, thick * .55, bottom - top);
    g.fillStyle = '#6b5a47';
    for (let y = top + height * .1; y < bottom - 10; y += height * .16) g.fillRect(left, y, thick, 2);
    g.fillStyle = '#e98069';
    g.fillRect(left - 3, top - 7, thick + 6, 9);
  });
}

// The sharp picture, cut out where its grains are still in place, with a dark edge for thickness.
function drawPicture({ left, top: pictureTop, w, sharp, mask, maskImage, layer, edge, intact }, fromRow, toRow) {
  for (let i = 0; i < intact.length; i++) {
    const row = Math.floor(i / w);
    maskImage.data[i * 4 + 3] = intact[i] && row >= fromRow && row < toRow ? 255 : 0;
  }
  mask.getContext('2d').putImageData(maskImage, 0, 0);
  const cut = (target, paint) => {
    const ctx = target.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(mask, 0, 0, target.width, target.height);
    ctx.globalCompositeOperation = 'source-in';
    paint(ctx);
    return target;
  };
  const place = [left * size, pictureTop * size, layer.width / ratio, layer.height / ratio];
  const [x, y, ...area] = place;
  g.drawImage(cut(edge, ctx => { ctx.fillStyle = '#6e4a22'; ctx.fillRect(0, 0, edge.width, edge.height); }), x + 3, y + 3, ...area);
  g.drawImage(cut(layer, ctx => ctx.drawImage(sharp, 0, 0)), x, y, ...area);
}

function drawSlab(slab) {
  g.save();
  g.translate(slab.x * size, slab.y * size);
  g.rotate(slab.angle);
  const place = [slab.offsetX * size, slab.offsetY * size, slab.w * size, slab.h * size];
  g.drawImage(slab.side, place[0] + 3, place[1] + 3, place[2], place[3]);
  g.drawImage(slab.face, ...place);
  g.restore();
}

function drawSand() {
  const { data } = image;
  data.fill(0);
  const paint = (x, y, source, from, light, alpha) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const o = (y * W + x) * 4;
    if (data[o + 3] > alpha) return;
    for (let c = 0; c < 3; c++) data[o + c] = source[from + c] + light;
    data[o + 3] = alpha;
  };
  for (let x = 0; x < W; x++) {
    let y = 0;
    while (y < H && (front[y * W + x] === EMPTY || (front[y * W + x] === WALL && y < groundAt(x)))) y++;
    top[x] = y;
  }
  for (let x = 0; x < W; x++) {
    // Light comes from the left: slopes facing it are bright, the others lie in shade.
    const slope = top[Math.max(0, x - 4)] - top[Math.min(W - 1, x + 4)];
    const facing = clamp(slope * 3.2, -26, 20);
    for (let y = top[x]; y < H; y++) {
      const i = y * W + x, depth = y - top[x];
      if (front[i] === EMPTY || (front[i] === WALL && y < groundAt(x))) continue;
      paint(x, y, color, i * 3, depth === 0 ? 16 + facing : facing * Math.max(0, 1 - depth / 26) - Math.min(depth * .5, 9), 255);
    }
  }
  for (let n = 0; n < fly.count && !reducedMotion; n++) {
    const x = Math.round(fly.x[n]), y = Math.round(fly.y[n]);
    // Fast grains leave a short streak.
    const streak = Math.min(4, Math.floor(Math.abs(fly.vy[n]) * .45));
    for (let k = 1; k <= streak; k++) paint(x, y - k * Math.sign(fly.vy[n]), fly.rgb, n * 3, 0, 150 - k * 30);
    paint(x, y, fly.rgb, n * 3, 8, 255);
  }
  for (const { x, y, toX, toY, t, from, pixels } of risers) {
    const ease = t * t * (3 - 2 * t), swirl = Math.sin(t * 9 + toX) * 6 * (1 - t);
    paint(Math.round(x + (toX - x) * ease + swirl), Math.round(y + (toY - y) * ease), pixels, from, 20, 255);
  }
  bufferCtx.putImageData(image, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(buffer, 0, 0, W * size, H * size);
  g.imageSmoothingEnabled = true;
}

const box = (color, ...rect) => { g.fillStyle = color; g.fillRect(...rect); };
const blob = (color, x, y, rx, ry = rx) => {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.fill();
};
const shapes = {
  crate() {
    box('#a9653f', -20, -20, 40, 40);
    box('#c98556', -20, -20, 40, 9);
    box('#c98556', -20, -6, 40, 10);
    box('#c98556', -20, 9, 40, 9);
    box('#7d4629', 12, -20, 8, 40);
  },
  bottle() {
    box('#4f9a8d', -22, -10, 32, 20);
    box('#4f9a8d', 10, -5, 13, 10);
    box('#a9653f', 23, -4, 6, 8);
    box('#f6f8f3', -15, -5, 20, 10);
    box('#a4d3c6', -22, -10, 32, 3);
  },
  coconut() {
    blob('#704528', 0, 0, 17);
    blob('#96633c', -4, -5, 10);
    box('#3c2415', -7, -7, 4, 4);
    box('#3c2415', 1, -8, 4, 4);
    box('#3c2415', -3, -1, 4, 4);
  },
  gull() {
    blob('#f6f8f3', 0, 0, 22, 8);
    blob('#f6f8f3', 19, -6, 7);
    g.fillStyle = '#8fa6a5';
    g.beginPath();
    g.moveTo(-10, -2);
    g.quadraticCurveTo(-14, -30, -32, -32);
    g.quadraticCurveTo(-4, -34, 9, -3);
    g.fill();
    box('#e98069', 25, -6, 9, 4);
    box('#143238', 20, -9, 3, 3);
  },
};

function drawShot(shot) {
  const scale = width < 700 ? .65 : 1;
  g.save();
  g.translate(shot.x * size, shot.y * size);
  g.rotate(shot.angle);
  g.scale(scale, scale);
  shapes[shot.shape]();
  g.restore();
}

// ---------- Visitors ----------

// A hand shows how to smash the picture, once it is loaded and really in view.
let hintTimer = 0;
const inView = new IntersectionObserver(([entry]) => {
  clearTimeout(hintTimer);
  if (entry.isIntersecting) hintTimer = setTimeout(showHint, 900);
}, { threshold: .5 });

function showHint() {
  inView.disconnect();
  hint.hidden = false;
}

// Gone for good after the first hit, or once the animation is over.
function hideHint() {
  inView.disconnect();
  clearTimeout(hintTimer);
  hint.hidden = true;
}

hint.addEventListener('animationend', event => {
  if (event.target === hint) hideHint();
});

// wall: 0 left, 1 right. Shots from inside start in the middle, others beyond the edge.
export function launch(shape, wall, fromInside = false) {
  if (!ready) return;
  const outward = fromInside ? 1 : -1, side = wall ? 1 : -1;
  const stop = walls[wall] - outward * side * 18 / size;
  const x = fromInside ? W / 2 : wall ? W + 12 : -12;
  const frames = fromInside ? 45 : 26, vx = (stop - x) / frames;
  shots.push({
    shape, wall, x, y: H * .22, vx, vy: -1 / size, gravity: 2.1 / size / frames, stop,
    angle: 0, spin: shape === 'gull' ? 0 : .09 * Math.sign(vx), blocked: false,
  });
  wake();
}

// Loads the next picture once someone starts smashing the current one.
function fetchNext() {
  if (nextPhoto) return;
  nextPhoto = new Image();
  nextPhoto.src = PICTURES[(current + 1) % PICTURES.length];
}

// On a slow connection the button says that something is happening.
function setWaiting(value) {
  waiting = value;
  repair.disabled = value;
  repair.textContent = value ? 'Regenerating…' : 'Regenerate the slop';
}

// The next picture grows over the old one from the bottom.
function regenerate() {
  setWaiting(false);
  if (nextPhoto.naturalWidth) {
    photo = nextPhoto;
    current = (current + 1) % PICTURES.length;
  } // otherwise it failed to load, and the current one comes back
  nextPhoto = null;
  oldSlop = slop;
  slop = framePicture();
  repair.hidden = true;
  slabs = [];
  rim = [];
  fly.count = 0;
  growRow = H - 1;
  wake();
}

repair.addEventListener('click', () => {
  fetchNext();
  if (nextPhoto.complete) { regenerate(); return; }
  setWaiting(true);
  for (const type of ['load', 'error']) nextPhoto.addEventListener(type, regenerate);
});

let lastDig = null;
function dig(event) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((event.clientX - rect.left) / size), y = Math.floor((event.clientY - rect.top) / size);
  const [dx, dy] = lastDig ? [x - lastDig[0], y - lastDig[1]] : [0, 0];
  const pushX = clamp(dx * .08, -.7, .7), pushY = clamp(dy * .15, -1.5, 1.5) - .2, radius = (width < 700 ? 13 : 20) / size;
  crater(x, y, radius, pushX, pushY, .8);
  splash(x, y, radius * .8, pushX, pushY - .8);
  lastDig = [x, y];
  wake();
}

// A touch may turn out to be a scroll. It waits until the finger has clearly moved:
// sideways digs, anything else is left to the browser. A touch that stays put is a tap.
const TOUCH_SLOP = 8;
let gesture = null; // null, 'waiting' or 'digging'
let touchStart = null;
canvas.addEventListener('pointerdown', event => {
  if (!ready || !event.isPrimary || event.button !== 0) return;
  lastDig = null;
  touchStart = [event.clientX, event.clientY];
  gesture = event.pointerType === 'touch' ? 'waiting' : 'digging';
  canvas.setPointerCapture(event.pointerId);
  if (gesture === 'digging') dig(event);
});
canvas.addEventListener('pointermove', event => {
  if (!gesture || !event.isPrimary) return;
  if (gesture === 'waiting') {
    const dx = Math.abs(event.clientX - touchStart[0]), dy = Math.abs(event.clientY - touchStart[1]);
    if (Math.max(dx, dy) < TOUCH_SLOP) return;
    gesture = dx > dy ? 'digging' : null;
  }
  if (gesture) dig(event);
});
canvas.addEventListener('pointerup', event => {
  if (!event.isPrimary) return;
  if (gesture === 'waiting') dig(event);
  gesture = null;
});
canvas.addEventListener('pointercancel', event => {
  if (event.isPrimary) gesture = null;
});

build();
for (const type of ['load', 'error']) photo.addEventListener(type, () => { ready = true; build(); });
photo.addEventListener('load', () => inView.observe(canvas), { once: true });
photo.src = PICTURES[current];
addEventListener('resize', () => { if (canvas.clientWidth !== width) build(); });
