import { useEffect, useRef, useState } from 'react';
import { formatAbspielzeitraum } from '@videowand/shared';
import type { Beitrag } from '@videowand/shared';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Calendar,
  Drag,
  FastArrowUp,
  MoreHoriz,
  NavArrowRight,
  Play,
  PlaylistPlus,
  PlaylistPlay,
  Refresh,
  Sort,
  Trash,
  WarningTriangle,
} from 'iconoir-react';
import { KeyboardSensor, PointerSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { SortableQueueList } from '../SortableQueueList';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import {
  ABSPIEL_INACTIVE_HINT,
  abspielBadgeText,
  deriveDashboardView,
  formatClock,
  pipelineStatus,
  renderPlanText,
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
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[11px] text-zinc-300">
      <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
      <span>{label}</span>
      <span className="font-mono tabular-nums text-zinc-100">{count}</span>
    </span>
  );
}

/** Pipeline badge + render plan + ETA + Abspielzeitraum for one Beitrag. */
function PipelineMeta({
  beitrag,
  isLive,
  isNotfall,
  startMs,
  fensterStart,
  fensterEnde,
  inaktivText,
}: {
  beitrag: Beitrag;
  isLive: boolean;
  isNotfall: boolean;
  startMs: number | undefined;
  fensterStart: string;
  fensterEnde: string;
  inaktivText?: string | null;
}) {
  const info = pipelineStatus(beitrag);
  const plan = renderPlanText(beitrag, fensterStart, fensterEnde);
  const zeitraum = formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis);
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[11px] text-zinc-300">
          <span className={cn('size-1.5 shrink-0 rounded-full', info.dot)} aria-hidden="true" />
          <span>{info.label}</span>
        </span>
        {isLive && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[11px] text-emerald-200">
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>Läuft gerade</span>
          </span>
        )}
        {isNotfall && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-[11px] text-amber-200">
            <span className="size-1.5 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
            <span>Notfall</span>
          </span>
        )}
        {inaktivText && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[11px] text-zinc-300">
            <span className="size-1.5 shrink-0 rounded-full bg-zinc-500" aria-hidden="true" />
            <span>{inaktivText}</span>
          </span>
        )}
      </div>
      {(plan || zeitraum || startMs !== undefined) && (
        <div className="flex flex-col gap-0.5 text-[11px] text-zinc-500">
          {plan && <span>Render: {plan}</span>}
          {startMs !== undefined && !isLive && (
            <span className="font-mono tabular-nums">frühestens {formatClock(startMs)} Uhr</span>
          )}
          {zeitraum && <span>Abspielzeitraum: {zeitraum}</span>}
        </div>
      )}
    </>
  );
}

/**
 * „Queue“ tab: render status overview, drag-free sort mode (batched `putQueue`), per-item
 * action sheet and the collapsible “Noch nicht in der Wiedergabe” section.
 */
