import {
  formatAbspielWochentage,
  formatGermanDate,
  isScheduledForDate,
  isWithinAbspielzeitraum,
  localIsoDate,
  nextScheduledDate,
  type AdminCleanupResult,
  type AdminDashboardResponse,
  type ArchivStatus,
  type Asset,
  type Beitrag,
  type PlayerStatus,
  type Timeline,
} from '@videowand/shared';

export type Tab = 'uebersicht' | 'kalender' | 'archiv' | 'instagram' | 'einstellungen';

export const TAB_LABELS: Record<Tab, string> = {
  uebersicht: 'Übersicht',
  kalender: 'Kalender',
  archiv: 'Archiv & Abgelehnt',
  instagram: 'Instagram Stories',
  einstellungen: 'Einstellungen',
};

export const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  invalid_state: 'Die Anmeldung ist abgelaufen oder ungültig. Bitte erneut versuchen.',
  access_denied: 'Der Zugriff wurde bei Instagram abgelehnt.',
  missing_code: 'Instagram hat keinen Autorisierungscode geliefert. Bitte erneut versuchen.',
  not_configured: 'Instagram ist auf dem Server noch nicht konfiguriert.',
  channel_not_found: 'Der Kanal wurde nicht gefunden.',
  handle_mismatch: 'Das angemeldete Instagram-Konto passt nicht zum gewählten Kanal.',
  oauth_failed: 'Die Verbindung mit Instagram ist fehlgeschlagen. Bitte erneut versuchen.',
};
export const OAUTH_ERROR_FALLBACK = 'Die Verbindung mit Instagram ist fehlgeschlagen.';

/** Vorschläge für die häufigsten Ablehnungsgründe. */
export const REJECTION_REASON_PRESETS = [
  'Zu lang (über 60 Sekunden)',
  'Format / Qualität ungeeignet',
  'Kein HSBI-Bezug',
  'Unvollständig / fehlerhaft',
] as const;

/** Medium des zeitlich ersten Clips, sonst das erste vorhandene Medium. */
export function firstPreviewAsset(assets: readonly Asset[], timeline: Timeline): Asset | null {
  const first = timeline.clips.reduce<Timeline['clips'][number] | null>(
    (min, clip) => (min === null || clip.start < min.start ? clip : min),
    null,
  );
  return assets.find((a) => a.id === first?.assetId) ?? assets[0] ?? null;
}

/** Nur die Medien, die in der Timeline vorkommen: Für die übrigen braucht es keine Vorschau. */
export function timelineAssets(assets: readonly Asset[], timeline: Timeline): Asset[] {
  const used = new Set(timeline.clips.map((clip) => clip.assetId));
  return assets.filter((a) => used.has(a.id));
}

