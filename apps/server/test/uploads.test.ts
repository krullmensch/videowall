import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

describe('tus uploads', () => {
  let t: T;
  let base: string;
  beforeEach(async () => {
    t = await createTestApp();
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterEach(async () => { await t.cleanup(); });

  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const draft = () => t.app.ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' }).id;

  async function create(beitragId: string, filename: string, length: number) {
    return fetch(`${base}/api/uploads`, {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(length),
        'Upload-Metadata': `beitragId ${b64(beitragId)},filename ${b64(filename)}`,
      },
    });
  }
  async function patch(url: string, offset: number, body: Buffer) {
    return fetch(url, {
      method: 'PATCH',
      headers: { 'Tus-Resumable': '1.0.0', 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
      body: new Uint8Array(body),
    });
  }
  const location = (res: Response) => new URL(res.headers.get('location')!, base).toString();

  it('uploads an MP4 in two chunks', async () => {
    const mp4 = join(t.tempDir, 'in.mp4');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1', '-r', '30', '-pix_fmt', 'yuv420p', mp4], { stdio: 'ignore' });
    const buf = readFileSync(mp4);
    const id = draft();
    const created = await create(id, 'clip.mp4', buf.length);
    expect(created.status).toBe(201);
    const url = location(created);
    const half = Math.floor(buf.length / 2);
    const r1 = await patch(url, 0, buf.subarray(0, half));
    expect(r1.status).toBe(204);
    const r2 = await patch(url, half, buf.subarray(half));
    expect(r2.status).toBe(204);
    const assetId = r2.headers.get('x-asset-id');
    expect(assetId).toBeTruthy();
    const detail = (await t.app.inject({ url: `/api/beitraege/${id}` })).json();
    expect(detail.assets).toHaveLength(1);
    const a = detail.assets[0];
    expect(a).toMatchObject({ id: assetId, typ: 'video', breite: 320, hoehe: 240, mimeType: 'video/mp4' });
    expect(a.dauer).toBeGreaterThan(0.9);
    expect(a.dauer).toBeLessThan(1.2);
    const ranged = await fetch(`${base}/api/assets/${assetId}/file`, { headers: { Range: 'bytes=0-15' } });
    expect(ranged.status).toBe(206);
    expect(Buffer.from(await ranged.arrayBuffer()).equals(buf.subarray(0, 16))).toBe(true);    const status = await fetch(`${base}/api/assets/${assetId}/preview/status`);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ status: 'direct' });
    expect((await fetch(`${base}/api/assets/missing/preview/status`)).status).toBe(404);
  });

  it('uploads a PNG as bild', async () => {
    const png = join(t.tempDir, 'in.png');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x48:d=1', '-frames:v', '1', png], { stdio: 'ignore' });
    const buf = readFileSync(png);
    const id = draft();
    const created = await create(id, 'bild.png', buf.length);
    const res = await patch(location(created), 0, buf);
    expect(res.status).toBe(204);
    const a = t.app.ctx.beitraege.findById(id)!.assets[0];
    expect(a).toMatchObject({ typ: 'bild', breite: 64, hoehe: 48, mimeType: 'image/png' });
    expect(a.dauer ?? undefined).toBeUndefined();
  });

  it('rejects non-media with 422 and cleans up', async () => {
    const buf = Buffer.from('kein Video');
    const id = draft();
    const created = await create(id, 'x.mp4', buf.length);
    const res = await patch(location(created), 0, buf);
    expect(res.status).toBe(422);
    expect(t.app.ctx.beitraege.findById(id)!.assets).toHaveLength(0);
    expect(readdirSync(t.app.ctx.storage.uploadsDir)).toEqual([]);
  });

  it('rejects upload creation for non-editable beitrag', async () => {
    const id = draft();
    for (const status of ['eingereicht', 'freigegeben'] as const) {
      t.app.ctx.beitraege.setStatus(id, status);
      expect((await create(id, 'a.mp4', 10)).status, status).toBe(409);
    }
  });

  it('discards an upload that finishes after the beitrag was submitted', async () => {
    const png = join(t.tempDir, 'late.png');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x48:d=1', '-frames:v', '1', png], { stdio: 'ignore' });
    const buf = readFileSync(png);
    const id = draft();
    const created = await create(id, 'late.png', buf.length);
    expect(created.status).toBe(201);
    t.app.ctx.beitraege.setStatus(id, 'eingereicht');
    expect((await patch(location(created), 0, buf)).status).toBe(409);
    expect(t.app.ctx.beitraege.findById(id)!.assets).toHaveLength(0);
    expect(readdirSync(t.app.ctx.storage.uploadsDir)).toEqual([]);
  });

  it('uses X-Forwarded-Proto and X-Forwarded-Host for Location behind proxy', async () => {
    const id = draft();
    const res = await fetch(`${base}/api/uploads`, {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': '10',
        'Upload-Metadata': `beitragId ${b64(id)},filename ${b64('a.mp4')}`,
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'wall.example.org',
      },
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toMatch(/^https:\/\/wall\.example\.org\/api\/uploads\//);
  });

  it('generates an H.264 MP4 preview and JPEG poster for HEVC .mov while keeping original intact', async () => {
    const mov = join(t.tempDir, 'screen.mov');
    execFileSync(
      'ffmpeg',
      ['-y', '-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=0.5', '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', mov],
      { stdio: 'ignore' },
    );
    const buf = readFileSync(mov);
    const id = draft();
    const created = await create(id, 'screen.mov', buf.length);
    expect(created.status).toBe(201);
    const res = await patch(location(created), 0, buf);
    expect(res.status).toBe(204);
    const assetId = res.headers.get('x-asset-id');
    expect(assetId).toBeTruthy();

    const origRes = await fetch(`${base}/api/assets/${assetId}/file`);
    expect(origRes.status).toBe(200);
    expect(origRes.headers.get('content-type')).toBe('video/quicktime');
    expect(Buffer.from(await origRes.arrayBuffer()).equals(buf)).toBe(true);

    const posterRes = await fetch(`${base}/api/assets/${assetId}/poster`);
    expect(posterRes.status).toBe(200);
    expect(posterRes.headers.get('content-type')).toBe('image/jpeg');
    const posterBuf = Buffer.from(await posterRes.arrayBuffer());
    expect(posterBuf[0]).toBe(0xff);
    expect(posterBuf[1]).toBe(0xd8);
    expect(posterBuf[2]).toBe(0xff);

    let statusBody: { status: string; progress?: number } = { status: 'processing' };
    for (let i = 0; i < 40 && statusBody.status === 'processing'; i++) {
      const sres = await fetch(`${base}/api/assets/${assetId}/preview/status`);
      expect(sres.status).toBe(200);
      statusBody = (await sres.json()) as typeof statusBody;
      if (statusBody.status === 'processing') {
        if (statusBody.progress !== undefined) {
          expect(statusBody.progress).toBeGreaterThanOrEqual(0);
          expect(statusBody.progress).toBeLessThanOrEqual(99);
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    expect(statusBody).toEqual({ status: 'ready' });

    let previewRes: Response | null = null;
    for (let i = 0; i < 40; i++) {
      previewRes = await fetch(`${base}/api/assets/${assetId}/preview`);
      if (previewRes.status === 200) break;
      expect(previewRes.status).toBe(202);
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(previewRes?.status).toBe(200);
    expect(previewRes?.headers.get('content-type')).toBe('video/mp4');

    const proxyOut = join(t.tempDir, 'out.mp4');
    writeFileSync(proxyOut, Buffer.from(await previewRes!.arrayBuffer()));
    const probeJson = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_name,pix_fmt', '-of', 'json', proxyOut],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(probeJson) as { streams: Array<{ codec_name: string; pix_fmt: string }> };
    expect(parsed.streams[0]).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p' });

    const assetRecord = t.app.ctx.beitraege.findAssetById(assetId!)!;
    const proxyPath = t.app.ctx.storage.videoPreviewPath(assetId!);
    const posterPath = t.app.ctx.storage.videoPosterPath(assetId!);
    expect(existsSync(assetRecord.pfad)).toBe(true);
    expect(existsSync(proxyPath)).toBe(true);
    expect(existsSync(posterPath)).toBe(true);

    const delRes = await fetch(`${base}/api/beitraege/${id}/assets/${assetId}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(existsSync(assetRecord.pfad)).toBe(false);
    expect(existsSync(proxyPath)).toBe(false);
    expect(existsSync(posterPath)).toBe(false);
  });
});
