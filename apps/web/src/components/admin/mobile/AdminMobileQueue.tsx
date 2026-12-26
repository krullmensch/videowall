import { useEffect, useRef, useState } from 'react';
import { formatAbspielWochentage, formatAbspielzeitraum } from '@videowand/shared';
import type { Beitrag } from '@videowand/shared';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Calendar,
  FastArrowUp,
  Menu,
  MoreHoriz,
  NavArrowRight,
  Pause,
  Play,
  PlaylistPlay,
  Refresh,
  Sort,
  Trash,
  WarningTriangle,
} from 'iconoir-react';
import { KeyboardSensor, PointerSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { RenderFehler } from '../../RenderFehler';
import { AdminCalendarView } from '../AdminCalendarView';
import { DauerAngabe } from '../DauerAngabe';
import { RenderProgress } from '../RenderProgress';
import { SortableQueueList } from '../SortableQueueList';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import {
  abspielBadgeText,
  abspielInactiveHint,
  deriveDashboardView,
  formatClock,
  inaktivHinweis,
  pipelineStatus,
  renderAction,
  renderPlanText,
  type RenderFenster,
} from '../../../lib/adminFormat';
import { cn } from '../../../lib/ui';
import { adminMobileUi } from './adminMobileUi';
import {
  AdminActionSheet,
  AdminConfirmSheet,
  AdminDateRangeSheet,
  type AdminActionSheetItem,
} from './AdminMobileSheets';

export interface AdminMobileQueueProps {
  controller: AdminDashboardController;
}

type ConfirmKind = 'play' | 'archive' | 'delete';
type ConfirmTarget = { kind: ConfirmKind; beitrag: Beitrag };

const CONFIRM_TEXT: Record<ConfirmKind, { title: string; description: string; confirmLabel: string }> = {
  play: {
    title: 'Jetzt abspielen',
    description: 'Der Beitrag wird sofort auf der Videowand abgespielt.',
    confirmLabel: 'Jetzt abspielen',
  },
  archive: {
    title: 'Beitrag archivieren?',
    description: 'Der Beitrag wird aus der Wiedergabe genommen und ins Archiv verschoben.',
    confirmLabel: 'Archivieren',
  },
  delete: {
    title: 'Beitrag löschen',
    description: 'Der Beitrag und seine Medien werden dauerhaft entfernt. Das kann nicht rückgängig gemacht werden.',
    confirmLabel: 'Löschen',
  },
};

function StatusChip({ label, count, dotClass }: { label: string; count: number; dotClass: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[12px] text-zinc-300">
      <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
      <span>{label}</span>
      <span className="font-mono tabular-nums text-zinc-100">{count}</span>
    </span>
  );
}

/** Pipeline badge + render plan, progress and error + ETA + Abspielzeitraum for one Beitrag. */
function PipelineMeta({
  beitrag,
  isLive,
  isNotfall,
  startMs,
  fenster,
  inaktivText,
  hinweis,
  fehlerHinweis,
}: {
  beitrag: Beitrag;
  isLive: boolean;
  isNotfall: boolean;
  startMs: number | undefined;
  fenster: RenderFenster;
  inaktivText?: string | null;
  /** Why the Beitrag is inactive. */
  hinweis?: string;
  /** Next step after a failed rendering; depends on where „Erneut versuchen“ sits. */
  fehlerHinweis: string;
}) {
  const info = pipelineStatus(beitrag);
  const plan = renderPlanText(beitrag, fenster);
  const zeitraum = formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis);
  const wochentage = formatAbspielWochentage(beitrag.abspielWochentage);
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[12px] text-zinc-300">
          <span className={cn('size-1.5 shrink-0 rounded-full', info.dot)} aria-hidden="true" />
          <span>{info.label}</span>
        </span>
        {isLive && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[12px] text-emerald-200">
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>Läuft gerade</span>
          </span>
        )}
        {isNotfall && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-[12px] text-amber-200">
            <span className="size-1.5 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
            <span>Notfall</span>
          </span>
        )}
        {inaktivText && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[12px] text-zinc-300">
            <span className="size-1.5 shrink-0 rounded-full bg-zinc-500" aria-hidden="true" />
            <span>{inaktivText}</span>
          </span>
        )}
      </div>
      {(plan || zeitraum || wochentage || hinweis || startMs !== undefined) && (
        <div className="flex flex-col gap-0.5 text-[12px] text-zinc-400">
          {plan && <span>Render: {plan}</span>}
          {startMs !== undefined && !isLive && (
            <span className="font-mono tabular-nums">frühestens {formatClock(startMs)} Uhr</span>
          )}
          {zeitraum && <span>Abspielzeitraum: {zeitraum}</span>}
          {wochentage && <span>Wochentage: {wochentage}</span>}
          {hinweis && <span>{hinweis}</span>}
        </div>
      )}
      {beitrag.renderStatus === 'fehler' && <RenderFehler fehler={beitrag.renderFehler} hinweis={fehlerHinweis} />}
      <RenderProgress beitrag={beitrag} />
    </>
  );
}

