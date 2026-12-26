#!/usr/bin/env node
// Writes the static videowall templates into apps/web/public/templates/.
// Run once after a change: node scripts/generate-templates.mjs
// The wall geometry is fixed (bezelPx = 99). No dependencies, deterministic output.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const MONITOR_W = 1080;
const HEIGHT = 1920;
const BEZEL = 99;
const WALL_W = 3 * MONITOR_W + 2 * BEZEL; // 3438
const MONITORS = [0, 1, 2].map((i) => i * (MONITOR_W + BEZEL)); // 0, 1179, 2358
const STRIPS = [0, 1].map((i) => MONITOR_W + i * (MONITOR_W + BEZEL)); // 1080, 2259
const GUIDES = [1080, 1179, 2259, 2358];
const SAFE_X = Math.round(MONITOR_W * 0.05); // 54
const SAFE_Y = Math.round(HEIGHT * 0.05); // 96

const WHITE = [255, 255, 255, 255];
const CYAN = [0, 220, 255, 255];
const STRIP_FILL = [235, 40, 50, 80];
const STRIP_HATCH = [235, 40, 50, 160];
const BACKGROUND = [9, 9, 11, 255];

// --- raster -------------------------------------------------------------------------------------

/** 5×7 glyphs, one string per row. */
const FONT = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '##..#', '#.#.#', '#..##', '#..##', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  ':': ['.....', '..#..', '..#..', '.....', '..#..', '..#..', '.....'],
  '×': ['.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '.....'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
};

function createImage(width, height) {
  return { width, height, data: Buffer.alloc(width * height * 4) };
}

function fillRect(image, x, y, width, height, color) {
  const x1 = Math.min(image.width, x + width);
  const y1 = Math.min(image.height, y + height);
  for (let row = Math.max(0, y); row < y1; row++) {
    for (let col = Math.max(0, x); col < x1; col++) image.data.set(color, (row * image.width + col) * 4);
  }
}

const textWidth = (text, scale) => (text.length * 6 - 1) * scale;

/** Draws `text` centred on (cx, cy); `vertical` reads from bottom to top. */
function drawText(image, text, cx, cy, scale, color, { vertical = false } = {}) {
  const length = textWidth(text, scale);
  const height = 7 * scale;
  [...text].forEach((char, i) => {
    const glyph = FONT[char];
    if (!glyph) throw new Error(`Missing glyph: ${char}`);
    glyph.forEach((line, gy) => {
      [...line].forEach((dot, gx) => {
        if (dot !== '#') return;
        const along = (i * 6 + gx) * scale;
        const across = gy * scale;
        if (vertical) {
          fillRect(image, Math.round(cx - height / 2) + across, Math.round(cy + length / 2) - along - scale, scale, scale, color);
        } else {
          fillRect(image, Math.round(cx - length / 2) + along, Math.round(cy - height / 2) + across, scale, scale, color);
        }
      });
    });
  });
}

function outline(image, x, y, width, height, thickness, color) {
  fillRect(image, x, y, width, thickness, color);
  fillRect(image, x, y + height - thickness, width, thickness, color);
  fillRect(image, x, y, thickness, height, color);
  fillRect(image, x + width - thickness, y, thickness, height, color);
}

function dashedOutline(image, x, y, width, height, color) {
  const thickness = 2;
  const dash = 24;
  const step = 40;
  for (let at = 0; at < width; at += step) {
    const run = Math.min(dash, width - at);
    fillRect(image, x + at, y, run, thickness, color);
    fillRect(image, x + at, y + height - thickness, run, thickness, color);
  }
  for (let at = 0; at < height; at += step) {
    const run = Math.min(dash, height - at);
    fillRect(image, x, y + at, thickness, run, color);
    fillRect(image, x + width - thickness, y + at, thickness, run, color);
  }
}

function drawMonitor(image, left) {
  outline(image, left, 0, MONITOR_W, HEIGHT, 4, WHITE);
  dashedOutline(image, left + SAFE_X, SAFE_Y, MONITOR_W - 2 * SAFE_X, HEIGHT - 2 * SAFE_Y, CYAN);
}

function drawFrames(image) {
  MONITORS.forEach((left, i) => {
    drawMonitor(image, left);
    drawText(image, `MONITOR ${i + 1}`, left + MONITOR_W / 2, 161, 6, WHITE);
    drawText(image, '1080 × 1920', left + MONITOR_W / 2, 224, 4, WHITE);
  });
}

