// The beach: a grid of sand grains painted onto a canvas. sand.html explains the idea.

const AIR = 0, LOOSE = 1, PACKED = 2, WALL = 3;
const BEACH = [239, 215, 166];
const FRAME = [['#7d4f12', 3], ['#f6d777', 2], ['#a8741f', 1]]; // color, outer edge in cells

const canvas = document.getElementById('scene');
const repair = document.getElementById('repair');
const g = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const random = Math.random;
const PICTURES = ['slop-kitten.webp', 'slop-puppy.webp', 'slop-tiger.webp'];
let current = Math.floor(random() * PICTURES.length); // a different start on each visit
let photo = new Image(), nextPhoto = null, waiting = false;

let W, H, size;                  // grid width and height in cells, cell size in pixels
let width, height, ratio;        // canvas size in CSS pixels, device pixel ratio
let cell, isSlop, color;         // per cell: kind, belongs to the picture, RGB
let start;                       // the untouched beach, used to restore it
let walls, wallTop, shake;
let buffer, bufferCtx, image;    // one pixel per cell, scaled up when painted
let slop;                        // the framed picture: position in cells, sharp canvas, mask
let grains = [], shots = [];     // everything in flight
let repairRow = -1, needsSupport = false, running = false;
let ready = false;               // the picture has loaded, or failed to

const groundAt = x => Math.round(H * .83 + Math.sin(x / W * 7) * H * .018);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function build() {
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  size = width < 700 ? 2 : 3;
  W = Math.ceil(width / size);
  H = Math.ceil(height / size);
  cell = new Uint8Array(W * H);
  isSlop = new Uint8Array(W * H);
  color = new Uint8ClampedArray(W * H * 3);
  const edge = Math.round(W * .055);
  walls = [edge, W - edge];
  wallTop = Math.round(H * .12);
  shake = [0, 0];

  buffer = newCanvas(W, H);
  bufferCtx = buffer.getContext('2d');
  start = layOut();
  restore(0, H);
  image = bufferCtx.createImageData(W, H);
  grains = [];
  shots = [];
  repairRow = -1;
  repair.hidden = !waiting;
  draw();
}

function newCanvas(w, h) {
  const element = document.createElement('canvas');
  element.width = w;
  element.height = h;
  return element;
}

// Frames the photo at full resolution, and shrinks a copy to one pixel per grain.
function framePicture() {
  slop = null;
  if (!photo.naturalWidth) return;
  const proportion = photo.naturalWidth / photo.naturalHeight;
  const top = Math.round(H * .17), floor = Math.round(H * .85);
  const h = Math.min(floor - top, Math.floor((walls[1] - walls[0] - 12) / proportion));
  const w = Math.round(h * proportion);

  const sharp = newCanvas(Math.round(w * size * ratio), Math.round(h * size * ratio));
  const ctx = sharp.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, 0, 0, sharp.width, sharp.height);
  for (const [gold, edge] of FRAME) {
    ctx.strokeStyle = gold;
    ctx.lineWidth = edge * size * ratio * 2;
    ctx.strokeRect(0, 0, sharp.width, sharp.height);
  }

  const small = newCanvas(w, h).getContext('2d');
  small.imageSmoothingQuality = 'high';
  small.drawImage(sharp, 0, 0, w, h);
  const mask = newCanvas(w, h);
  slop = {
    left: Math.round((W - w) / 2), top: floor - h, w, h, sharp, mask,
    pixels: small.getImageData(0, 0, w, h).data,
    maskImage: mask.getContext('2d').createImageData(w, h),
    layer: newCanvas(sharp.width, sharp.height),
  };
}

const beachColor = () => { const light = random() * 22 - 11; return BEACH.map(v => v + light); };

