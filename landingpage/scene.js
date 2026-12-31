// The beach: sand that falls, piles up and breaks off a picture. sand.html explains the idea.
// The picture stands at the back. Loose sand and the beach itself live on a grid in front of it.

const EMPTY = 0, SAND = 1, SLOP = 2, WALL = 3;
const BEACH = [239, 215, 166];
const FRAME = [['#7d4f12', 3], ['#f6d777', 2], ['#a8741f', 1]]; // color, outer edge in units of 3 pixels
const PICTURES = ['slop-kitten', 'slop-puppy', 'slop-tiger'];
const MAX_FLYING = 40000;

const canvas = document.getElementById('scene');
const repair = document.getElementById('repair');
const hint = document.getElementById('hint');
const g = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const random = Math.random;
const spread = amount => (random() - .5) * amount;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
// The small files are 720 pixels wide. They are enough unless the picture is drawn clearly larger.
const pictureUrl = index => `${PICTURES[index]}${pictureSize(16 / 9).w * size * ratio <= 750 ? '-sm' : ''}.webp`;

let current = Math.floor(random() * PICTURES.length); // a different start on each visit
let photo = new Image(), nextPhoto = null, waiting = false;
let ready = false;               // the picture has loaded, or failed to
const early = new Set();         // attacks launched before that

let W, H, size, gravity;         // grid size in cells, cell size in pixels, cells per step²
let width, height, ratio;        // canvas size in CSS pixels, device pixel ratio
let front, color, grip;          // per cell in front: kind, RGB, how well a grain holds on a slope
let rowActive, nextActive;       // per row: whether settle() needs to scan it
let top, ground;                 // per column: the highest grain, and where the beach starts
let stale;                       // per column: whether its sand has to be painted again
let walls, wallTop, shake;
let buffer, bufferCtx, image;    // one pixel per cell, scaled up when painted
let pixels, resting;             // the image as whole pixels, and the same without flying grains
let covered, coveredCount;       // which pixels flying grains were painted on
let skyBuffer;                   // cached static sky, sea and wet sand backdrop
let backdrop, back;              // sky, walls and picture, repainted only where something changed
let paintedShake, paintedRow;    // what the backdrop currently shows
let slop = null, oldSlop = null; // the picture, and the one it replaces
let growRow = -1;                // while regenerating: the next row to restore
let slabs = [], rim = [], shots = [], shocks = [], dust = [], risers = [];
let puff;                        // a soft dot, used for dust
let supportDelay = -1, running = false, pendingWake = false, visible = true, slice = 0;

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
  grip = new Uint8Array(W * H);
  for (let i = 0; i < grip.length; i++) grip[i] = (random() * 256) | 0;
  rowActive = new Uint8Array(H);
  nextActive = new Uint8Array(H);
  top = new Int16Array(W);
  const edge = Math.round(Math.max(W * .055, 36 / size)); // room to see a hit from outside
  walls = [edge, W - edge];
  wallTop = Math.round(H * .12);
  shake = [0, 0];
  ground = Int16Array.from({ length: W }, (_, x) => groundAt(x));
  stale = new Uint8Array(W).fill(1);
  top.fill(H);
  for (let y = 0; y < H; y++) layBeachRow(y);

  buffer = newCanvas(W, H);
  bufferCtx = buffer.getContext('2d');
  image = bufferCtx.createImageData(W, H);
  pixels = new Uint32Array(image.data.buffer);
  resting = new Uint32Array(W * H);
  covered = new Int32Array(W * H);
  coveredCount = 0;
  skyBuffer = newCanvas(canvas.width, canvas.height);
  const skyCtx = skyBuffer.getContext('2d');
  skyCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
  renderSky(skyCtx);
  backdrop = newCanvas(canvas.width, canvas.height);
  back = backdrop.getContext('2d', { alpha: false });
  puff = newCanvas(64, 64);
  const soft = puff.getContext('2d'), fade = soft.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgba(236, 214, 172, .5)');
  fade.addColorStop(1, 'rgba(236, 214, 172, 0)');
  soft.fillStyle = fade;
  soft.fillRect(0, 0, 64, 64);

  slop = framePicture();
  oldSlop = null;
  growRow = -1;
  supportDelay = -1;
  slabs = []; rim = []; shots = []; shocks = []; dust = []; risers = [];
  fly.count = 0;
  repair.hidden = !waiting;
  paintBackdrop(0, 0, width, height);
  draw();
}

function wakeRows(y) {
  for (let r = Math.max(0, y - 1); r <= Math.min(H - 2, y + 1); r++) rowActive[r] = 1;
}

function mountPicture() {
  ready = true;
  slop = framePicture();
  paintBackdrop(0, 0, width, height);
  draw();
  early.forEach(launch);
  early.clear();
}