/** Heading of the groups „Aktiv“ and „Inaktiv“; the icon tells them apart without colour. */
function GroupTitle({ aktiv, count }: { aktiv: boolean; count: number }) {
  const Icon = aktiv ? Play : Pause;
  return (
    <span className={cn('flex min-w-0 items-center gap-2 text-[15px] font-semibold', aktiv ? 'text-emerald-200' : 'text-zinc-300')}>
      <Icon className={cn('size-4 shrink-0', aktiv ? 'text-emerald-400' : 'text-zinc-400')} aria-hidden="true" />
      <span>{aktiv ? 'Aktiv' : 'Inaktiv'}</span>
      <span className="font-mono text-[12px] font-normal tabular-nums">{count}</span>
    </span>
  );
}

/**
 * „Beiträge“ tab: render status overview and the groups „Aktiv“ (in playback order, with a drag-free sort
 * mode and one batched `putQueue`) and „Inaktiv“ (collapsible), plus the per-item action sheet.
 */
export function AdminMobileQueue({ controller }: AdminMobileQueueProps) {
  const [sorting, setSorting] = useState(false);
  const [layout, setLayout] = useState<'liste' | 'kalender'>('liste');
  const [draftOrder, setDraftOrder] = useState<string[]>([]);
  /** Queue as it was when sort mode began; the draft is based on it. */
  const initialOrderRef = useRef<string[]>([]);
  const [actionTarget, setActionTarget] = useState<Beitrag | null>(null);
  const [dateTarget, setDateTarget] = useState<Beitrag | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [rerenderAllOpen, setRerenderAllOpen] = useState(false);
  const [notInQueueOpen, setNotInQueueOpen] = useState(true);

  const sortSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 80, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Pause the 5 s dashboard polling while reordering.
  useEffect(() => {
    if (!sorting) return;
    controller.setMobileSorting(true);
    return () => controller.setMobileSorting(false);
  }, [sorting, controller.setMobileSorting]);

  // Never leave the polling pause behind on unmount.
  useEffect(() => () => controller.setMobileSorting(false), [controller.setMobileSorting]);

  const dashboard = controller.dashboard;
  if (!dashboard) return null;

  const view = deriveDashboardView(dashboard);
  const queueItems = view.queueItems;
  /** Dropped onto the zone in sort mode; takes effect with „Fertig“. */
  const stagedCount = initialOrderRef.current.filter((id) => !draftOrder.includes(id)).length;
  const notfallId = dashboard.einstellungen.notfallBeitragId;

  /** Drops an older error first, so the sheet does not open with a stale message. */
  const openConfirm = (target: ConfirmTarget) => {
    controller.setError(null);
    setConfirmTarget(target);
  };

  const enterSort = () => {
    initialOrderRef.current = queueItems.map((q) => q.beitrag.id);
    setDraftOrder(initialOrderRef.current);
    setSorting(true);
  };

  const moveBy = (index: number, delta: number) => {
    setDraftOrder((cur) => {
      const target = index + delta;
      if (target < 0 || target >= cur.length) return cur;
      const next = [...cur];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const moveToTop = (index: number) => {
    setDraftOrder((cur) => {
      if (index <= 0) return cur;
      const next = [...cur];
      const [moved] = next.splice(index, 1);
      next.unshift(moved);
      return next;
    });
  };

  const finishSort = async () => {
    const ok = await controller.handleReorderBatch(draftOrder, initialOrderRef.current);
    if (ok) setSorting(false);
  };

  const buildActions = (b: Beitrag, inQueue: boolean): AdminActionSheetItem[] => {
    const items: AdminActionSheetItem[] = [];
    const render = renderAction(b, view.fenster, view.allBeitraege);
    if (render && !render.disabled) {
      items.push({
        id: 'render',
        label: render.label,
        icon: <Refresh className="size-4" aria-hidden="true" />,
        onSelect: () => void controller.handleSofortRendern(b.id),
      });
    }
    items.push({
      id: 'dates',
      label: 'Abspielzeitraum ändern',
      icon: <Calendar className="size-4" aria-hidden="true" />,
      onSelect: () => setDateTarget(b),
    });
    if (b.renderStatus === 'fertig' && notfallId !== b.id) {
      items.push({
        id: 'notfall',
        label: 'Als Notfall-Beitrag setzen',
        icon: <WarningTriangle className="size-4" aria-hidden="true" />,
        onSelect: () =>
          void controller.handleSavePartialSettings(
            { notfallBeitragId: b.id },
            `„${b.titel}“ als Notfall-Beitrag gesetzt.`,
          ),
      });
    }
    if (inQueue) {
      items.push({
        id: 'remove',
        label: 'Deaktivieren',
        icon: <Pause className="size-4" aria-hidden="true" />,
        onSelect: () => void controller.handleRemoveFromQueue(b.id),
      });
    }
    items.push({
      id: 'archive',
      label: 'Archivieren',
      icon: <Archive className="size-4" aria-hidden="true" />,
      onSelect: () => openConfirm({ kind: 'archive', beitrag: b }),
    });
    items.push({
      id: 'delete',
      label: 'Löschen',
      icon: <Trash className="size-4" aria-hidden="true" />,
      destructive: true,
      onSelect: () => openConfirm({ kind: 'delete', beitrag: b }),
    });
    return items;
  };

  return (
    <div className="flex flex-col gap-3">
      {!sorting && (
        <div role="group" aria-label="Ansicht" className="grid grid-cols-2 gap-1.5">
          {(['liste', 'kalender'] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={layout === key}
              onClick={() => setLayout(key)}
              className={cn(
                'inline-flex min-h-[44px] touch-manipulation items-center justify-center rounded-full border text-[13px] font-medium transition-colors',
                layout === key ? adminMobileUi.pillActive : adminMobileUi.pillInactive,
              )}
            >
              {key === 'liste' ? 'Liste' : 'Kalender'}
            </button>
          ))}
        </div>
      )}

      {/* Header */}
      {layout === 'liste' && (
        <div className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
          <h2 className="flex min-w-0 items-center gap-2 text-[15px] font-semibold text-zinc-100">
            <PlaylistPlay className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className="truncate">Render-Status</span>
          </h2>
  
          <div className="flex flex-wrap gap-1.5">
            <StatusChip label="Wird gerendert" count={view.wirdGerendertCount} dotClass="bg-sky-400" />
            <StatusChip label="Muss gerendert werden" count={view.mussRendernCount} dotClass="bg-amber-400" />
            <StatusChip label="Bereit" count={view.bereitCount} dotClass="bg-emerald-400" />
            <StatusChip label="Render-Fehler" count={view.fehlerCount} dotClass="bg-red-400" />
          </div>
  
          <button
            type="button"
            disabled={controller.busy || dashboard.renderListe.length === 0}
            onClick={() => {
              controller.setError(null);
              setRerenderAllOpen(true);
            }}
            className={cn('w-full', adminMobileUi.btnSecondary)}
          >
            <Refresh className="size-4" aria-hidden="true" />
            <span>Alle neu rendern</span>
          </button>
        </div>
      )}

      {sorting ? (
        <>
          <p className="text-[12px] leading-snug text-zinc-400">
            Reihenfolge am Griff ziehen oder mit den Pfeilen anpassen. Gespeichert wird erst mit „Fertig“.
          </p>
          <SortableQueueList
            ids={draftOrder.filter((id) => queueItems.some((q) => q.beitrag.id === id))}
            sensors={sortSensors}
            isDisabled={() => controller.busy}
            onReorder={setDraftOrder}
            deactivateZoneLabel="Hier ablegen zum Deaktivieren"
            onDeactivateDrop={(id) => setDraftOrder((cur) => cur.filter((x) => x !== id))}
            label="Aktive Beiträge in Wiedergabe-Reihenfolge"
            getLabel={(id) => queueItems.find((q) => q.beitrag.id === id)?.beitrag.titel ?? 'Beitrag'}
            className="flex flex-col gap-2.5"
            itemClassName={cn(adminMobileUi.card, 'flex flex-col gap-2')}
            renderItem={(id, index, handle, lifted) => {
              const b = queueItems.find((q) => q.beitrag.id === id)?.beitrag;
              if (!b) return null;
              return (
                <>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      {...handle}
                      aria-label={`${b.titel} verschieben`}
                      className="flex size-11 min-h-[44px] min-w-[44px] shrink-0 cursor-grab touch-none select-none items-center justify-center rounded-lg text-zinc-500 active:cursor-grabbing active:bg-white/[0.06] [-webkit-touch-callout:none]"
                    >
                      <Menu className="size-5" aria-hidden="true" />
                    </button>
                    <span className="w-7 shrink-0 font-mono text-[13px] font-semibold tabular-nums text-zinc-400">
                      {index + 1}.
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 break-words text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</p>
                      <p className="break-words text-[12px] text-zinc-400">
                        {b.einreicherName} · <DauerAngabe sekunden={b.dauer} />
                      </p>
                    </div>
                  </div>
                  {!lifted && (
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        aria-label={`${b.titel} ganz nach oben`}
                        title="Ganz nach oben"
                        disabled={index === 0}
                        onClick={() => moveToTop(index)}
                        className={adminMobileUi.btnIcon}
                      >
                        <FastArrowUp className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`${b.titel} nach oben`}
                        title="Nach oben"
                        disabled={index === 0}
                        onClick={() => moveBy(index, -1)}
                        className={adminMobileUi.btnIcon}
                      >
                        <ArrowUp className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`${b.titel} nach unten`}
                        title="Nach unten"
                        disabled={index === draftOrder.length - 1}
                        onClick={() => moveBy(index, 1)}
                        className={adminMobileUi.btnIcon}
                      >
                        <ArrowDown className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </>
              );
            }}
          />

          <div className="sticky bottom-0 z-10 mt-1 border-t border-white/10 bg-[#09090b]/95 px-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-sm">
            {stagedCount > 0 && (
              <p className="mb-2 text-center text-[12px] text-amber-200" role="status">
                {stagedCount === 1 ? '1 Beitrag wird' : `${stagedCount} Beiträge werden`} mit „Fertig“ deaktiviert.
              </p>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={controller.busy}
                onClick={() => setSorting(false)}
                className={cn(adminMobileUi.btnSecondary, 'min-h-[48px]')}
              >
                Abbrechen
              </button>
              <button
                type="button"
                disabled={controller.busy}
                onClick={() => void finishSort()}
                className={cn(adminMobileUi.btnPrimary, 'min-h-[48px]')}
              >
                Fertig
              </button>
            </div>
          </div>
        </>
      ) : layout === 'kalender' ? (
        <AdminCalendarView
          activeBeitraege={queueItems.map((q) => q.beitrag)}
          inactiveBeitraege={view.notInQueue}
          onEditSchedule={setDateTarget}
        />
      ) : (
        <>
          <section
            aria-labelledby="mobile-aktiv"
            className="flex flex-col gap-2.5 rounded-2xl border border-emerald-400/30 bg-emerald-400/[0.06] p-2"
          >
            <div className="flex items-center justify-between gap-2 pl-1.5">
              <div className="min-w-0">
                <h2 id="mobile-aktiv">
                  <GroupTitle aktiv count={queueItems.length} />
                </h2>
                <p className="text-[12px] text-zinc-400">Läuft in dieser Reihenfolge.</p>
              </div>
              <button
                type="button"
                disabled={controller.busy || queueItems.length <= 1}
                onClick={enterSort}
                className={cn('shrink-0', adminMobileUi.btnSecondary)}
              >
                <Sort className="size-4" aria-hidden="true" />
                <span>Sortieren</span>
              </button>
            </div>
            {queueItems.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-white/10 px-4 py-6 text-center text-[13px] text-zinc-400">
                Kein aktiver Beitrag. Freigegebene Beiträge werden nach dem Rendern automatisch aktiv.
              </p>
            ) : (
              <ol className="flex flex-col gap-2.5" aria-label="Aktive Beiträge in Wiedergabe-Reihenfolge">
                {queueItems.map(({ beitrag: b }, index) => (
                  <li key={b.id} className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 w-7 shrink-0 font-mono text-[13px] font-semibold tabular-nums text-zinc-400">
                        #{index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 break-words text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</p>
                        <p className="break-words text-[12px] text-zinc-400">
                          Von {b.einreicherName} ·{' '}
                          <DauerAngabe sekunden={b.dauer} />
                        </p>
                      </div>
                    </div>

                    <PipelineMeta
                      beitrag={b}
                      isLive={view.jetztLaufend.currentPlayingId === b.id}
                      isNotfall={notfallId === b.id}
                      startMs={view.etaById.get(b.id)}
                      fenster={view.fenster}
                      inaktivText={abspielBadgeText(b, view.abspielStatusById.get(b.id))}
                      fehlerHinweis="Öffne die Aktionen (⋯) und wähle „Erneut versuchen“."
                    />

                    <div className="flex items-center gap-2">
                      {b.renderStatus === 'fertig' && (
                        <button
                          type="button"
                          disabled={controller.busy || view.abspielStatusById.get(b.id) !== 'aktiv'}
                          title={
                            view.abspielStatusById.get(b.id) !== 'aktiv'
                              ? abspielInactiveHint(b, view.abspielStatusById.get(b.id))
                              : undefined
                          }
                          onClick={() => openConfirm({ kind: 'play', beitrag: b })}
                          className={cn('flex-1', adminMobileUi.btnSecondary)}
                        >
                          <Play className="size-4" aria-hidden="true" />
                          <span>Jetzt abspielen</span>
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Aktionen für ${b.titel}`}
                        title="Weitere Aktionen"
                        onClick={() => setActionTarget(b)}
                        className={cn(adminMobileUi.btnIcon, 'ml-auto')}
                      >
                        <MoreHoriz className="size-5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {view.notInQueue.length > 0 && (
            <section
              aria-labelledby="mobile-inaktiv"
              className="mt-1 flex flex-col gap-2 rounded-2xl border border-dashed border-white/15 p-2"
            >
              <h2 id="mobile-inaktiv">
                <button
                  type="button"
                  aria-expanded={notInQueueOpen}
                  onClick={() => setNotInQueueOpen(!notInQueueOpen)}
                  className="flex min-h-[44px] w-full touch-manipulation items-center justify-between gap-2 rounded-xl px-1.5 text-left transition-colors active:bg-white/[0.06]"
                >
                  <GroupTitle aktiv={false} count={view.notInQueue.length} />
                  <NavArrowRight
                    className={cn('size-4 shrink-0 text-zinc-400 transition-transform', notInQueueOpen && 'rotate-90')}
                    aria-hidden="true"
                  />
                </button>
              </h2>

              {notInQueueOpen && (
                <ul className="flex flex-col gap-2.5" aria-label="Inaktive Beiträge">
                  {view.notInQueue.map((b) => {
                    const render = renderAction(b, view.fenster, view.allBeitraege);
                    return (
                      <li key={b.id} className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
                        <div className="min-w-0">
                          <p className="line-clamp-2 break-words text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</p>
                          <p className="break-words text-[12px] text-zinc-400">
                            Von {b.einreicherName} ·{' '}
                            <DauerAngabe sekunden={b.dauer} />
                          </p>
                        </div>

                        <PipelineMeta
                          beitrag={b}
                          isLive={false}
                          isNotfall={notfallId === b.id}
                          startMs={undefined}
                          fenster={view.fenster}
                          hinweis={inaktivHinweis(b)}
                          fehlerHinweis="Tippe unten auf „Erneut versuchen“."
                        />

                        <div className="flex flex-wrap items-center gap-2">
                          {b.renderStatus === 'fertig' && (
                            <button
                              type="button"
                              aria-label={`${b.titel} aktivieren`}
                              disabled={controller.busy}
                              onClick={() => void controller.handleAddToQueue(b.id)}
                              className={adminMobileUi.btnPrimary}
                            >
                              <Play className="size-4" aria-hidden="true" />
                              <span>Aktivieren</span>
                            </button>
                          )}
                          {render && (
                            <button
                              type="button"
                              disabled={controller.busy || render.disabled}
                              onClick={() => void controller.handleSofortRendern(b.id)}
                              className={adminMobileUi.btnSecondary}
                            >
                              <Refresh className="size-4" aria-hidden="true" />
                              <span>{render.label}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={`Aktionen für ${b.titel}`}
                            title="Weitere Aktionen"
                            onClick={() => setActionTarget(b)}
                            className={cn(adminMobileUi.btnIcon, 'ml-auto')}
                          >
                            <MoreHoriz className="size-5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </>
      )}

      <AdminActionSheet
        open={actionTarget !== null}
        onOpenChange={(next) => {
          if (!next) setActionTarget(null);
        }}
        title={actionTarget?.titel ?? 'Aktionen'}
        subtitle={actionTarget ? `Von ${actionTarget.einreicherName}` : undefined}
        items={actionTarget ? buildActions(actionTarget, view.queueIdSet.has(actionTarget.id)) : []}
      />

      <AdminDateRangeSheet
        open={dateTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDateTarget(null);
        }}
        title="Abspielzeitraum"
        initialVon={dateTarget?.abspielVon ?? ''}
        initialBis={dateTarget?.abspielBis ?? ''}
        initialWochentage={dateTarget?.abspielWochentage ?? null}
        busy={controller.busy}
        onSave={async (von, bis, wochentage) => {
          if (!dateTarget) return;
          const ok = await controller.handleSaveBeitragDates(dateTarget.id, von, bis, wochentage);
          if (ok) setDateTarget(null);
        }}
      />

      <AdminConfirmSheet
        open={confirmTarget !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmTarget(null);
        }}
        {...CONFIRM_TEXT[confirmTarget?.kind ?? 'play']}
        detail={confirmTarget?.beitrag.titel}
        destructive={confirmTarget?.kind === 'delete'}
        busy={controller.busy}
        error={controller.error}
        onConfirm={async () => {
          if (!confirmTarget) return;
          const { kind, beitrag } = confirmTarget;
          const run: Record<ConfirmKind, () => Promise<boolean>> = {
            play: () => controller.handlePlayNow(beitrag.id),
            archive: () => controller.handleArchive(beitrag.id),
            delete: () => controller.handleDeleteBeitrag(beitrag.id, beitrag.titel),
          };
          if (await run[kind]()) setConfirmTarget(null);
        }}
      />

      <AdminConfirmSheet
        open={rerenderAllOpen}
        onOpenChange={setRerenderAllOpen}
        title="Alle neu rendern"
        description="Plant alle freigegebenen Beiträge erneut zum Rendern ein (z. B. nach Cache-Verlust auf dem Mac)."
        confirmLabel="Alle neu rendern"
        busy={controller.busy}
        error={controller.error}
        onConfirm={async () => {
          const ok = await controller.handleRerenderAll();
          if (ok) setRerenderAllOpen(false);
        }}
      />
    </div>
  );
}