// The beach as it should be: ground, two walls and the picture between them.
function layOut() {
  framePicture();
  const next = { cell: new Uint8Array(W * H), isSlop: new Uint8Array(W * H), color: new Uint8ClampedArray(W * H * 3) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const px = slop ? x - slop.left : -1, py = slop ? y - slop.top : -1;
    if (slop && px >= 0 && px < slop.w && py >= 0 && py < slop.h) {
      next.cell[i] = PACKED;
      next.isSlop[i] = 1;
      const from = (py * slop.w + px) * 4;
      next.color.set(slop.pixels.subarray(from, from + 3), i * 3);
    } else if (y >= groundAt(x)) {
      next.cell[i] = PACKED;
      next.color.set(beachColor(), i * 3);
    } else if (y >= wallTop && walls.some(wall => Math.abs(x - wall) < 2)) {
      next.cell[i] = WALL;
    }
  }
  return next;
}

function restore(fromRow, toRow) {
  const from = fromRow * W, to = toRow * W;
  cell.set(start.cell.subarray(from, to), from);
  isSlop.set(start.isSlop.subarray(from, to), from);
  color.set(start.color.subarray(from * 3, to * 3), from * 3);
}

// Turns the sand around a point into flying grains.
function loosen(cx, cy, radius, vx, vy) {
  for (let y = Math.max(0, cy - radius); y <= Math.min(H - 3, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(W - 1, cx + radius); x++) {
      const i = y * W + x;
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
      if (cell[i] !== LOOSE && cell[i] !== PACKED) continue;
      grains.push({ x, y, vx: vx * (.3 + random()) + random() - .5, vy: vy * (.3 + random()) - random(), slop: isSlop[i], color: color.slice(i * 3, i * 3 + 3), bounces: 0 });
      if (isSlop[i] && cell[i] === PACKED && y >= groundAt(x)) {
        isSlop[i] = 0; // the beach behind the picture
        color.set(beachColor(), i * 3);
      } else {
        cell[i] = AIR;
      }
      repair.hidden = false;
      fetchNext();
    }
  }
  needsSupport = true;
}

// Packed sand that is no longer connected to the ground turns loose.
function dropUnsupported() {
  const reached = new Uint8Array(W * H), queue = [];
  const visit = i => {
    if (cell[i] === PACKED && !reached[i]) { reached[i] = 1; queue.push(i); }
  };
  for (let x = 0; x < W; x++) visit((H - 1) * W + x);
  while (queue.length) {
    const i = queue.pop(), x = i % W;
    if (i >= W) visit(i - W);
    if (i < W * (H - 1)) visit(i + W);
    if (x > 0) visit(i - 1);
    if (x < W - 1) visit(i + 1);
  }
  for (let i = 0; i < cell.length; i++) if (cell[i] === PACKED && !reached[i]) cell[i] = LOOSE;
}

// Loose sand falls straight down, or slides diagonally if something is in the way.
function fall() {
  let moved = false;
  for (let y = H - 2; y >= 0; y--) {
    const fromLeft = random() < .5;
    for (let k = 0; k < W; k++) {
      const x = fromLeft ? k : W - 1 - k, i = y * W + x;
      if (cell[i] !== LOOSE) continue;
      let target = -1;
      if (cell[i + W] === AIR) {
        target = i + W;
      } else {
        const side = random() < .5 ? 1 : -1;
        for (const step of [side, -side]) {
          if (x + step < 0 || x + step >= W) continue;
          if (cell[i + step] === AIR && cell[i + W + step] === AIR) { target = i + W + step; break; }
        }
      }
      if (target < 0) continue;
      cell[target] = LOOSE;
      isSlop[target] = isSlop[i];
      color.copyWithin(target * 3, i * 3, i * 3 + 3);
      cell[i] = AIR;
      moved = true;
    }
  }
  return moved;
}

