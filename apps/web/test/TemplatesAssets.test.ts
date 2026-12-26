import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const dir = resolve(__dirname, '../public/templates');
const read = (name: string) => readFileSync(resolve(dir, name));

/** Decodes the RGBA, filter-0 PNGs the generator writes. */
function decodePng(buf: Buffer) {
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.toString('latin1', 12, 16)).toBe('IHDR');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  const idat: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const length = buf.readUInt32BE(at);
    if (buf.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4 + 1;
  expect(raw.length).toBe(stride * height);
  const pixel = (x: number, y: number) => {
    const at = y * stride + 1 + x * 4;
    return { r: raw[at], g: raw[at + 1], b: raw[at + 2], a: raw[at + 3] };
  };
  return { width, height, bitDepth, colorType, pixel };
}

/** Undoes PackBits for one scanline. */
function unpackBits(src: Buffer, width: number): Buffer {
  const out = Buffer.alloc(width);
  let at = 0;
  let to = 0;
  while (at < src.length) {
    const n = src.readInt8(at++);
    if (n >= 0) {
      src.copy(out, to, at, at + n + 1);
      at += n + 1;
      to += n + 1;
    } else if (n !== -128) {
      out.fill(src[at++], to, to + 1 - n);
      to += 1 - n;
    }
  }
  expect(to).toBe(width);
  return out;
}

/** Reads `planes` RLE planes whose row-length table comes first. */
function readPlanes(buf: Buffer, at: number, planes: number, width: number, height: number) {
  const lengths = Array.from({ length: planes * height }, (_, i) => buf.readUInt16BE(at + i * 2));
  let data = at + planes * height * 2;
  const result = Array.from({ length: planes }, () => Buffer.alloc(width * height));
  lengths.forEach((length, i) => {
    unpackBits(buf.subarray(data, data + length), width).copy(result[Math.floor(i / height)], (i % height) * width);
    data += length;
  });
  return { planes: result, end: data };
}

/** Walks every PSD section by its declared length. */
function parsePsd(buf: Buffer) {
  const header = {
    signature: buf.toString('latin1', 0, 4),
    version: buf.readUInt16BE(4),
    channels: buf.readUInt16BE(12),
    height: buf.readUInt32BE(14),
    width: buf.readUInt32BE(18),
    depth: buf.readUInt16BE(22),
    colorMode: buf.readUInt16BE(24),
  };
  let at = 26;
  at += 4 + buf.readUInt32BE(at);

  const resources = new Map<number, Buffer>();
  const resourcesEnd = at + 4 + buf.readUInt32BE(at);
  at += 4;
  while (at < resourcesEnd) {
    expect(buf.toString('latin1', at, at + 4)).toBe('8BIM');
    const id = buf.readUInt16BE(at + 4);
    const nameSize = (1 + buf[at + 6] + 1) & ~1;
    const sizeAt = at + 6 + nameSize;
    const size = buf.readUInt32BE(sizeAt);
    resources.set(id, buf.subarray(sizeAt + 4, sizeAt + 4 + size));
    at = sizeAt + 4 + size + (size % 2);
  }
  expect(at).toBe(resourcesEnd);

  const layerSectionEnd = at + 4 + buf.readUInt32BE(at);
  const layerInfoEnd = at + 8 + buf.readUInt32BE(at + 4);
  at += 8;
  const count = buf.readInt16BE(at);
  at += 2;
  const records = Array.from({ length: Math.abs(count) }, () => {
    const [top, left, bottom, right] = [0, 4, 8, 12].map((o) => buf.readInt32BE(at + o));
    const channelCount = buf.readUInt16BE(at + 16);
    at += 18;
    const channels = Array.from({ length: channelCount }, () => {
      const channel = { id: buf.readInt16BE(at), length: buf.readUInt32BE(at + 2) };
      at += 6;
      return channel;
    });
    expect(buf.toString('latin1', at, at + 8)).toBe('8BIMnorm');
    const extraEnd = at + 16 + buf.readUInt32BE(at + 12);
    let extra = at + 16;
    extra += 4 + buf.readUInt32BE(extra); // mask data
    extra += 4 + buf.readUInt32BE(extra); // blending ranges
    const name = buf.toString('latin1', extra + 1, extra + 1 + buf[extra]);
    at = extraEnd;
    return { name, top, left, bottom, right, channels };
  });
  const layers = records.map((record) => {
    const width = record.right - record.left;
    const height = record.bottom - record.top;
    const planes = new Map<number, Buffer>();
    for (const channel of record.channels) {
      expect(buf.readUInt16BE(at)).toBe(1); // RLE
      const decoded = readPlanes(buf, at + 2, 1, width, height);
      expect(decoded.end).toBe(at + channel.length);
      planes.set(channel.id, decoded.planes[0]);
      at = decoded.end;
    }
    return { ...record, width, height, planes };
  });
  expect(layerInfoEnd - at).toBeGreaterThanOrEqual(0);
  expect(layerInfoEnd - at).toBeLessThan(4);

  at = layerSectionEnd;
  expect(buf.readUInt16BE(at)).toBe(1);
  const composite = readPlanes(buf, at + 2, header.channels, header.width, header.height);
  expect(composite.end).toBe(buf.length);
  return { header, resources, layers, composite: composite.planes };
}

