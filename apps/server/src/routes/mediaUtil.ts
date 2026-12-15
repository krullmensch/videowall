import { createReadStream, existsSync, statSync } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';

export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

export function decodePreview(input: unknown): { data: Buffer; mimeType: 'image/jpeg' | 'image/png' } | null {
  if (typeof input !== 'string') return null;
  let b64 = input;
  const m = /^data:image\/(jpeg|png);base64,/.exec(input);
  if (m) b64 = input.slice(m[0].length);
  b64 = b64.replace(/\s+/g, '');
  if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  if (Math.floor((b64.length * 3) / 4) > MAX_PREVIEW_BYTES + 2) return null;
  const data = Buffer.from(b64, 'base64');
  if (data.length === 0 || data.length > MAX_PREVIEW_BYTES) return null;
  if (data.length >= 4 && data[0] === 0x89 && data.subarray(1, 4).toString('latin1') === 'PNG') return { data, mimeType: 'image/png' };
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { data, mimeType: 'image/jpeg' };
  return null;
}

export function isWithinRenderWindow(now: Date, startHHMM: string, endHHMM: string): boolean {
  const parse = (v: string): number => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
  const start = parse(startHHMM);
  const end = parse(endHHMM);
  const current = now.getHours() * 60 + now.getMinutes();
  if (start === end) return true;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return null;
  return { start, end };
}

export function streamFileWithRange(
  resolved: string,
  mimeType: string,
  request: FastifyRequest,
  reply: FastifyReply,
  options?: { cacheControl?: string },
): FastifyReply {
  const notFound = (): FastifyReply => reply.code(404).send({ error: 'Datei nicht gefunden.' });
  if (!existsSync(resolved)) return notFound();
  const size = statSync(resolved).size;
  reply.header('Accept-Ranges', 'bytes').header('Content-Type', mimeType);
  if (options?.cacheControl) reply.header('Cache-Control', options.cacheControl);
  const rangeHeader = request.headers.range;
  if (rangeHeader) {
    const range = parseRange(rangeHeader, size);
    if (!range) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    return reply
      .code(206)
      .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
      .header('Content-Length', range.end - range.start + 1)
      .send(createReadStream(resolved, { start: range.start, end: range.end }));
  }
  return reply.code(200).header('Content-Length', size).send(createReadStream(resolved));
}

export function streamAsset(ctx: AppContext, assetId: string, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const notFound = (): FastifyReply => reply.code(404).send({ error: 'Datei nicht gefunden.' });
  const asset = ctx.beitraege.findAssetById(assetId);
  if (!asset) return notFound();
  let resolved: string;
  try { resolved = ctx.storage.resolveAssetPath(asset.pfad); } catch { return notFound(); }
  return streamFileWithRange(resolved, asset.mimeType, request, reply);
}