function moveGrains() {
  const flying = [];
  for (const grain of grains) {
    if (grain.rolling) {
      grain.x += grain.vx;
      if (pictureStandsAt(clamp(Math.round(grain.x), 0, W - 1))) flying.push(grain);
      else land(grain);
      continue;
    }
    grain.vy += .12;
    const nextX = grain.x + grain.vx, nextY = grain.y + grain.vy;
    // Nothing crosses a wall, not even over the top.
    if (walls.some(wall => (grain.x < wall) !== (nextX < wall))) {
      grain.vx *= -.4;
      flying.push(grain);
      continue;
    }
    const x = Math.round(nextX), y = Math.round(nextY);
    if (x < 0 || x >= W) continue;
    const i = y * W + x, hit = y < 0 ? AIR : y < H ? cell[i] : PACKED;
    // Grains fly in front of the picture and land at its foot.
    const inFront = y >= 0 && y < H && (hit === PACKED ? isSlop[i] : hit === LOOSE && pictureStandsAt(x));
    if (hit === AIR || inFront) {
      grain.x = nextX;
      grain.y = nextY;
      flying.push(grain);
    } else if (hit === WALL && grain.bounces++ < 40) {
      grain.vx *= -.4;
      flying.push(grain);
    } else if (hit !== WALL && pictureStandsAt(x)) {
      // At the foot of the picture, roll to the nearest side.
      Object.assign(grain, { rolling: true, x: nextX, y: groundAt(x) - 1, vx: (x < W / 2 ? -1 : 1) * (1.5 + random() * 2) });
      flying.push(grain);
    } else if (hit !== WALL) {
      land(grain);
    }
  }
  grains = flying;
}

// Whether the picture still touches the ground in this column.
function pictureStandsAt(x) {
  const i = (groundAt(x) - 1) * W + x;
  return cell[i] === PACKED && isSlop[i] === 1;
}

function land(grain) {
  const spot = findSpot(clamp(Math.round(grain.x), 0, W - 1), clamp(Math.round(grain.y), 0, H - 1));
  if (spot < 0) return;
  cell[spot] = LOOSE;
  isSlop[spot] = grain.slop;
  color.set(grain.color, spot * 3);
}

// The first free cell just above, or else on the nearest ground beside the picture.
// Never on the other side of a wall. Returns -1 if everything is full, then the grain is dropped.
function findSpot(x, y) {
  const min = x > walls[1] ? walls[1] + 2 : x > walls[0] ? walls[0] + 2 : 0;
  const max = x < walls[0] ? walls[0] - 2 : x < walls[1] ? walls[1] - 2 : W - 1;
  const freeAbove = (column, row, limit) => {
    if (column < min || column > max || pictureStandsAt(column)) return -1;
    for (let r = Math.min(row, H - 1); r >= 0 && r > row - limit; r--) {
      if (cell[r * W + column] === AIR) return r * W + column;
    }
    return -1;
  };
  let spot = freeAbove(x, y, 12);
  for (let step = 1; spot < 0 && step < W; step++) {
    const side = random() < .5 ? step : -step;
    for (const column of [x + side, x - side]) {
      if (spot < 0) spot = freeAbove(column, groundAt(column), 12 + step / 2);
    }
  }
  return spot;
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
    shot.vy = -1;
    shot.gravity = .09;
    hitWall(shot.wall);
  }
  shots = shots.filter(shot => shot.y < groundAt(clamp(shot.x, 0, W - 1)));
}

// The wall holds, but the shock blows holes into the nearest half of the picture.
function hitWall(wall) {
  shake[wall] = 1;
  const slop = [];
  for (let i = 0; i < cell.length; i++) {
    if (cell[i] === PACKED && isSlop[i] && (i % W > W / 2) === (wall === 1)) slop.push(i);
  }
  for (let k = 0; k < 5 && slop.length; k++) {
    const i = slop[Math.floor(random() * slop.length)];
    loosen(i % W, Math.floor(i / W), clamp(Math.round(W * .018), 4, 9), wall ? -1.5 : 1.5, -1.4);
  }
}

// Advances the beach by one frame and says whether anything is still moving.
function tick() {
  let busy = false;
  if (repairRow >= 0) {
    const from = Math.max(0, repairRow - 3);
    restore(from, repairRow + 1);
    repairRow = from - 1;
    busy = true;
  }
  moveShots();
  moveGrains();
  if (needsSupport) { dropUnsupported(); needsSupport = false; }
  if (repairRow < 0) for (let k = 0; k < 2; k++) busy = fall() || busy;
  shake = shake.map(v => v < .03 ? 0 : v * .86);
  return busy || grains.length > 0 || shots.length > 0 || shake.some(Boolean);
}

