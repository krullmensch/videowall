import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFullWallClip } from '@videowand/shared';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

const webDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
const hasDist = existsSync(join(webDist, 'index.html'));
if (!hasDist) console.warn(`E2E: ${webDist} fehlt - bitte zuerst "pnpm --filter @videowand/web build" ausführen.`);

type T = Awaited<ReturnType<typeof createTestApp>>;
const device = { authorization: `Bearer ${TEST_DEVICE_TOKEN}` };
const b64 = (s: string) => Buffer.from(s).toString('base64');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake')]);

describe('end-to-end flow', () => {
  let t: T;
  let base: string;
  beforeAll(async () => {
    t = await createTestApp({ staticDir: hasDist ? webDist : undefined });
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterAll(async () => { await t.cleanup(); });

  it.skipIf(!hasDist)('1. serves index.html for / and /admin, assets, JSON 404 for unknown API', async () => {
    const index = readFileSync(join(webDist, 'index.html'), 'utf8');
    for (const url of ['/', '/admin', '/status/abc']) {
      const res = await t.app.inject({ url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.body).toBe(index);
    }
    const asset = /src="(\/assets\/[^"]+\.js)"/.exec(index)![1];
    const js = await t.app.inject({ url: asset });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('javascript');
    const api = await t.app.inject({ url: '/api/gibt-es-nicht' });
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toContain('application/json');
    expect((await t.app.inject({ url: '/api/health' })).json()).toEqual({ ok: true });
  });

  it('2-8. upload, approval, render, queue, play-now and heartbeat', async () => {
    // 2. Uploader: draft, tus upload, full-wall clip, submit
    const created = await t.app.inject({ method: 'POST', url: '/api/beitraege', payload: { titel: 'E2E', einreicherName: 'Tester' } });
    expect(created.statusCode).toBe(201);
    const id: string = created.json().beitrag.id;

    const mp4 = join(t.tempDir, 'in.mp4');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=1', '-r', '30', '-pix_fmt', 'yuv420p', mp4], { stdio: 'ignore' });
    const buf = readFileSync(mp4);
    const tusCreate = await fetch(`${base}/api/uploads`, {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(buf.length),
        'Upload-Metadata': `beitragId ${b64(id)},filename ${b64('clip.mp4')}`,
      },
    });
    expect(tusCreate.status).toBe(201);
    const tusPatch = await fetch(new URL(tusCreate.headers.get('location')!, base), {
      method: 'PATCH',
      headers: { 'Tus-Resumable': '1.0.0', 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream' },
      body: new Uint8Array(buf),
    });
    expect(tusPatch.status).toBe(204);
    const assetId = tusPatch.headers.get('x-asset-id')!;
    expect(assetId).toBeTruthy();

    const assets = (await t.app.inject({ url: `/api/beitraege/${id}` })).json().assets;
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ typ: 'video', breite: 320, hoehe: 240 });
    const timeline = { version: 1, clips: [createFullWallClip(assets[0])] };
    const patched = await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline } });
    expect(patched.statusCode).toBe(200);
    const submitted = await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/einreichen` });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().beitrag.status).toBe('eingereicht');

    // 3. Admin sees it in the inbox and approves
    const cookie = await t.loginAdmin();
    const admin = { cookie };
    const dash1 = (await t.app.inject({ url: '/api/admin/dashboard', headers: admin })).json();
    expect(dash1.eingang.map((e: { beitrag: { id: string } }) => e.beitrag.id)).toContain(id);
    const approved = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${id}/freigeben`, headers: admin });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().beitrag).toMatchObject({ status: 'freigegeben', renderStatus: 'geplant' });

    // 4. Uploader can no longer change it
    const late = await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { titel: 'Neu' } });
    expect(late.statusCode).toBe(409);

    // 5. Admin: render now; worker fetches job, downloads original, reports done
    const now = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${id}/sofort-rendern`, headers: admin });
    expect(now.statusCode).toBe(200);
    const job = await t.app.inject({ url: '/api/device/render-jobs/next', headers: device });
    expect(job.statusCode).toBe(200);
    expect(job.json().job).toMatchObject({ beitragId: id });
    const jobAsset = job.json().job.assets[0];
    const download = await t.app.inject({ url: `/api/device/assets/${jobAsset.id}`, headers: device });
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.equals(buf)).toBe(true);
    const revisionBefore = (await t.app.inject({ url: '/api/device/playlist', headers: device })).json().revision;
    const done = await t.app.inject({
      method: 'POST', url: `/api/device/render-jobs/${id}/status`, headers: device,
      payload: { status: 'fertig', dauer: 1, vorschauBildBase64: `data:image/png;base64,${PNG.toString('base64')}` },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().beitrag).toMatchObject({ renderStatus: 'fertig', sofortRendern: false });

    // 6. Automatically in queue and playlist
    const dash2 = (await t.app.inject({ url: '/api/admin/dashboard', headers: admin })).json();
    expect(dash2.queue.map((q: { beitrag: { id: string } }) => q.beitrag.id)).toEqual([id]);
    const playlist = (await t.app.inject({ url: '/api/device/playlist', headers: device })).json();
    expect(playlist.items).toEqual([id]);
    expect(playlist.revision).toBeGreaterThan(revisionBefore);

    // 7. Play now
    const play = await t.app.inject({ method: 'POST', url: '/api/admin/queue/play-now', headers: admin, payload: { beitragId: id } });
    expect(play.statusCode).toBe(200);
    const playlist2 = (await t.app.inject({ url: '/api/device/playlist', headers: device })).json();
    expect(playlist2.playNow).toBe(id);
    expect(playlist2.revision).toBeGreaterThan(playlist.revision);

    // 8. Heartbeat shows up as "Jetzt läuft"
    const hb = await t.app.inject({
      method: 'POST', url: '/api/device/heartbeat', headers: device,
      payload: { currentBeitragId: id, positionSeconds: 0.5, ndiActive: true, diskUsedBytes: 1, diskFreeBytes: 2 },
    });
    expect(hb.statusCode).toBe(200);
    const dash3 = (await t.app.inject({ url: '/api/admin/dashboard', headers: admin })).json();
    expect(dash3.jetztLaeuft.online).toBe(true);
    expect(dash3.jetztLaeuft.aktuellerBeitrag.id).toBe(id);
    expect(dash3.jetztLaeuft.playerStatus).toMatchObject({ currentBeitragId: id, ndiActive: true });
  });
});
