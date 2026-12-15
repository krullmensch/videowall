import { copyFileSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Server } from '@tus/server';
import { FileStore } from '@tus/file-store';
import { MAX_UPLOAD_BYTES } from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { MediaProber, ProbeResult } from './probe.js';

const fail = (status_code: number, error: string) => ({ status_code, body: JSON.stringify({ error }) });
const EDITABLE = ['entwurf', 'eingereicht'];

function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch {
    copyFileSync(from, to);
    unlinkSync(from);
  }
}

export function registerTusUploads(app: FastifyInstance, ctx: AppContext, mediaProber: MediaProber): void {
  let tusServer: Server | undefined;
  const createServer = () => new Server({
    path: '/api/uploads',
    datastore: new FileStore({ directory: ctx.storage.uploadsDir }),
    maxSize: MAX_UPLOAD_BYTES,
    respectForwardedHeaders: true,
    async onUploadCreate(_req, upload) {
      const beitragId = upload.metadata?.beitragId;
      const filename = upload.metadata?.filename;
      if (!beitragId || !filename) throw fail(400, 'beitragId und filename sind erforderlich.');
      const beitrag = ctx.beitraege.findById(beitragId);
      if (!beitrag) throw fail(404, 'Beitrag nicht gefunden.');
      if (!EDITABLE.includes(beitrag.status)) throw fail(409, 'Beitrag kann nicht mehr bearbeitet werden.');
      return {};
    },
    async onUploadFinish(_req, upload) {
      const filePath = join(ctx.storage.uploadsDir, upload.id);
      const cleanup = () => {
        rmSync(filePath, { force: true });
        rmSync(`${filePath}.json`, { force: true });
      };
      const beitragId = upload.metadata?.beitragId ?? '';
      const filename = upload.metadata?.filename ?? '';
      let probed: ProbeResult;
      try {
        probed = await mediaProber.probe(filePath, filename);
      } catch (err) {
        cleanup();
        throw fail(422, (err as Error).message || 'Nicht unterstütztes Dateiformat.');
      }
      const beitrag = ctx.beitraege.findById(beitragId);
      if (!beitrag) { cleanup(); throw fail(404, 'Beitrag nicht gefunden.'); }
      if (!EDITABLE.includes(beitrag.status)) { cleanup(); throw fail(409, 'Beitrag kann nicht mehr bearbeitet werden.'); }
      const safeExt = extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
      const destPath = ctx.storage.assetPath(`${randomUUID()}${safeExt}`);
      const size = upload.size ?? statSync(filePath).size;
      moveFile(filePath, destPath);
      rmSync(`${filePath}.json`, { force: true });
      const asset = ctx.beitraege.addAsset(beitragId, {
        originalName: filename,
        typ: probed.typ,
        mimeType: probed.mimeType,
        breite: probed.breite,
        hoehe: probed.hoehe,
        dauer: probed.dauer,
        groesseBytes: size,
        pfad: destPath,
      });
      ctx.videoPreviews.registerProbed(asset, probed);
      return { headers: { 'X-Asset-Id': asset.id } };
    },
  });

  app.register(async (scope) => {
    scope.addContentTypeParser('application/offset+octet-stream', (_req, _payload, done) => done(null));
    const handler = async (request: FastifyRequest, reply: FastifyReply) => {
      reply.hijack();
      // Lazy: FileStore creates its directory asynchronously on construction.
      tusServer ??= createServer();
      await tusServer.handle(request.raw, reply.raw);
    };
    scope.all('/api/uploads', handler);
    scope.all('/api/uploads/*', handler);
  });
}