function wake() {
  if (reducedMotion) {
    for (let n = 0; n < 900 && tick(); n++);
    draw();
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

function draw() {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawSky();
  drawWalls();
  drawPicture();
  drawSand();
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
}

function drawWalls() {
  walls.forEach((wall, i) => {
    const thick = size * 5, top = wallTop * size, bottom = groundAt(wall) * size + 8;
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

// The sharp picture, cut out where its grains are still in place.
function drawPicture() {
  if (!slop) return;
  const { left, top, w, h, sharp, mask, maskImage, layer } = slop;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y + top) * W + x + left;
    maskImage.data[(y * w + x) * 4 + 3] = cell[i] === PACKED && isSlop[i] ? 255 : 0;
  }
  mask.getContext('2d').putImageData(maskImage, 0, 0);
  const ctx = layer.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(mask, 0, 0, layer.width, layer.height);
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(sharp, 0, 0);
  g.drawImage(layer, left * size, top * size, w * size, h * size);
}

function drawSand() {
  const data = image.data;
  const paint = (i, from, k, light) => {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = from[k + c] + light;
    data[i * 4 + 3] = 255;
  };
  for (let i = 0; i < cell.length; i++) {
    if (cell[i] !== LOOSE && (cell[i] !== PACKED || isSlop[i])) { data[i * 4 + 3] = 0; continue; }
    // Loose heaps catch the light on top.
    paint(i, color, i * 3, i >= W && cell[i - W] === AIR ? 14 : 0);
  }
  for (const grain of grains) {
    const x = Math.round(grain.x), y = Math.round(grain.y);
    if (x >= 0 && x < W && y >= 0 && y < H) paint(y * W + x, grain.color, 0, 20);
  }
  bufferCtx.putImageData(image, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(buffer, 0, 0, W * size, H * size);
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

// wall: 0 left, 1 right. Shots from inside start in the middle, others beyond the edge.
export function launch(shape, wall, fromInside = false) {
  if (!ready) return;
  const outward = fromInside ? 1 : -1, side = wall ? 1 : -1;
  const stop = walls[wall] - outward * side * 6;
  const x = fromInside ? W / 2 : wall ? W + 12 : -12;
  const frames = fromInside ? 45 : 26, vx = (stop - x) / frames;
  shots.push({
    shape, wall, x, y: H * .22, vx, vy: -.35, gravity: .7 / frames, stop,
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

// Clears the old picture and lets the next one grow from the bottom.
function regenerate() {
  setWaiting(false);
  if (nextPhoto.naturalWidth) {
    photo = nextPhoto;
    current = (current + 1) % PICTURES.length;
  } // otherwise it failed to load, and the current one comes back
  nextPhoto = null;
  repair.hidden = true;
  for (let i = 0; i < cell.length; i++) if (isSlop[i]) cell[i] = AIR;
  start = layOut();
  grains = [];
  repairRow = H - 1;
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
  const [dx, dy] = lastDig ? [x - lastDig[0], y - lastDig[1]] : [0, -1];
  loosen(x, y, clamp(Math.round(W * .017), 4, 8), clamp(dx * .4, -2.5, 2.5), clamp(dy * .4, -2.5, 2.5) - .6);
  lastDig = [x, y];
  wake();
}
// A touch may turn out to be a scroll, so it only digs once it moves sideways or ends as a tap.
let digging = false;
canvas.addEventListener('pointerdown', event => {
  if (!ready || !event.isPrimary || event.button !== 0) return;
  lastDig = null;
  digging = true;
  canvas.setPointerCapture(event.pointerId);
  if (event.pointerType !== 'touch') dig(event);
});
canvas.addEventListener('pointermove', event => {
  if (digging && event.isPrimary) dig(event);
});
canvas.addEventListener('pointerup', event => {
  if (digging && event.isPrimary && !lastDig) dig(event);
  if (event.isPrimary) digging = false;
});
canvas.addEventListener('pointercancel', event => {
  if (event.isPrimary) digging = false;
});

build();
for (const type of ['load', 'error']) photo.addEventListener(type, () => { ready = true; build(); });
photo.src = PICTURES[current];
addEventListener('resize', () => { if (canvas.clientWidth !== width) build(); });