// One untouched row: beach below the ground line, and the walls.
function layBeachRow(y) {
  const [left, right] = walls;
  for (let x = 0; x < W; x++) {
    const i = y * W + x, was = front[i];
    const isWall = y >= wallTop && (Math.abs(x - left) < 2 || Math.abs(x - right) < 2);
    if (y >= ground[x]) {
      const light = random() * 22 - 11;
      if (was !== SAND && was !== WALL) {
        for (let c = 0; c < 3; c++) color[i * 3 + c] = BEACH[c] + light;
        stale[x] = 1;
      }
      front[i] = isWall ? WALL : SAND;
    } else if (isWall) {
      front[i] = WALL;
    } else if (was === SAND) {
      front[i] = EMPTY; // thrown up from the beach
      stale[x] = 1;
    }
  }
}

// How many grains wide and high the picture gets, and the row it stands on.
function pictureSize(proportion) {
  const ceiling = Math.round(H * .17), floor = Math.round(H * .86);
  const h = Math.min(floor - ceiling, Math.floor((walls[1] - walls[0] - 24 / size) / proportion));
  return { w: Math.round(h * proportion), h, floor };
}

// Frames the photo at full resolution, and shrinks a copy to one pixel per grain.
function framePicture() {
  if (!photo.naturalWidth) return null;
  const { w, h, floor } = pictureSize(photo.naturalWidth / photo.naturalHeight);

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
    intact: new Uint8Array(w * h).fill(1),
    seen: new Uint8Array(w * h),
    queue: new Int32Array(w * h),
    changed: [0, 0, w, h], // the part whose cut-out has to be redone: from x, y to x, y
    pixels: small.getImageData(0, 0, w, h).data,
    maskImage: mask.getContext('2d').createImageData(w, h),
    layer: newCanvas(sharp.width, sharp.height),
    edge: newCanvas(sharp.width, sharp.height),
  };
}

function markChanged(x0, y0, x1, y1) {
  const c = slop.changed;
  if (!c) { slop.changed = [x0, y0, x1, y1]; return; }
  if (x0 < c[0]) c[0] = x0;
  if (y0 < c[1]) c[1] = y0;
  if (x1 > c[2]) c[2] = x1;
  if (y1 > c[3]) c[3] = y1;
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
}

// Loosens one grain of the picture, given in picture coordinates.
function release(px, py, vx, vy) {
  const i = py * slop.w + px;
  if (!slop.intact[i]) return;
  slop.intact[i] = 0;
  markChanged(px, py, px + 1, py + 1);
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
  supportDelay = 0;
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
  supportDelay = 0;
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
  markChanged(x0, y0, x1 + 1, y1 + 1);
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
    count: cells.length, cells: Int32Array.from(cells),
    dx: Float64Array.from(cells, i => i % slop.w - cx), dy: Float64Array.from(cells, i => Math.floor(i / slop.w) - cy),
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
    if (supportDelay < 0) supportDelay = 8;
  }
  rim = next;
  if (!rim.length && supportDelay > 0) supportDelay = 0;
}