describe('videowand-3438x1920-overlay.png', () => {
  let png: ReturnType<typeof decodePng>;
  let size = 0;
  beforeAll(() => {
    const buf = read('videowand-3438x1920-overlay.png');
    size = buf.length;
    png = decodePng(buf);
  });

  it('is a compact 3438×1920 RGBA PNG', () => {
    expect([png.width, png.height, png.bitDepth, png.colorType]).toEqual([3438, 1920, 8, 6]);
    expect(size).toBeGreaterThan(5 * 1024);
    expect(size).toBeLessThan(500 * 1024);
  });

  it('leaves the monitor interiors fully transparent', () => {
    for (const x of [540, 1718, 2898]) expect(png.pixel(x, 960).a).toBe(0);
  });

  it('paints translucent red bezel strips exactly at 1080–1178 and 2259–2357', () => {
    for (const x of [1080, 1129, 1178, 2259, 2308, 2357]) {
      const { r, g, a } = png.pixel(x, 960);
      expect(a, `alpha at x=${x}`).toBeGreaterThan(0);
      expect(a, `alpha at x=${x}`).toBeLessThan(255);
      expect(r).toBeGreaterThan(g);
    }
  });

  it('draws opaque monitor borders right next to the strips', () => {
    for (const x of [0, 1079, 1179, 2258, 2358, 3437]) {
      const { g, a } = png.pixel(x, 960);
      expect(a, `alpha at x=${x}`).toBe(255);
      expect(g).toBeGreaterThan(200);
    }
  });

  it('marks the 5 % title-safe margin and labels monitors and strips', () => {
    const hasInk = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (png.pixel(x, y).a === 255) return true;
      return false;
    };
    expect(hasInk(54, 400, 56, 560)).toBe(true); // dashed safe line, left
    expect(hasInk(200, 96, 360, 98)).toBe(true); // dashed safe line, top
    for (const left of [0, 1179, 2358]) expect(hasInk(left + 300, 130, left + 780, 200)).toBe(true);
    for (const left of [1080, 2259]) expect(hasInk(left + 20, 400, left + 80, 1520)).toBe(true);
  });
});

describe('strip labels', () => {
  it('read bottom-up: „STEG (99 PX)“ below, „KEIN WICHTIGER INHALT“ above', () => {
    const png = decodePng(read('videowand-3438x1920-overlay.png'));
    const inkHeight = (left: number, y0: number, y1: number) => {
      const rows: number[] = [];
      for (let y = y0; y < y1; y++) {
        for (let x = left; x < left + 99; x++) {
          const { g, a } = png.pixel(x, y);
          if (a === 255 && g === 255) {
            rows.push(y);
            break;
          }
        }
      }
      return rows[rows.length - 1] - rows[0];
    };
    // The longer text is the second one in reading order, so it sits on top.
    for (const left of [1080, 2259]) expect(inkHeight(left, 960, 1920)).toBeLessThan(inkHeight(left, 0, 960));
  });
});

