import type { FastifyInstance } from 'fastify';
import type { Einstellungen } from '@videowand/shared';
import type { AppContext } from '../app.js';
import { requireAdmin } from '../auth/guards.js';
import { runCleanup } from '../media/cleanupService.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

export function registerAdminEinstellungen(app: FastifyInstance, ctx: AppContext): void {
  const preHandler = requireAdmin(ctx.sessions);

  app.get('/api/admin/einstellungen', { preHandler }, async () => ctx.einstellungen.get());

  app.patch('/api/admin/einstellungen', { preHandler }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const bad = (error: string) => reply.code(400).send({ error });
    const patch: Partial<Einstellungen> = {};
    if (body.bezelPx !== undefined) {
      if (!isInt(body.bezelPx, 0, 500)) return bad('bezelPx muss eine ganze Zahl von 0 bis 500 sein.');
      patch.bezelPx = body.bezelPx;
    }
    if (body.fps !== undefined) {
      if (!isInt(body.fps, 15, 60)) return bad('fps muss eine ganze Zahl von 15 bis 60 sein.');
      patch.fps = body.fps;
    }
    if (body.drehungProMonitor !== undefined) {
      const d = body.drehungProMonitor;
      if (!Array.isArray(d) || d.length !== 3 || !d.every((x) => x === 'cw' || x === 'ccw')) {
        return bad('drehungProMonitor muss drei Werte (cw/ccw) enthalten.');
      }
      patch.drehungProMonitor = d as Einstellungen['drehungProMonitor'];
    }
    if (body.renderFensterAktiv !== undefined) {
      if (typeof body.renderFensterAktiv !== 'boolean') return bad('renderFensterAktiv muss ein Boolean sein.');
      patch.renderFensterAktiv = body.renderFensterAktiv;
    }
    for (const key of ['renderFensterStart', 'renderFensterEnde'] as const) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== 'string' || !TIME.test(body[key] as string)) return bad(`${key} muss HH:MM sein.`);
        patch[key] = body[key] as string;
      }
    }
    if (body.notfallBeitragId !== undefined) {
      if (body.notfallBeitragId !== null) {
        const b = typeof body.notfallBeitragId === 'string' ? ctx.beitraege.findById(body.notfallBeitragId) : null;
        if (!b || b.status !== 'freigegeben' || b.renderStatus !== 'fertig') {
          return bad('Notfall-Beitrag muss freigegeben und fertig gerendert sein.');
        }
      }
      patch.notfallBeitragId = body.notfallBeitragId as string | null;
    }
    if (body.archivZiel !== undefined) {
      if (typeof body.archivZiel !== 'string') return bad('archivZiel muss ein Text sein.');
      patch.archivZiel = body.archivZiel;
    }
    if (body.laufzeitbalken !== undefined) {
      if (typeof body.laufzeitbalken !== 'boolean') return bad('laufzeitbalken muss ein Boolean sein.');
      patch.laufzeitbalken = body.laufzeitbalken;
    }
    const before = ctx.einstellungen.get();
    const updated = ctx.einstellungen.update(patch);
    if (
      JSON.stringify(updated.drehungProMonitor) !== JSON.stringify(before.drehungProMonitor)
      || updated.fps !== before.fps
      || updated.notfallBeitragId !== before.notfallBeitragId
    ) {
      ctx.queue.bumpRevision();
    }
    // Stories and contributions are rendered for a specific bezel/fps: re-plan them (old renders keep playing until replaced).
    const bezelOrFpsChanged = updated.bezelPx !== before.bezelPx || updated.fps !== before.fps;
    if (bezelOrFpsChanged) {
      ctx.instagram.refreshTargetHashesForAllActive(updated.bezelPx, updated.fps);
      ctx.beitraege.replanAllApproved();
    }
    ctx.events.emitAdmin(bezelOrFpsChanged ? 'all' : 'dashboard');
    if (bezelOrFpsChanged) ctx.events.emitAllBeitraege();
    return updated;
  });

  app.post('/api/admin/kalibrierung', { preHandler }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (typeof body.active !== 'boolean') {
      return reply.code(400).send({ error: 'active muss ein Boolean sein.' });
    }
    const playlist = ctx.queue.setCalibrationActive(body.active);
    ctx.events.emitAdmin('dashboard');
    return { active: body.active, playlist };
  });

  app.post('/api/admin/cleanup', { preHandler }, async () => {
    const result = await runCleanup(ctx);
    ctx.events.emitAdmin('dashboard');
    return result;
  });
}