function drawStrips(image) {
  for (const left of STRIPS) {
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = left; x < left + BEZEL; x++) {
        image.data.set((x + y) % 32 < 10 ? STRIP_HATCH : STRIP_FILL, (y * image.width + x) * 4);
      }
    }
    // The labels leave the middle of the strip free; rotated text reads bottom-up, so the first one sits below.
    drawText(image, 'STEG (99 PX)', left + BEZEL / 2, 1440, 5, WHITE, { vertical: true });
    drawText(image, 'KEIN WICHTIGER INHALT', left + BEZEL / 2, 480, 5, WHITE, { vertical: true });
  }
}

/** Source-over onto an opaque image. */
function blendOnto(target, source) {
  for (let i = 0; i < target.data.length; i += 4) {
    const alpha = source.data[i + 3] / 255;
    if (alpha === 0) continue;
    for (let c = 0; c < 3; c++) {
      target.data[i + c] = Math.round(source.data[i + c] * alpha + target.data[i + c] * (1 - alpha));
    }
  }
}

// --- PNG ----------------------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const u8 = (v) => Buffer.from([v]);
const u16 = (v) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v);
  return b;
};
const i16 = (v) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(v);
  return b;
};
const u32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
};
const ascii = (s) => Buffer.from(s, 'latin1');
const sized = (body) => Buffer.concat([u32(body.length), body]);

function pngChunk(type, data) {
  const body = Buffer.concat([ascii(type), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
}

function encodePng({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height); // filter byte 0 per scanline
  for (let y = 0; y < height; y++) data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 6, 0, 0, 0])])),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- PSD ----------------------------------------------------------------------------------------
// https://www.adobe.com/devnet-apps/photoshop/fileformatashtml/

function packBits(row) {
  const out = [];
  const n = row.length;
  const runAt = (i) => {
    let run = 1;
    while (run < 128 && i + run < n && row[i + run] === row[i]) run++;
    return run;
  };
  for (let i = 0; i < n; ) {
    const run = runAt(i);
    if (run >= 3) {
      out.push(257 - run, row[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < n && i - start < 128 && runAt(i) < 3) i++;
    out.push(i - start - 1, ...row.subarray(start, i));
  }
  return Buffer.from(out);
}

/** RLE rows of one channel (offset 0 = R … 3 = A). */
function encodeChannel(image, offset) {
  const row = Buffer.alloc(image.width);
  const rows = [];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) row[x] = image.data[(y * image.width + x) * 4 + offset];
    rows.push(packBits(row));
  }
  return { counts: Buffer.concat(rows.map((r) => u16(r.length))), data: Buffer.concat(rows) };
}

function guideResource() {
  const body = Buffer.concat([
    u32(1), // version
    u32(576), // grid cycle horizontal
    u32(576), // grid cycle vertical
    u32(GUIDES.length),
    ...GUIDES.map((x) => Buffer.concat([u32(x * 32), u8(0)])), // 0 = vertical
  ]);
  return Buffer.concat([ascii('8BIM'), u16(0x0408), u16(0), sized(body)]);
}

function pascalName(name) {
  const out = Buffer.alloc(Math.ceil((name.length + 1) / 4) * 4);
  out[0] = name.length;
  out.write(name, 1, 'latin1');
  return out;
}

const CHANNELS = [
  [-1, 3],
  [0, 0],
  [1, 1],
  [2, 2],
];

function encodeLayer({ name, image }) {
  const channels = CHANNELS.map(([id, offset]) => {
    const { counts, data } = encodeChannel(image, offset);
    return { id, data: Buffer.concat([u16(1), counts, data]) };
  });
  const record = Buffer.concat([
    u32(0),
    u32(0),
    u32(image.height),
    u32(image.width),
    u16(channels.length),
    ...channels.map(({ id, data }) => Buffer.concat([i16(id), u32(data.length)])),
    ascii('8BIMnorm'),
    Buffer.from([255, 0, 0, 0]), // opacity, clipping, flags (visible), filler
    sized(Buffer.concat([u32(0), u32(0), pascalName(name)])), // no mask, no blending ranges
  ]);
  return { record, data: Buffer.concat(channels.map((c) => c.data)) };
}

/** `layers` are ordered bottom to top; `composite` is the flattened, opaque preview. */
function encodePsd(layers, composite) {
  const encoded = layers.map(encodeLayer);
  let layerInfo = Buffer.concat([u16(layers.length), ...encoded.map((l) => l.record), ...encoded.map((l) => l.data)]);
  if (layerInfo.length % 2) layerInfo = Buffer.concat([layerInfo, u8(0)]);
  const planes = [0, 1, 2].map((offset) => encodeChannel(composite, offset));
  return Buffer.concat([
    ascii('8BPS'),
    u16(1),
    Buffer.alloc(6),
    u16(3), // channels of the composite
    u32(composite.height),
    u32(composite.width),
    u16(8),
    u16(3), // RGB
    u32(0), // colour mode data
    sized(guideResource()),
    sized(Buffer.concat([sized(layerInfo), u32(0)])),
    u16(1),
    ...planes.map((p) => p.counts),
    ...planes.map((p) => p.data),
  ]);
}