describe('videowand-einzelmonitor-1080x1920.png', () => {
  it('is a transparent 1080×1920 RGBA PNG with border and safe margin', () => {
    const png = decodePng(read('videowand-einzelmonitor-1080x1920.png'));
    expect([png.width, png.height, png.colorType]).toEqual([1080, 1920, 6]);
    expect(png.pixel(540, 960).a).toBe(0);
    expect(png.pixel(0, 960).a).toBe(255);
    expect(png.pixel(1079, 960).a).toBe(255);
  });
});

describe('videowand-3438x1920-vorlage.svg', () => {
  let svg = '';
  beforeAll(() => {
    svg = read('videowand-3438x1920-vorlage.svg').toString('utf8');
  });

  it('is well-formed with named layer groups', () => {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 3438 1920');
    for (const id of ['Monitor_1', 'Monitor_2', 'Monitor_3', 'Stege_99px', 'Safe_Zones']) {
      expect(doc.querySelector(`g[id="${id}"]`), id).not.toBeNull();
    }
    const strips = [...doc.querySelectorAll('g[id="Stege_99px"] > rect')];
    expect(strips.map((r) => [r.getAttribute('x'), r.getAttribute('width')])).toEqual([
      ['1080', '99'],
      ['2259', '99'],
    ]);
  });

  it('never mentions Canva', () => {
    expect(svg).not.toMatch(/canva/i);
  });
});

describe('videowand-3438x1920-vorlage.psd', () => {
  let psd: ReturnType<typeof parsePsd>;
  beforeAll(() => {
    psd = parsePsd(read('videowand-3438x1920-vorlage.psd'));
  });

  it('is an 8-bit RGB PSD v1 of 3438×1920', () => {
    expect(psd.header).toEqual({
      signature: '8BPS',
      version: 1,
      channels: 3,
      height: 1920,
      width: 3438,
      depth: 8,
      colorMode: 3,
    });
  });

  it('carries four vertical Photoshop guides (resource 0x0408)', () => {
    const block = psd.resources.get(0x0408);
    expect(block).toBeDefined();
    expect(block!.readUInt32BE(0)).toBe(1);
    expect(block!.readUInt32BE(12)).toBe(4);
    const guides = [0, 1, 2, 3].map((i) => [block!.readUInt32BE(16 + i * 5), block![20 + i * 5]]);
    expect(guides).toEqual([1080, 1179, 2259, 2358].map((x) => [x * 32, 0]));
    expect(block!.length).toBe(36);
  });

  it('has named full-size layers, bottom first', () => {
    expect(psd.layers.map((l) => l.name)).toEqual(['Hintergrund', 'Monitor_Rahmen', 'Stege_99px']);
    for (const layer of psd.layers) {
      expect([layer.width, layer.height]).toEqual([3438, 1920]);
      expect([...layer.planes.keys()]).toEqual([-1, 0, 1, 2]);
    }
  });

  it('keeps the strips on their own layer and shows them in the composite', () => {
    const row = 960 * 3438;
    const [background, frames, strips] = psd.layers.map((l) => l.planes.get(-1)!);
    expect(background[row + 540]).toBe(255);
    expect(frames[row + 540]).toBe(0);
    expect(frames[row]).toBe(255);
    expect([1079, 1080, 1178, 1179].map((x) => strips[row + x] > 0)).toEqual([false, true, true, false]);
    const rgb = (x: number) => psd.composite.map((plane) => plane[row + x]);
    expect(rgb(540)).toEqual([9, 9, 11]);
    expect(rgb(1129)[0]).toBeGreaterThan(rgb(1129)[1] + 20);
  });
});