/** Link für die frei eingegebene Kontaktangabe: E-Mail oder Telefonnummer, sonst `null`. */
export function kontaktHref(kontakt: string): string | null {
  // Vor jeder Regex: Deren Laufzeit wächst bei langen Eingaben quadratisch.
  if (kontakt.length > 254) return null;
  const mail = /[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+/.exec(kontakt);
  if (mail) return `mailto:${encodeURIComponent(mail[0]).replace('%40', '@')}`;
  if (kontakt.includes('@')) return null;
  // „+49 (0)521 …“: Die eingeklammerte 0 entfällt hinter der Ländervorwahl.
  const phone = /(?:^|[^\w])(\+?\d[\d\s()/.-]{4,}\d)/.exec(kontakt.replace(/(\+\d{1,3}\s*)\(0\)/, '$1'));
  return phone ? `tel:${phone[1].replace(/[^\d+]/g, '')}` : null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** Longest contribution the wall accepts. */
export const MAX_BEITRAG_DAUER_SEC = 60;

export function istZuLang(dauer: number): boolean {
  return dauer > MAX_BEITRAG_DAUER_SEC + 0.05;
}

/**
 * NDI badge of the admin; a simulated output is never shown like real NDI.
 * Offline, the last report says nothing about now.
 */
export function ndiBadge(status: PlayerStatus | null, online: boolean): { label: string; dotClass: string } {
  if (!online) return { label: 'NDI unbekannt', dotClass: 'bg-zinc-500' };
  if (!status?.ndiActive) return { label: 'NDI inaktiv', dotClass: 'bg-zinc-500' };
  return status.simulation
    ? { label: 'NDI aktiv (Simulation)', dotClass: 'bg-amber-400' }
    : { label: 'NDI aktiv', dotClass: 'bg-emerald-400' };
}

export function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Zusammengefasster Status eines freigegebenen Beitrags (Render-Pipeline + Bereitschaft). */
export function pipelineStatus(b: Beitrag): { label: string; dot: string } {
  switch (b.renderStatus) {
    case 'laeuft':
      return { label: 'Wird gerendert', dot: 'bg-sky-400' };
    case 'fertig':
      return { label: 'Bereit', dot: 'bg-emerald-400' };
    case 'fehler':
      return { label: 'Render-Fehler', dot: 'bg-red-400' };
    default:
      return { label: 'Muss gerendert werden', dot: 'bg-amber-400' };
  }
}

/** Renderfenster aus den Einstellungen; ist es aus, wird jeder Job gerendert, sobald er an der Reihe ist. */
export interface RenderFenster {
  aktiv: boolean;
  start: string;
  ende: string;
}

/** Wann der Render-Job läuft (nur für noch nicht fertig gerenderte Beiträge). */
export function renderPlanText(b: Beitrag, fenster: RenderFenster): string | null {
  switch (b.renderStatus) {
    case 'geplant':
      if (!fenster.aktiv) return b.sofortRendern ? 'Wartet auf Rendern (vorgezogen)' : 'Wartet auf Rendern';
      return b.sofortRendern ? 'Sofort geplant' : `Geplant im Renderfenster ${fenster.start}–${fenster.ende} Uhr`;
    case 'ausstehend':
      return 'Wartet auf Einplanung';
    default:
      return null;
  }
}

/** Warum ein Beitrag unter „Inaktiv“ steht und wie er aktiv wird. */
export function inaktivHinweis(b: Beitrag): string {
  switch (b.renderStatus) {
    case 'fertig':
      return 'Fertig gerendert, läuft aber nicht auf der Wand.';
    case 'fehler':
      return 'Kann erst nach erfolgreichem Rendern aktiv werden.';
    default:
      return 'Wird nach dem Rendern automatisch aktiv.';
  }
}

/**
 * Knopf, der einen Render-Job wiederholt oder vorzieht; `null`, wenn er nichts bewirken würde.
 * Ohne Renderfenster läuft der Job ohnehin von selbst: Vorziehen lohnt sich nur, wenn ein anderer davor steht.
 */
export function renderAction(
  b: Beitrag,
  fenster: RenderFenster,
  alle: readonly Beitrag[],
): { label: string; disabled: boolean } | null {
  if (b.renderStatus === 'fehler') return { label: 'Erneut versuchen', disabled: false };
  if (b.renderStatus !== 'geplant') return null;
  if (fenster.aktiv) return { label: 'Sofort rendern', disabled: b.sofortRendern };
  // Der Worker nimmt zuerst vorgezogene Jobs, sonst jeweils den ältesten.
  const ueberholtJemanden = alle.some(
    (o) =>
      o.id !== b.id &&
      o.renderStatus === 'geplant' &&
      (o.sofortRendern ? o.erstelltAm > b.erstelltAm : o.erstelltAm < b.erstelltAm),
  );
  return !b.sofortRendern && ueberholtJemanden ? { label: 'Vorziehen', disabled: false } : null;
}

export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

/** Relative Angabe für das Player-Lebenszeichen, z. B. „vor 8 s“, „vor 3 min“, „vor 2 Std.“. */
export function formatRelativeHeartbeat(iso: string, nowMs: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return 'unbekannt';
  const diffSec = Math.max(0, Math.floor((nowMs - then) / 1000));
  if (diffSec < 60) return `vor ${diffSec} s`;
  const minutes = Math.floor(diffSec / 60);
  if (minutes < 60) return `vor ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `vor ${hours} Std.`;
  const days = Math.floor(hours / 24);
  return `vor ${days} ${days === 1 ? 'Tag' : 'Tagen'}`;
}

export type AbspielStatus = 'aktiv' | 'geplant' | 'pausiert_wochentag' | 'abgelaufen';

type Abspielplan = Pick<Beitrag, 'abspielVon' | 'abspielBis' | 'abspielWochentage'>;

export function abspielStatus(b: Abspielplan, nowMs: number = Date.now()): AbspielStatus {
  const today = localIsoDate(new Date(nowMs));
  if (isScheduledForDate(b.abspielVon, b.abspielBis, b.abspielWochentage, today)) return 'aktiv';
  if (isWithinAbspielzeitraum(b.abspielVon, b.abspielBis, today)) return 'pausiert_wochentag';
  return b.abspielVon && today < b.abspielVon ? 'geplant' : 'abgelaufen';
}

export const ABSPIEL_INACTIVE_HINT = 'Beitrag liegt außerhalb seines Abspielzeitraums.';

/** Why „Jetzt abspielen“ is disabled for a Beitrag that does not play today. */
export function abspielInactiveHint(b: Abspielplan, status: AbspielStatus | undefined, nowMs: number = Date.now()): string {
  if (status !== 'pausiert_wochentag') return ABSPIEL_INACTIVE_HINT;
  const today = localIsoDate(new Date(nowMs));
  const next = nextScheduledDate(b.abspielVon, b.abspielBis, b.abspielWochentage, today);
  const hint = `Heute pausiert: läuft nur ${formatAbspielWochentage(b.abspielWochentage)}.`;
  return next ? `${hint} Nächster Termin: ${formatGermanDate(next)}.` : hint;
}

/** Badge-Text für Beiträge, die heute nicht laufen, sonst `null`. */
export function abspielBadgeText(
  b: Pick<Beitrag, 'abspielVon' | 'abspielWochentage'>,
  status: AbspielStatus | undefined,
): string | null {
  if (status === 'abgelaufen') return 'Zeitraum abgelaufen';
  if (status === 'pausiert_wochentag') return `Heute pausiert (${formatAbspielWochentage(b.abspielWochentage)})`;
  if (status === 'geplant' && b.abspielVon) return `Startet am ${formatGermanDate(b.abspielVon)}`;
  return null;
}

export function sameWochentage(a?: readonly number[] | null, b?: readonly number[] | null): boolean {
  return (a ?? []).join() === (b ?? []).join();
}

/**
 * Schätzt den frühesten nächsten Abspielzeitpunkt jedes aktiven Beitrags.
 * Aktive Beiträge laufen in ihrer Reihenfolge in Schleife; Instagram-Stories
 * werden dazwischen eingefügt und verschieben die Zeiten nur nach hinten — daher „frühestens“.
 * Ohne laufenden aktiven Beitrag als Anker (z. B. während einer Story) gibt es keine Schätzung.
 */
export function estimateQueueStarts(
  queue: { beitrag: Beitrag }[],
  currentId: string | null,
  positionSeconds: number,
  heartbeatMs: number,
  nowMs: number,
): Map<string, number> {
  const starts = new Map<string, number>();
  const n = queue.length;
  const currentIdx = currentId ? queue.findIndex((q) => q.beitrag.id === currentId) : -1;
  if (currentIdx < 0 || Number.isNaN(heartbeatMs)) return starts;
  // Die Position stammt vom letzten Lebenszeichen, daher von dort aus hochrechnen.
  let t = Math.max(nowMs, heartbeatMs + Math.max(0, queue[currentIdx].beitrag.dauer - positionSeconds) * 1000);
  for (let k = 1; k < n; k++) {
    const b = queue[(currentIdx + k) % n].beitrag;
    starts.set(b.id, t);
    t += Math.max(0, b.dauer) * 1000;
  }
  return starts;
}

export const ARCHIV_STATUS_LABELS: Record<ArchivStatus, { label: string; dot: string }> = {
  warte_auf_video: { label: 'Wartet auf Video vom Mac', dot: 'bg-amber-400' },
  exportiert: { label: 'Exportiert', dot: 'bg-emerald-400' },
  fehler: { label: 'Export-Fehler', dot: 'bg-red-400' },
};

export function formatCleanupSummary(res: AdminCleanupResult): string {
  return `Aufgeräumt: ${res.deletedDrafts} Entwürfe, ${res.cleanedRejectedAssets} abgelehnte Medien, ${res.deletedStaleUploads} veraltete Uploads (${formatBytes(res.freedBytes)} freigegeben).`;
}

/** Sortierreihenfolge für noch nicht fertig gerenderte inaktive Beiträge. */
export const PENDING_ORDER: Record<string, number> = { laeuft: 0, geplant: 1, ausstehend: 2, fehler: 3 };

/** Gemeinsam genutzte abgeleitete Listen/Kennzahlen für Desktop- und Mobile-Ansicht. */
export function deriveDashboardView(dashboard: AdminDashboardResponse, nowMs: number = Date.now()) {
  const eingang = dashboard.eingang;
  const queueItems = dashboard.queue;
  const archivierte = dashboard.archivierte;
  const abgelehnte = dashboard.abgelehnte;

  const finishedBeitraege = dashboard.renderListe.filter((b) => b.renderStatus === 'fertig');
  const currentQueueIds = queueItems.map((q) => q.beitrag.id);
  const queueIdSet = new Set(currentQueueIds);
  const unqueuedFinished = finishedBeitraege.filter((b) => !queueIdSet.has(b.id));
  const unqueuedPending = dashboard.renderListe
    .filter((b) => b.renderStatus !== 'fertig' && !queueIdSet.has(b.id))
    .sort((a, b) => (PENDING_ORDER[a.renderStatus] ?? 9) - (PENDING_ORDER[b.renderStatus] ?? 9));
  /** „Inaktiv“: erst offene Render-Jobs, dann fertige Beiträge. */
  const notInQueue: Beitrag[] = [...unqueuedPending, ...unqueuedFinished];

  const { playerStatus, aktuellerBeitrag, aktuelleStory, online } = dashboard.jetztLaeuft;
  const playbackDuration = aktuelleStory?.dauer ?? aktuellerBeitrag?.dauer ?? 0;
  const playbackPos = playerStatus?.positionSeconds ?? 0;
  const playbackPercent =
    playbackDuration > 0 ? Math.min(100, Math.max(0, (playbackPos / playbackDuration) * 100)) : 0;
  const currentPlayingId = playerStatus?.currentBeitragId ?? null;

  const abspielStatusById = new Map(queueItems.map((q) => [q.beitrag.id, abspielStatus(q.beitrag, nowMs)]));
  // Der laufende Beitrag bleibt als Anker drin, auch wenn sein Zeitraum gerade abgelaufen ist.
  const playableItems = queueItems.filter(
    (q) => q.beitrag.id === currentPlayingId || abspielStatusById.get(q.beitrag.id) === 'aktiv',
  );

  const etaById = online
    ? estimateQueueStarts(
        playableItems,
        currentPlayingId,
        playbackPos,
        playerStatus ? Date.parse(playerStatus.updatedAt) : Number.NaN,
        nowMs,
      )
    : new Map<string, number>();
  const next = queueItems
    .map((q) => q.beitrag)
    .filter((b) => etaById.has(b.id))
    .sort((a, b) => etaById.get(a.id)! - etaById.get(b.id)!)[0];
  const alsNaechstes: { beitrag: Beitrag; startMs: number } | null = next
    ? { beitrag: next, startMs: etaById.get(next.id)! }
    : null;

  const allBeitraege = [...queueItems.map((q) => q.beitrag), ...dashboard.renderListe];
  const countBy = (pred: (b: Beitrag) => boolean) => new Set(allBeitraege.filter(pred).map((b) => b.id)).size;

  return {
    eingang,
    queueItems,
    archivierte,
    abgelehnte,
    finishedBeitraege,
    currentQueueIds,
    queueIdSet,
    unqueuedFinished,
    unqueuedPending,
    notInQueue,
    jetztLaufend: {
      online,
      playerStatus,
      aktuellerBeitrag,
      aktuelleStory,
      /** `null` while offline: nobody knows whether the last reported contribution still runs. */
      currentPlayingId: online ? currentPlayingId : null,
      playbackDuration,
      playbackPos,
      playbackPercent,
    },
    abspielStatusById,
    playableItems,
    etaById,
    alsNaechstes,
    allBeitraege,
    fenster: {
      aktiv: dashboard.einstellungen.renderFensterAktiv,
      start: dashboard.einstellungen.renderFensterStart,
      ende: dashboard.einstellungen.renderFensterEnde,
    } satisfies RenderFenster,
    mussRendernCount: countBy((b) => b.renderStatus === 'ausstehend' || b.renderStatus === 'geplant'),
    wirdGerendertCount: countBy((b) => b.renderStatus === 'laeuft'),
    bereitCount: countBy((b) => b.renderStatus === 'fertig'),
    fehlerCount: countBy((b) => b.renderStatus === 'fehler'),
    archivCount: archivierte.length + abgelehnte.length,
  };
}

export type DashboardView = ReturnType<typeof deriveDashboardView>;