// --- SVG ----------------------------------------------------------------------------------------

function hatchPath(left) {
  const segments = [];
  for (let c = left; c < left + BEZEL + HEIGHT; c += 48) {
    // Line x + y = c, clipped to the strip.
    const x0 = Math.max(left, c - HEIGHT);
    const x1 = Math.min(left + BEZEL, c);
    if (x1 > x0) segments.push(`M${x0} ${c - x0}L${x1} ${c - x1}`);
  }
  return segments.join('');
}

function buildSvg() {
  const font = 'font-family="Arial, Helvetica, sans-serif" text-anchor="middle"';
  const monitors = MONITORS.map((left, i) => {
    const cx = left + MONITOR_W / 2;
    return `  <g id="Monitor_${i + 1}">
    <rect x="${left + 2}" y="2" width="${MONITOR_W - 4}" height="${HEIGHT - 4}" fill="none" stroke="#ffffff" stroke-width="4"/>
    <text x="${cx}" y="180" ${font} font-size="48" fill="#ffffff">Monitor ${i + 1} (1080×1920)</text>
  </g>`;
  });
  const safeZones = MONITORS.map(
    (left) =>
      `    <rect x="${left + SAFE_X}" y="${SAFE_Y}" width="${MONITOR_W - 2 * SAFE_X}" height="${HEIGHT - 2 * SAFE_Y}" fill="none" stroke="#00dcff" stroke-width="2" stroke-dasharray="24 16"/>`,
  );
  const stripRects = STRIPS.map(
    (left) => `    <rect x="${left}" y="0" width="${BEZEL}" height="${HEIGHT}" fill="#eb2832" fill-opacity="0.35"/>`,
  );
  const stripDetails = STRIPS.map((left) => {
    const cx = left + BEZEL / 2;
    return `    <path d="${hatchPath(left)}" stroke="#eb2832" stroke-opacity="0.7" stroke-width="6" fill="none"/>
    <text transform="translate(${cx + 12} ${HEIGHT / 2}) rotate(-90)" ${font} font-size="34" fill="#ffffff">Steg 99 px - kein wichtiger Inhalt</text>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WALL_W}" height="${HEIGHT}" viewBox="0 0 ${WALL_W} ${HEIGHT}">
  <g id="Hintergrund">
    <rect x="0" y="0" width="${WALL_W}" height="${HEIGHT}" fill="#09090b"/>
  </g>
${monitors.join('\n')}
  <g id="Stege_99px">
${stripRects.join('\n')}
${stripDetails.join('\n')}
  </g>
  <g id="Safe_Zones">
${safeZones.join('\n')}
  </g>
</svg>
`;
}

// --- files --------------------------------------------------------------------------------------

const outDir = fileURLToPath(new URL('../apps/web/public/templates/', import.meta.url));
mkdirSync(outDir, { recursive: true });

function write(name, content) {
  writeFileSync(join(outDir, name), content);
  console.log(`${name}: ${Buffer.byteLength(content)} bytes`);
}

const frames = createImage(WALL_W, HEIGHT);
drawFrames(frames);
const strips = createImage(WALL_W, HEIGHT);
drawStrips(strips);

// Frames and strips never overlap, so one image can hold both.
const overlay = createImage(WALL_W, HEIGHT);
drawFrames(overlay);
drawStrips(overlay);
write('videowand-3438x1920-overlay.png', encodePng(overlay));

const single = createImage(MONITOR_W, HEIGHT);
drawMonitor(single, 0);
drawText(single, '1080 × 1920', MONITOR_W / 2, 161, 6, WHITE);
drawText(single, '9:16', MONITOR_W / 2, 224, 4, WHITE);
write('videowand-einzelmonitor-1080x1920.png', encodePng(single));

write('videowand-3438x1920-vorlage.svg', buildSvg());

const background = createImage(WALL_W, HEIGHT);
fillRect(background, 0, 0, WALL_W, HEIGHT, BACKGROUND);
const composite = createImage(WALL_W, HEIGHT);
background.data.copy(composite.data);
blendOnto(composite, frames);
blendOnto(composite, strips);
write(
  'videowand-3438x1920-vorlage.psd',
  encodePsd(
    [
      { name: 'Hintergrund', image: background },
      { name: 'Monitor_Rahmen', image: frames },
      { name: 'Stege_99px', image: strips },
    ],
    composite,
  ),
);