// Whatever is no longer connected to the foot of the picture falls as one piece.
function dropUnsupported() {
  const { w, h, intact, seen, queue } = slop;
  seen.fill(0);
  const flood = (startList, collect) => {
    let head = 0, tail = 0;
    const visit = i => {
      if (intact[i] && !seen[i]) { seen[i] = 1; queue[tail++] = i; }
    };
    for (let s = 0; s < startList.length; s++) visit(startList[s]);
    while (head < tail) {
      const i = queue[head++], x = i % w;
      if (i >= w) visit(i - w);
      if (i < w * (h - 1)) visit(i + w);
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
    }
    return collect ? Array.from(queue.subarray(0, tail)) : null;
  };
  let head = 0, tail = 0;
  const footStart = w * (h - 1);
  for (let x = 0; x < w; x++) {
    const i = footStart + x;
    if (intact[i] && !seen[i]) { seen[i] = 1; queue[tail++] = i; }
  }
  while (head < tail) {
    const i = queue[head++], x = i % w;
    if (i >= w && intact[i - w] && !seen[i - w]) { seen[i - w] = 1; queue[tail++] = i - w; }
    if (i < footStart && intact[i + w] && !seen[i + w]) { seen[i + w] = 1; queue[tail++] = i + w; }
    if (x > 0 && intact[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; queue[tail++] = i - 1; }
    if (x < w - 1 && intact[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; queue[tail++] = i + 1; }
  }
  for (let i = 0; i < intact.length; i++) if (intact[i] && !seen[i]) makeSlab(flood([i], true));
}

// Throws up sand that lies in front: the beach, or what has already fallen.
function splash(cx, cy, radius, pushX, pushY, share = 1) {
  const reach = raggedRadius(radius), far = Math.ceil(radius * 1.2);
  let hit = false;
  for (let y = Math.max(0, cy - far); y <= Math.min(H - 3, cy + far); y++) {
    let rowHit = false;
    for (let x = Math.max(0, cx - far); x <= Math.min(W - 1, cx + far); x++) {
      const i = y * W + x;
      if ((front[i] !== SAND && front[i] !== SLOP) || random() > share) continue;
      if (Math.hypot(x - cx, y - cy) > reach(Math.atan2(y - cy, x - cx))) continue;
      launchGrain(x, y, pushX * (.3 + random()) + spread(1.4), pushY * (.3 + random()) - random() * 1.2, color, i * 3, front[i]);
      front[i] = EMPTY;
      stale[x] = 1;
      hit = rowHit = true;
    }
    if (rowHit) wakeRows(y);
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
  nextActive.fill(0);
  const wakeNext = y => {
    if (y > 0) { rowActive[y - 1] = 1; nextActive[y - 1] = 1; }
    nextActive[y] = 1;
    if (y < H - 2) nextActive[y + 1] = 1;
  };
  const move = (i, to, y) => {
    const a = i * 3, b = to * 3;
    front[to] = front[i];
    front[i] = EMPTY;
    color[b] = color[a]; color[b + 1] = color[a + 1]; color[b + 2] = color[a + 2];
    stale[i - y * W] = stale[to - (y + 1) * W] = 1;
    wakeNext(y);
    moved = true;
  };
  for (let y = H - 2; y >= 0; y--) {
    if (!rowActive[y]) continue;
    const fromLeft = random() < .5;
    for (let k = 0; k < W; k++) {
      const x = fromLeft ? k : W - 1 - k, i = y * W + x, kind = front[i];
      if (kind !== SAND && kind !== SLOP) continue;
      const below = i + W;
      if (front[below] === EMPTY) {
        if (y < H - 2 && front[below + W] === EMPTY) {
          launchGrain(x, y, 0, .8, color, i * 3, kind);
          front[i] = EMPTY;
          stale[x] = 1;
          wakeNext(y);
          moved = true;
        } else {
          move(i, below, y);
        }
        continue;
      }
      const first = random() < .5 ? 1 : -1;
      for (let s = 0; s < 2; s++) {
        const side = s ? -first : first;
        if (x + side < 0 || x + side >= W || front[i + side] !== EMPTY) continue;
        if (front[below + side] === EMPTY) { move(i, below + side, y); break; }
        // On gentler slopes some grains hold on.
        if (grip[i] > 150 || x + side * 2 < 0 || x + side * 2 >= W) continue;
        if (front[i + side * 2] === EMPTY && front[below + side * 2] === EMPTY) { move(i, below + side * 2, y); break; }
      }
    }
  }
  [rowActive, nextActive] = [nextActive, rowActive];
  return moved;
}

function moveGrains() {
  const { x, y, vx, vy, rgb, kind } = fly, [left, right] = walls, fastest = 26 / size;
  for (let n = 0; n < fly.count; n++) {
    vy[n] = Math.min(vy[n] + gravity, fastest);
    vx[n] *= .992;
    // Nothing crosses a wall, not even over the top.
    const here = x[n], there = here + vx[n];
    if ((here < left) !== (there < left) || (here < right) !== (there < right)) vx[n] *= -.4;
    const steps = Math.ceil(Math.max(Math.abs(vx[n]), Math.abs(vy[n]), 1)), stepX = vx[n] / steps, stepY = vy[n] / steps;
    let gone = false;
    for (let k = 0; k < steps; k++) {
      const nx = x[n] + stepX, ny = y[n] + stepY;
      const cx = Math.round(nx), cy = Math.round(ny), hit = cy * W + cx;
      if (cx < 0 || cx >= W) { gone = true; break; }
      if (cy < 0 || (cy < H && front[hit] === EMPTY)) { x[n] = nx; y[n] = ny; continue; }
      const speed = Math.hypot(vx[n], vy[n]);
      if (speed > 2.5 && random() < .2) {
        // Bounce, and sometimes kick up a grain that was already lying there.
        if (cy < H - 2 && random() < .25 && (front[hit] === SAND || front[hit] === SLOP)) {
          const hitKind = front[hit];
          front[hit] = EMPTY;
          stale[cx] = 1;
          wakeRows(cy);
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
    for (let c = 0; c < 3; c++) rgb[n * 3 + c] = rgb[last * 3 + c];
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
  stale[x] = 1;
  wakeRows(y);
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
  const { cells, dx, dy } = slab, before = slab.count, speed = slab.vy;
  const low = walls[0] + 2, high = walls[1] - 2, between = x => clamp(x, low, high);
  const loosen = (x, y, i, vy) => launchGrain(between(x), y, spread(.24), vy, slab.pixels, i * 4, SLOP);
  let kept = 0, faces = null;
  for (let n = 0; n < before; n++) {
    const x = between(slab.x + dx[n] * cos - dy[n] * sin), y = slab.y + dx[n] * sin + dy[n] * cos;
    const cx = Math.round(x), cy = Math.round(y);
    if (cy < 0 || (cy < H && front[cy * W + cx] === EMPTY)) {
      if (kept < n) { cells[kept] = cells[n]; dx[kept] = dx[n]; dy[kept] = dy[n]; }
      kept++;
      continue;
    }
    let free = Math.min(cy, H - 1);
    while (free > 0 && front[free * W + cx] !== EMPTY) free--;
    loosen(x, free, cells[n], -random() * random() * speed * .3);
    if (!faces) faces = [slab.face.getContext('2d'), slab.side.getContext('2d')];
    for (const ctx of faces) ctx.clearRect((dx[n] - slab.offsetX) * scale, (dy[n] - slab.offsetY) * scale, scale, scale);
  }
  slab.count = kept;
  if (kept === before) return false;
  if (!slab.landed) {
    slab.landed = true;
    slab.size = before;
    for (let k = 0; k < 3; k++) addDust(slab.x + spread(slab.w), slab.y + slab.h / 2, clamp(slab.w * .3, 8, 60 / size));
  }
  slab.vy = Math.max(slab.vy * .9, 1.6 / size);
  slab.vx *= .8;
  slab.spin *= .8;
  if (kept > slab.size * .12) return false;
  for (let n = 0; n < kept; n++) loosen(slab.x + dx[n] * cos - dy[n] * sin, slab.y + dx[n] * sin + dy[n] * cos, cells[n], slab.vy);
  return true;
}

// How each attack flies. wall: 0 left, 1 right. from, to and lift are shares of the height,
// reach is the distance from its center to its tip in pixels.
const FLIGHTS = {
  crate: { wall: 0, from: .22, to: .5, lift: .08, frames: 30, reach: 20, weight: 1, spin: .07 },
  coconut: { wall: 1, from: .5, to: .32, lift: .22, frames: 46, reach: 17, weight: .85, spin: -.13 },
  gull: { wall: 0, from: .3, to: .34, lift: .03, frames: 54, reach: 30, weight: .6, spin: 0 },
  bottle: { wall: 1, inside: true, to: .36, lift: .3, frames: 48, reach: 26, weight: .7 },
  anchor: { wall: 1, from: .2, to: .54, lift: .1, frames: 36, reach: 19, weight: .9, spin: -.09 },
};

// Sends a shot along an arc that ends exactly at x, y after the given number of steps.
function aim(shot, x, y, lift, frames) {
  shot.gravity = 8 * lift / (frames * frames);
  shot.vx = (x - shot.x) / frames;
  shot.vy = (y - shot.y) / frames - shot.gravity * (frames - 1) / 2;
  shot.left = frames;
}

function moveShots() {
  shots = shots.filter(shot => {
    shot.x += shot.vx;
    shot.y += shot.vy;
    shot.vy += shot.gravity;
    shot.angle += shot.spin;
    shot.age++;
    if (--shot.left === 0) {
      if (!shot.target) hitWall(shot);
      else if (inPicture(...shot.target)) {
        breakAt(shot.target, 1, Math.sign(shot.vx));
        return false;
      } else shot.vx *= .1; // nothing left to hit, so it drops into the sand
    }
    if (FLIGHTS[shot.shape].inside) shot.x = clamp(shot.x, walls[0] + 20 / size, walls[1] - 10 / size);
    const x = Math.round(clamp(shot.x, 0, W - 1));
    if (shot.vy < 0 || shot.y < groundAt(x)) return true;
    splash(x, groundAt(x), 12 / size, 0, -3 / size, .6);
    addDust(x, groundAt(x), 30 / size);
    return false;
  });
}

// The wall always holds. Attacks from outside bounce off and send a shock through the sand.
// The bottle comes from inside, so it bounces back into the picture.
function hitWall(shot) {
  const { wall, weight, inside } = FLIGHTS[shot.shape], inward = wall ? -1 : 1;
  shot.blocked = true;
  shake[wall] = weight;
  addDust(walls[wall] - (inside ? -inward : inward) * 8 / size, shot.y, 14 / size);
  if (inside) {
    const spot = slop && nearestEdge(wall, .25, .6);
    if (spot) {
      const deeper = spot[0] + inward * Math.round(slop.h * (.12 + random() * .15));
      if (inPicture(deeper, spot[1])) spot[0] = deeper;
      shot.target = spot;
      shot.spin = -.2;
      aim(shot, ...spot, H * .1, 30);
      return;
    }
  } else {
    shocks.push({ x: walls[wall], wall, weight });
  }
  shot.gravity = .27 / size;
  if (shot.shape === 'gull') { // slides down the wall
    shot.vx = shot.vy = 0;
    shot.gravity = .09 / size;
  } else {
    shot.vx = (inside ? inward : -inward) * 1.1 / size;
    shot.vy = -1.5 / size;
    shot.spin *= -.5;
  }
}

// The shock runs through the beach to the nearest part of the picture and breaks it there.
function moveShocks() {
  shocks = shocks.filter(shock => {
    const inward = shock.wall ? -1 : 1;
    if (!shock.spot || !inPicture(...shock.spot)) {
      shock.spot = slop && nearestEdge(shock.wall, .35, .8);
      if (!shock.spot) return false;
      shock.speed = Math.max(3 / size, Math.abs(shock.spot[0] - shock.x) / 16);
    }
    shock.x += inward * shock.speed;
    if ((shock.spot[0] - shock.x) * inward > 0) {
      const x = Math.round(shock.x);
      splash(x, groundAt(x), 7 / size, inward * shock.speed * .06, -2.6 * shock.weight / size, .3);
      return true;
    }
    breakAt(shock.spot, shock.weight, inward);
    return false;
  });
}

// Finds a spot on the edge of the picture closest to a wall, between two heights.
function nearestEdge(wall, from, to) {
  const spots = [];
  let nearest = slop.w;
  for (let y = Math.floor(slop.h * from); y < slop.h * to; y++) {
    for (let k = 0; k < slop.w; k++) {
      const x = wall ? slop.w - 1 - k : k;
      if (!slop.intact[y * slop.w + x]) continue;
      spots.push([x + slop.left, y + slop.top, k]);
      nearest = Math.min(nearest, k);
      break;
    }
  }
  const close = spots.filter(spot => spot[2] <= nearest + slop.w * .04);
  const spot = close[Math.floor(random() * close.length)];
  return spot && [spot[0], spot[1]];
}

function breakAt([x, y], weight, push) {
  const radius = slop.h * (.06 + random() * .03) * (.5 + weight / 2);
  crater(x, y, radius, push * .5, -.7, 1.6);
  breakOff(x, y, radius, Math.round(radius * (2.3 + random() * .7)));
  for (let k = 0; k < 3; k++) addDust(x + spread(radius), y + spread(radius), radius * 1.6, .8);
}

function inPicture(x, y) {
  const px = x - slop?.left, py = y - slop?.top;
  return px >= 0 && py >= 0 && px < slop?.w && py < slop?.h && slop.intact[py * slop.w + px] === 1;
}

// Builds the next picture from the bottom, out of sand that streams up from the beach.
function grow() {
  const rows = Math.max(1, Math.round(H / 95));
  for (let k = 0; k < rows && growRow >= 0; k++, growRow--) {
    layBeachRow(growRow);
    wakeRows(growRow);
    const py = slop ? growRow - slop.top : -1;
    if (slop && py >= 0 && py < slop.h) {
      slop.intact.fill(1, py * slop.w, (py + 1) * slop.w);
      markChanged(0, py, slop.w, py + 1);
      if (py > 0 && !reducedMotion) for (let n = 0; n < slop.w / 14; n++) {
        const px = Math.floor(random() * slop.w), x = px + slop.left;
        const goal = Math.max(0, py - 24 - Math.floor(random() * 10));
        risers.push({ x: x + spread(60), y: groundAt(x), toX: x, toY: goal + slop.top, t: 0, from: (goal * slop.w + px) * 4, pixels: slop.pixels });
      }
    }
  }
  // Meanwhile the old heaps sink into the beach.
  for (let i = 0; i < front.length; i++) {
    if (front[i] === SLOP && (growRow < 0 || random() < .06)) {
      front[i] = EMPTY;
      stale[i % W] = 1;
      wakeRows((i / W) | 0);
    }
  }
  if (growRow >= 0) return;
  // Tidy up what moved while the picture was growing.
  for (let y = 0; y < H; y++) layBeachRow(y);
  rowActive.fill(0);
  fly.count = 0;
  oldSlop = null;
  supportDelay = slop ? 0 : -1; // someone may have cut through the foot meanwhile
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
  moveShocks();
  moveSlabs();
  if (slop && rim.length) crumble();
  if (!slop) supportDelay = -1;
  else if (supportDelay >= 0) {
    if (supportDelay === 0) { dropUnsupported(); supportDelay = -1; }
    else supportDelay--;
  }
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
  return busy || supportDelay >= 0 || fly.count + slabs.length + rim.length + shots.length + shocks.length + dust.length + risers.length > 0 || shake.some(Boolean);
}

const canAnimate = () => visible && !document.hidden;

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
  if (!canAnimate()) { pendingWake = true; return; }
  if (running) return;
  running = true;
  let last = performance.now(), due = 1;
  const frame = now => {
    if (!canAnimate()) { running = false; pendingWake = true; return; }
    // Always 60 steps per second, whatever the refresh rate of the screen.
    due = Math.min(due + Math.max(0, now - last) * .06, 2);
    last = now;
    for (; due >= 1 && running; due--) running = tick();
    draw();
    if (running) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---------- Painting ----------

function draw() {
  refreshBackdrop();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(backdrop, 0, 0);
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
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

// Repaints what lies behind the sand, but only where it changed since the last frame.
function refreshBackdrop() {
  const shaken = walls.filter((_, i) => shake[i] !== paintedShake[i]);
  if (slop) refreshPicture();
  for (const wall of shaken) paintBackdrop(wall * size - 20, wallTop * size - 10, wall * size + 20, height);
}

function refreshPicture() {
  const pictureX = slop.left * size, pictureY = slop.top * size;
  if (slop.changed) {
    const [x0, y0, x1, y1] = slop.changed;
    cutOut(slop);
    paintBackdrop(pictureX + x0 * size - 1, pictureY + y0 * size - 1, pictureX + x1 * size + 4, pictureY + y1 * size + 4);
  }
  const old = oldSlop ? growRow : -1;
  if (old !== paintedRow) {
    paintBackdrop(pictureX - 1, Math.min(old, paintedRow) * size - 1, pictureX + slop.w * size + 4, (Math.max(old, paintedRow) + 1) * size + 4);
    paintedRow = old;
  }
}

function paintBackdrop(x0, y0, x1, y1) {
  if (x0 === 0 && y0 === 0 && x1 === width && y1 === height) paintedRow = -1;
  paintedShake = [...shake];
  x0 = Math.floor(x0 * ratio); y0 = Math.floor(y0 * ratio);
  x1 = Math.ceil(x1 * ratio); y1 = Math.ceil(y1 * ratio);
  back.save();
  back.beginPath();
  back.rect(x0, y0, x1 - x0, y1 - y0);
  back.clip();
  back.drawImage(skyBuffer, 0, 0);
  back.scale(ratio, ratio);
  drawWalls(back);
  if (oldSlop) drawPicture(back, oldSlop, growRow - oldSlop.top + 1);
  if (slop) drawPicture(back, slop, slop.h);
  back.restore();
}

function renderSky(ctx) {
  const horizon = height * .52, sunX = width * .76;
  let fill = ctx.createLinearGradient(0, 0, 0, horizon);
  fill.addColorStop(0, '#cfe6df');
  fill.addColorStop(1, '#f7ecd0');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, width, Math.ceil(horizon)); // no see-through row where sky and sea meet
  ctx.fillStyle = '#f3bd57';
  ctx.beginPath();
  ctx.arc(sunX, horizon - height * .1, height * .2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#8fbdb5';
  ctx.beginPath();
  ctx.moveTo(0, horizon);
  ctx.quadraticCurveTo(width * .12, horizon - height * .16, width * .33, horizon);
  ctx.fill();
  fill = ctx.createLinearGradient(0, horizon, 0, height * .85);
  fill.addColorStop(0, '#3f8f90');
  fill.addColorStop(1, '#8cc8bb');
  ctx.fillStyle = fill;
  ctx.fillRect(0, horizon, width, height - horizon);
  ctx.fillStyle = '#f6dfa3aa';
  for (let i = 0; i < 7; i++) {
    const half = width * (.11 - i * .011);
    ctx.fillRect(sunX - half + (i % 2 ? 12 : -8), horizon + 6 + i * height * .034, half * 2, 3);
  }
  // Wet sand, visible where someone digs deep.
  ctx.fillStyle = '#c9a368';
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let x = 0; x <= W; x += 4) ctx.lineTo(x * size, (groundAt(x) + 2) * size);
  ctx.lineTo(width, height);
  ctx.fill();
}

function drawWalls(ctx) {
  walls.forEach((wall, i) => {
    const thick = 15, top = wallTop * size, bottom = groundAt(wall) * size + 8;
    const left = wall * size - thick / 2 + Math.sin(shake[i] * 22) * shake[i] * 7;
    ctx.fillStyle = '#8d7a63';
    ctx.fillRect(left, top, thick, bottom - top);
    ctx.fillStyle = '#c4b195';
    ctx.fillRect(left, top, thick * .55, bottom - top);
    ctx.fillStyle = '#6b5a47';
    for (let y = top + height * .1; y < bottom - 10; y += height * .16) ctx.fillRect(left, y, thick, 2);
    ctx.fillStyle = '#e98069';
    ctx.fillRect(left - 3, top - 7, thick + 6, 9);
  });
}

// Cuts the sharp picture out where its grains are still in place, and a dark copy for its thickness.
function cutOut(pic) {
  const { w, h, sharp, mask, maskImage, layer, edge, intact } = pic, scale = size * ratio;
  // Only the changed part, unless grains don't line up with the pixels of the screen.
  const [x0, y0, x1, y1] = Number.isInteger(scale) ? pic.changed : [0, 0, w, h];
  pic.changed = null;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) maskImage.data[(y * w + x) * 4 + 3] = intact[y * w + x] ? 255 : 0;
  }
  mask.getContext('2d').putImageData(maskImage, 0, 0, x0, y0, x1 - x0, y1 - y0);
  const cut = (target, paint) => {
    const ctx = target.getContext('2d');
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 * scale, y0 * scale, (x1 - x0) * scale, (y1 - y0) * scale);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(mask, 0, 0, target.width, target.height);
    ctx.globalCompositeOperation = 'source-in';
    paint(ctx);
    ctx.restore();
  };
  cut(edge, ctx => { ctx.fillStyle = '#6e4a22'; ctx.fillRect(0, 0, edge.width, edge.height); });
  cut(layer, ctx => ctx.drawImage(sharp, 0, 0));
}

// Paints the first rows of a picture.
function drawPicture(ctx, pic, rows) {
  if (rows <= 0) return;
  const { left, top: pictureTop, h, layer, edge } = pic, part = Math.min(1, rows / h);
  const x = left * size, y = pictureTop * size, sw = layer.width, sh = layer.height * part;
  ctx.drawImage(edge, 0, 0, sw, sh, x + 3, y + 3, sw / ratio, sh / ratio);
  ctx.drawImage(layer, 0, 0, sw, sh, x, y, sw / ratio, sh / ratio);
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

// Paints the sand. Resting sand stays in the image, so only columns where a grain moved are redone.
function drawSand() {
  const { data } = image;
  let from = H, to = 0; // the rows that change
  for (let n = 0; n < coveredCount; n++) {
    const i = covered[n], y = (i / W) | 0;
    pixels[i] = resting[i];
    if (y < from) from = y;
    if (y >= to) to = y + 1;
  }
  coveredCount = 0;

  // 1: the grains in a column changed. 2: only the light on it, because a heap nearby did.
  for (let x = 0; x < W; x++) {
    if (stale[x] !== 1) continue;
    let y = 0;
    for (let i = x; y < H && (front[i] === EMPTY || (front[i] === WALL && y < ground[x])); y++) i += W;
    if (y === top[x]) continue;
    from = Math.min(from, y, top[x]);
    for (let i = x + top[x] * W, k = top[x]; k < y; k++, i += W) pixels[i] = resting[i] = 0;
    top[x] = y;
    for (let k = Math.max(0, x - 4); k <= Math.min(W - 1, x + 4); k++) if (!stale[k]) stale[k] = 2;
  }
  let highest = H;
  for (let x = 0; x < W; x++) {
    if (top[x] < highest) highest = top[x];
    if (!stale[x]) continue;
    // Light comes from the left: slopes facing it are bright, the others lie in shade.
    const slope = top[Math.max(0, x - 4)] - top[Math.min(W - 1, x + 4)];
    const facing = clamp(slope * 3.2, -26, 20), start = top[x], end = stale[x] === 2 ? Math.min(H, start + 26) : H;
    for (let y = start, i = start * W + x; y < end; y++, i += W) {
      if (front[i] === EMPTY || (front[i] === WALL && y < ground[x])) {
        pixels[i] = resting[i] = 0;
        continue;
      }
      const depth = y - start, o = i * 4, c = i * 3;
      const light = depth === 0 ? 16 + facing : facing * Math.max(0, 1 - depth / 26) - Math.min(depth * .5, 9);
      data[o] = color[c] + light;
      data[o + 1] = color[c + 1] + light;
      data[o + 2] = color[c + 2] + light;
      data[o + 3] = 255;
      resting[i] = pixels[i];
    }
    if (start < from) from = start;
    if (end > to) to = end;
    stale[x] = 0;
  }

  const paint = (x, y, source, at, light, alpha) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const i = y * W + x, o = i * 4;
    if (data[o + 3] > alpha) return;
    if (pixels[i] === resting[i] && coveredCount < covered.length) covered[coveredCount++] = i;
    data[o] = source[at] + light;
    data[o + 1] = source[at + 1] + light;
    data[o + 2] = source[at + 2] + light;
    data[o + 3] = alpha;
    if (y < from) from = y;
    if (y >= to) to = y + 1;
    if (y < highest) highest = y;
  };
  if (!reducedMotion) for (let n = 0; n < fly.count; n++) {
    const x = Math.round(fly.x[n]), y = Math.round(fly.y[n]), speed = fly.vy[n];
    // Fast grains leave a short streak.
    const streak = Math.min(4, Math.floor(Math.abs(speed) * .45)), back = Math.sign(speed);
    for (let k = 1; k <= streak; k++) paint(x, y - k * back, fly.rgb, n * 3, 0, 150 - k * 30);
    paint(x, y, fly.rgb, n * 3, 8, 255);
  }
  for (const { x, y, toX, toY, t, from: at, pixels: source } of risers) {
    const ease = t * t * (3 - 2 * t), swirl = Math.sin(t * 9 + toX) * 6 * (1 - t);
    paint(Math.round(x + (toX - x) * ease + swirl), Math.round(y + (toY - y) * ease), source, at, 20, 255);
  }
  if (to > from) bufferCtx.putImageData(image, 0, 0, 0, from, W, to - from);
  if (highest >= H) return;
  g.imageSmoothingEnabled = false;
  g.drawImage(buffer, 0, highest, W, H - highest, 0, highest * size, W * size, (H - highest) * size);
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
  gull({ age, blocked }) {
    blob('#f6f8f3', 0, 0, 22, 8);
    blob('#f6f8f3', 19, -6, 7);
    const wing = blocked ? .25 : Math.cos(age * .42); // flaps until it hits the wall
    g.fillStyle = '#8fa6a5';
    g.beginPath();
    g.moveTo(-10, -2);
    g.quadraticCurveTo(-14, -30 * wing, -32, -32 * wing);
    g.quadraticCurveTo(-4, -34 * wing, 9, -3);
    g.fill();
    box('#e98069', 25, -6, 9, 4);
    box('#143238', 20, -9, 3, 3);
  },
  anchor() {
    box('#38535a', -3, -18, 6, 32);
    box('#38535a', -13, -10, 26, 5);
    box('#5b7c85', -1, -18, 2, 30);
    g.strokeStyle = '#38535a';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(0, 5, 14, .15 * Math.PI, .85 * Math.PI);
    g.stroke();
    blob('#38535a', 0, -19, 5);
    blob('#cfe6df', 0, -19, 2);
  },
};

const shotScale = () => width < 700 ? .65 : 1;

function drawShot(shot) {
  const scale = shotScale();
  g.save();
  g.translate(shot.x * size, shot.y * size);
  g.rotate(shot.angle);
  g.scale(scale, scale);
  shapes[shot.shape](shot);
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

// Throws one of the objects in FLIGHTS. The bottle pops out of the sand in front of the picture.
export function launch(shape) {
  if (!ready) { early.add(shape); return; }
  const { wall, inside, from, to, lift, frames, reach, spin } = FLIGHTS[shape];
  const scale = shotScale(), outward = wall ? 1 : -1;
  const x = inside ? Math.round(W / 2) : wall ? W + 40 * scale / size : -40 * scale / size;
  const shot = { shape, x, y: inside ? groundAt(x) - 1 : H * from, angle: inside ? -Math.PI / 2 : 0, spin, age: 0, blocked: false };
  if (inside) {
    shot.spin = Math.PI / 2 / frames; // cork first at the wall
    splash(x, groundAt(x), 14 / size, 0, -3.4 / size, .8);
    addDust(x, groundAt(x), 26 / size);
  }
  aim(shot, walls[wall] + (inside ? -1 : 1) * outward * (8 + reach * scale) / size, H * to, H * lift, frames);
  shots.push(shot);
  wake();
}

// Loads the next picture when the visitor approaches or clicks Regenerate.
function fetchNext() {
  if (nextPhoto) return;
  nextPhoto = new Image();
  nextPhoto.src = pictureUrl((current + 1) % PICTURES.length);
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
  if (slop?.changed) cutOut(slop);
  oldSlop = slop;
  slop = framePicture();
  slop?.intact.fill(0);
  repair.hidden = true;
  slabs = [];
  rim = [];
  fly.count = 0;
  growRow = H - 1;
  wake();
}

for (const type of ['pointerenter', 'focus']) repair.addEventListener(type, fetchNext);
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

const onVisibility = () => {
  if (canAnimate() && pendingWake) { pendingWake = false; wake(); }
};
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  onVisibility();
}).observe(canvas);
document.addEventListener('visibilitychange', onVisibility);

function maybeUpgradePhoto() {
  const wanted = pictureUrl(current);
  if (wanted.endsWith('-sm.webp')) return;
  if (nextPhoto && !waiting && nextPhoto.src.endsWith('-sm.webp')) nextPhoto = null;
  if (photo.naturalWidth && photo.naturalWidth < 1000 && !photo.src.endsWith(wanted)) {
    const full = new Image();
    full.addEventListener('load', () => { photo = full; mountPicture(); }, { once: true });
    full.src = wanted;
  }
}

build();
for (const type of ['load', 'error']) photo.addEventListener(type, mountPicture);
photo.addEventListener('load', () => inView.observe(canvas), { once: true });
photo.src = pictureUrl(current);
let resizeTimer = 0;
addEventListener('resize', () => {
  if (canvas.clientWidth === width) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (canvas.clientWidth === width) return;
    build();
    maybeUpgradePhoto();
  }, 150);
});