export function AdminMobileQueue({ controller }: AdminMobileQueueProps) {
  const [sorting, setSorting] = useState(false);
  const [draftOrder, setDraftOrder] = useState<string[]>([]);
  /** Queue as it was when sort mode began; the draft is based on it. */
  const initialOrderRef = useRef<string[]>([]);
  const [actionTarget, setActionTarget] = useState<Beitrag | null>(null);
  const [dateTarget, setDateTarget] = useState<Beitrag | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [rerenderAllOpen, setRerenderAllOpen] = useState(false);
  // `null` = follow the default (expanded only when the queue is empty).
  const [notInQueueOpen, setNotInQueueOpen] = useState<boolean | null>(null);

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
  const notfallId = dashboard.einstellungen.notfallBeitragId;
  const notInQueueExpanded = notInQueueOpen ?? queueItems.length === 0;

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
    if (b.renderStatus !== 'fertig' && b.renderStatus !== 'laeuft') {
      items.push({
        id: 'render',
        label: b.renderStatus === 'fehler' ? 'Erneut versuchen' : 'Sofort rendern',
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
        label: 'Aus Warteschlange entfernen',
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

  const canSofortRendern = (b: Beitrag) => b.renderStatus !== 'fertig' && b.renderStatus !== 'laeuft';
  const sofortRendernLabel = (b: Beitrag) => (b.renderStatus === 'fehler' ? 'Erneut versuchen' : 'Sofort rendern');

  return (
    <div className="flex flex-col gap-3">
      {/* Header */}
      <div className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-center gap-2 text-[15px] font-semibold text-zinc-100">
            <PlaylistPlay className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className="truncate">Warteschlange</span>
            <span className="font-mono text-[12px] font-normal tabular-nums text-zinc-500">{queueItems.length}</span>
          </h2>
          <button
            type="button"
            disabled={controller.busy || sorting || queueItems.length <= 1}
            onClick={enterSort}
            className={adminMobileUi.btnSecondary}
          >
            <Sort className="size-4" aria-hidden="true" />
            <span>Sortieren</span>
          </button>
        </div>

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

      {sorting ? (
        <>
          <p className="text-[12px] leading-snug text-zinc-500">
            Reihenfolge am Griff ziehen oder mit den Pfeilen anpassen. Gespeichert wird erst mit „Fertig“.
          </p>
          <SortableQueueList
            ids={draftOrder.filter((id) => queueItems.some((q) => q.beitrag.id === id))}
            sensors={sortSensors}
            isDisabled={() => controller.busy}
            onReorder={setDraftOrder}
            label="Wiedergabe-Reihenfolge"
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
                      <Drag className="size-5" aria-hidden="true" />
                    </button>
                    <span className="w-7 shrink-0 font-mono text-[13px] font-semibold tabular-nums text-zinc-400">
                      {index + 1}.
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</p>
                      <p className="truncate text-[12px] text-zinc-400">
                        {b.einreicherName} · <span className="font-mono tabular-nums">{b.dauer.toFixed(1)} s</span>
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
      ) : (
        <>
          {queueItems.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/10 px-4 py-6 text-center text-[13px] text-zinc-500">
              Die Warteschlange ist leer. Fertig gerenderte Beiträge erscheinen hier automatisch.
            </p>
          ) : (
            <ol className="flex flex-col gap-2.5" aria-label="Wiedergabe-Reihenfolge">
              {queueItems.map(({ beitrag: b }, index) => (
                <li key={b.id} className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 w-7 shrink-0 font-mono text-[13px] font-semibold tabular-nums text-zinc-400">
                      #{index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</p>
                      <p className="truncate text-[12px] text-zinc-400">
                        Von {b.einreicherName} ·{' '}
                        <span className="font-mono tabular-nums">{b.dauer.toFixed(1)} s</span>
                      </p>
                    </div>
                  </div>

                  <PipelineMeta
                    beitrag={b}
                    isLive={view.jetztLaufend.currentPlayingId === b.id}
                    isNotfall={notfallId === b.id}
                    startMs={view.etaById.get(b.id)}
                    fensterStart={view.fensterStart}
                    fensterEnde={view.fensterEnde}
                    inaktivText={abspielBadgeText(b, view.abspielStatusById.get(b.id))}
                  />

                  <div className="flex items-center gap-2">
                    {b.renderStatus === 'fertig' && (
                      <button
                        type="button"
                        disabled={controller.busy || view.abspielStatusById.get(b.id) !== 'aktiv'}
                        title={view.abspielStatusById.get(b.id) !== 'aktiv' ? ABSPIEL_INACTIVE_HINT : undefined}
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

          {view.notInQueue.length > 0 && (
            <section className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={notInQueueExpanded}
                onClick={() => setNotInQueueOpen(!notInQueueExpanded)}
                className="flex min-h-[44px] w-full touch-manipulation items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#09090b] px-3.5 text-left transition-colors active:bg-white/[0.06]"
              >
                <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-zinc-200">
                  <NavArrowRight
                    className={cn('size-4 shrink-0 text-zinc-400 transition-transform', notInQueueExpanded && 'rotate-90')}
                    aria-hidden="true"
                  />
                  <span className="truncate">Noch nicht in der Wiedergabe</span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500">{view.notInQueue.length}</span>
                </span>
              </button>

              {notInQueueExpanded && (
                <ul className="flex flex-col gap-2.5" aria-label="Noch nicht in der Wiedergabe">
                  {view.notInQueue.map((b) => (
                    <li key={b.id} className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
                      <div className="min-w-0">
                        <p className="line-clamp-2 text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</p>
                        <p className="truncate text-[12px] text-zinc-400">
                          Von {b.einreicherName} ·{' '}
                          <span className="font-mono tabular-nums">{b.dauer.toFixed(1)} s</span>
                        </p>
                      </div>

                      <PipelineMeta
                        beitrag={b}
                        isLive={false}
                        isNotfall={notfallId === b.id}
                        startMs={undefined}
                        fensterStart={view.fensterStart}
                        fensterEnde={view.fensterEnde}
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        {b.renderStatus === 'fertig' && (
                          <button
                            type="button"
                            disabled={controller.busy}
                            onClick={() => void controller.handleAddToQueue(b.id)}
                            className={adminMobileUi.btnPrimary}
                          >
                            <PlaylistPlus className="size-4" aria-hidden="true" />
                            <span>In Warteschlange</span>
                          </button>
                        )}
                        {canSofortRendern(b) && (
                          <button
                            type="button"
                            disabled={controller.busy}
                            onClick={() => void controller.handleSofortRendern(b.id)}
                            className={adminMobileUi.btnSecondary}
                          >
                            <Refresh className="size-4" aria-hidden="true" />
                            <span>{sofortRendernLabel(b)}</span>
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
        busy={controller.busy}
        onSave={async (von, bis) => {
          if (!dateTarget) return;
          const ok = await controller.handleSaveBeitragDates(dateTarget.id, von, bis);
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
