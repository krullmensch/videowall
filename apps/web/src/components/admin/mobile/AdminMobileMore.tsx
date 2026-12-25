import { useId, useMemo, useState, type ReactNode } from 'react';
import {
  ARCHIV_STATUS_LABELS,
  deriveDashboardView,
  formatBytes,
  formatCleanupSummary,
} from '../../../lib/adminFormat';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import type { Beitrag } from '@videowand/shared';
import { ControlSlider, Download, Refresh, RotateCameraLeft, RotateCameraRight, Trash, Undo, WarningTriangle } from 'iconoir-react';
import { cn } from '../../../lib/ui';
import { ProgressBarSwitch } from '../ProgressBarSwitch';
import { RenderWindowSwitch } from '../RenderWindowSwitch';
import { CalibrationPanel } from '../../CalibrationPanel';
import { AdminActionSheet, AdminConfirmSheet, type AdminActionSheetItem } from './AdminMobileSheets';
import { adminMobileUi } from './adminMobileUi';

export interface AdminMobileMoreProps {
  controller: AdminDashboardController;
}

/** Field labels at 12 px: the shared recipe is smaller. */
const labelCls = cn(adminMobileUi.sectionLabel, 'text-[12px]');

const badgeCls =
  'inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 text-[12px] text-zinc-300 whitespace-nowrap';

function Disclosure({
  open,
  onToggle,
  title,
  children,
}: {
  open: boolean;
  onToggle: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={adminMobileUi.cardInner}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(!open)}
        className="flex min-h-[44px] w-full touch-manipulation items-center justify-between gap-2 text-left"
      >
        <span className="text-[14px] font-medium text-zinc-100">{title}</span>
        <svg
          viewBox="0 0 16 16"
          className={cn('size-4 shrink-0 text-zinc-400 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <div className="mt-2 flex flex-col gap-3">{children}</div>}
    </div>
  );
}

function MonitorRotationRow({
  index,
  value,
  busy,
  onChange,
}: {
  index: 1 | 2 | 3;
  value: 'cw' | 'ccw';
  busy: boolean;
  onChange: (index: 1 | 2 | 3, rotation: 'cw' | 'ccw') => void;
}) {
  const options = [
    { id: 'cw' as const, label: '90° rechts (cw)', Icon: RotateCameraRight },
    { id: 'ccw' as const, label: '90° links (ccw)', Icon: RotateCameraLeft },
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] text-zinc-300">Monitor {index}</span>
      <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-[#111114] p-0.5" role="group" aria-label={`Drehung Monitor ${index}`}>
        {options.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-pressed={value === id}
            disabled={busy}
            onClick={() => onChange(index, id)}
            className={cn(
              'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md px-3 text-[13px] font-medium touch-manipulation transition-colors disabled:opacity-40 disabled:pointer-events-none',
              value === id ? 'bg-white text-black' : 'text-zinc-300 active:bg-white/[0.06]',
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function AdminMobileMore({ controller }: AdminMobileMoreProps) {
  const {
    dashboard,
    busy,
    rotations,
    setRotations,
    markSettingsDirty,
    bezelPx,
    setBezelPx,
    bezelChanged,
    fps,
    setFps,
    fpsChanged,
    notfallId,
    setNotfallId,
    renderStart,
    setRenderStart,
    renderEnde,
    setRenderEnde,
    archivZiel,
    cleanupResult,
  } = controller;

  const instantHeadingId = useId();
  const [calibrationConfirmOpen, setCalibrationConfirmOpen] = useState(false);
  /** Which save waits for the confirmation that everything gets rendered again. */
  const [rerenderConfirm, setRerenderConfirm] = useState<'kalibrierung' | 'einstellungen' | null>(null);
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [extendedOpen, setExtendedOpen] = useState(false);
  const [calibrationPanelOpen, setCalibrationPanelOpen] = useState(false);
  const [archivMenuFor, setArchivMenuFor] = useState<Beitrag | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Beitrag | null>(null);
  const [pathOpenFor, setPathOpenFor] = useState<string | null>(null);

  const view = useMemo(() => (dashboard ? deriveDashboardView(dashboard) : null), [dashboard]);
  const finishedBeitraege = view?.finishedBeitraege ?? [];
  const archiveCount = dashboard ? dashboard.archivierte.length + dashboard.abgelehnte.length : 0;
  const allArchiv = dashboard ? [...dashboard.archivierte, ...dashboard.abgelehnte] : [];

  if (!dashboard || !view) {
    return (
      <div className={cn(adminMobileUi.card, 'text-center text-[13px] text-zinc-500')}>Lade…</div>
    );
  }

  const calibrationActive = Boolean(dashboard.kalibrierungAktiv);
  const savedRotations = dashboard.einstellungen.drehungProMonitor;
  const rotationsDirty = rotations.some((r, i) => r !== savedRotations[i]);
  const savedBezelPx = dashboard.einstellungen.bezelPx;
  const bezelValid = Number.isInteger(Number(bezelPx)) && Number(bezelPx) >= 0 && Number(bezelPx) <= 500;
  const bezelPatch = bezelChanged ? { bezelPx: Number(bezelPx) } : {};
  const rerenderChanges = [
    ...(bezelChanged ? [`Steg-Abstand ${savedBezelPx} → ${Number(bezelPx)} px`] : []),
    ...(fpsChanged && rerenderConfirm === 'einstellungen'
      ? [`Bildrate ${dashboard.einstellungen.fps} → ${Number(fps)} FPS`]
      : []),
  ].join(', ');

  // Only the fields of the Einstellungen form: rotation and Steg-Abstand belong to the calibration card,
  // which has its own save button and hint.
  const saved = dashboard.einstellungen;
  const formDirty =
    controller.settingsDirty &&
    (fpsChanged ||
      (notfallId || null) !== (saved.notfallBeitragId ?? null) ||
      renderStart !== saved.renderFensterStart ||
      renderEnde !== saved.renderFensterEnde ||
      archivZiel !== saved.archivZiel);

  const changeRotation = (index: 1 | 2 | 3, rotation: 'cw' | 'ccw') => {
    const next = [...rotations] as typeof rotations;
    next[index - 1] = rotation;
    setRotations(next);
    markSettingsDirty();
  };

  const saveKalibrierung = async () => {
    setRerenderConfirm(null);
    const saved = dashboard.einstellungen;
    const nothingElseDirty =
      !fpsChanged &&
      (notfallId || null) === saved.notfallBeitragId &&
      renderStart === saved.renderFensterStart &&
      renderEnde === saved.renderFensterEnde &&
      archivZiel === saved.archivZiel;
    await controller.handleSavePartialSettings(
      { drehungProMonitor: rotations, ...bezelPatch },
      bezelChanged ? 'Kalibrierung gespeichert.' : 'Monitor-Drehungen gespeichert.',
      { complete: nothingElseDirty },
    );
  };

  const requestEnableCalibration = () => setCalibrationConfirmOpen(true);

  const saveEinstellungen = async () => {
    setRerenderConfirm(null);
    await controller.handleSavePartialSettings(
      {
        notfallBeitragId: notfallId || null,
        renderFensterStart: renderStart,
        renderFensterEnde: renderEnde,
        archivZiel,
        drehungProMonitor: rotations,
        ...bezelPatch,
        ...(fpsChanged ? { fps: Number(fps) } : {}),
      },
      'Einstellungen gespeichert.',
      { complete: true },
    );
  };

  const archivMenuItems: AdminActionSheetItem[] =
    archivMenuFor === null
      ? []
      : [
          ...(archivMenuFor.status === 'abgelehnt'
            ? [
                {
                  id: 'restore',
                  label: 'Zurück in Eingang',
                  icon: <Undo className="size-4" aria-hidden="true" />,
                  onSelect: () => {
                    void controller.handleRestore(archivMenuFor.id);
                  },
                } satisfies AdminActionSheetItem,
              ]
            : []),
          ...(dashboard.archiveConfigured && archivMenuFor.archivStatus === 'warte_auf_video'
            ? [
                {
                  id: 'no-video',
                  label: 'Ohne Video exportieren',
                  icon: <Download className="size-4" aria-hidden="true" />,
                  onSelect: () => {
                    void controller.handleExportNoVideo(archivMenuFor.id);
                  },
                } satisfies AdminActionSheetItem,
              ]
            : []),
          ...(dashboard.archiveConfigured &&
          (archivMenuFor.archivStatus === 'fehler' ||
            (archivMenuFor.status === 'archiviert' && archivMenuFor.archivStatus !== 'exportiert'))
            ? [
                {
                  id: 'retry',
                  label: 'Export erneut versuchen',
                  icon: <Refresh className="size-4" aria-hidden="true" />,
                  onSelect: () => {
                    void controller.handleRetryExport(archivMenuFor.id);
                  },
                } satisfies AdminActionSheetItem,
              ]
            : []),
          {
            id: 'delete',
            label: 'Löschen',
            icon: <Trash className="size-4" aria-hidden="true" />,
            destructive: true,
            onSelect: () => {
              setDeleteTarget(archivMenuFor);
            },
          },
        ];

  return (
    <div className="flex flex-col gap-3">
      {/* ── Live-Kalibrierung ─────────────────────────────────────────────── */}
      <section className={adminMobileUi.card} aria-label="Live-Kalibrierung">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-zinc-100">
            <ControlSlider className="size-4 text-zinc-400" aria-hidden="true" />
            <span>Live-Kalibrierung</span>
          </h3>
          <span
            className={cn(
              badgeCls,
              calibrationActive && 'border-amber-400/30 bg-amber-400/10 text-amber-200',
            )}
          >
            <span
              className={cn('size-1.5 rounded-full', calibrationActive ? 'bg-amber-400' : 'bg-zinc-500')}
              aria-hidden="true"
            />
            <span>{calibrationActive ? 'Testbild aktiv' : 'Inaktiv'}</span>
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (calibrationActive) {
              void controller.handleToggleCalibration(false);
            } else {
              requestEnableCalibration();
            }
          }}
          className={cn(
            'mt-3 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-semibold touch-manipulation transition-colors disabled:opacity-40 disabled:pointer-events-none',
            calibrationActive
              ? 'bg-red-600 text-white active:bg-red-500'
              : 'bg-white text-black active:bg-zinc-200',
          )}
        >
          {calibrationActive ? 'Testbild beenden' : 'Testbild auf der Wand anzeigen'}
        </button>

        <label className="mt-3 flex flex-col gap-1.5">
          <span className={labelCls}>Steg-Abstand (px)</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={500}
            step={1}
            value={bezelPx}
            disabled={busy}
            aria-invalid={!bezelValid}
            onChange={(e) => {
              markSettingsDirty();
              setBezelPx(Number(e.target.value));
            }}
            className={adminMobileUi.input}
          />
        </label>
        {!bezelValid && (
          <p role="alert" className="mt-1.5 text-[13px] leading-snug text-red-400">
            Bitte eine ganze Zahl von 0 bis 500 eingeben.
          </p>
        )}

        <div className="mt-3 flex flex-col gap-2">
          {([1, 2, 3] as const).map((i) => (
            <MonitorRotationRow
              key={i}
              index={i}
              value={rotations[i - 1]}
              busy={busy}
              onChange={changeRotation}
            />
          ))}
        </div>

        {(rotationsDirty || bezelChanged) && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2">
            <WarningTriangle className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span className="text-[13px] font-medium text-amber-200">Ungespeichert</span>
          </div>
        )}
        {(rotationsDirty || bezelChanged) && (
          <button
            type="button"
            disabled={busy || !bezelValid}
            onClick={() => {
              if (bezelChanged) setRerenderConfirm('kalibrierung');
              else void saveKalibrierung();
            }}
            className={cn(adminMobileUi.btnPrimary, 'mt-2 min-h-[48px] w-full')}
          >
            <span>{bezelChanged ? 'Kalibrierung speichern' : 'Drehungen speichern'}</span>
          </button>
        )}

        <div className="mt-2">
          <Disclosure open={calibrationPanelOpen} onToggle={setCalibrationPanelOpen} title="Testbild-Vorschau">
            <CalibrationPanel
              bezelPx={bezelPx}
              rotations={rotations}
              active={calibrationActive}
              busy={busy}
              onToggle={(nextActive) => {
                if (nextActive) {
                  requestEnableCalibration();
                } else {
                  void controller.handleToggleCalibration(false);
                }
              }}
            />
          </Disclosure>
        </div>
      </section>

      {/* ── Einstellungen ─────────────────────────────────────────────────── */}
      <section className={adminMobileUi.card} aria-label="Einstellungen">
        <h3 className="text-[15px] font-semibold text-zinc-100">Einstellungen</h3>
        <div className="mt-3 flex flex-col gap-3">
          <div role="group" aria-labelledby={instantHeadingId} className={cn(adminMobileUi.cardInner, 'flex flex-col gap-3')}>
            <h4 id={instantHeadingId} className="text-[12px] font-semibold text-zinc-400">
              Wirkt sofort
            </h4>
            <ProgressBarSwitch controller={controller} />
            <RenderWindowSwitch controller={controller} />
          </div>

          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Notfall-Beitrag</span>
            <select
              value={notfallId}
              disabled={busy}
              onChange={(e) => {
                markSettingsDirty();
                setNotfallId(e.target.value);
              }}
              className={adminMobileUi.select}
            >
              <option value="">Kein Notfall-Beitrag</option>
              {finishedBeitraege.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.titel} ({b.einreicherName})
                </option>
              ))}
            </select>
          </label>

          {view.fenster.aktiv && (
            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1.5">
                <span className={labelCls}>Renderfenster Start</span>
                <input
                  type="time"
                  value={renderStart}
                  disabled={busy}
                  onChange={(e) => {
                    markSettingsDirty();
                    setRenderStart(e.target.value);
                  }}
                  className={adminMobileUi.input}
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={labelCls}>Renderfenster Ende</span>
                <input
                  type="time"
                  value={renderEnde}
                  disabled={busy}
                  onChange={(e) => {
                    markSettingsDirty();
                    setRenderEnde(e.target.value);
                  }}
                  className={adminMobileUi.input}
                />
              </label>
            </div>
          )}

          <Disclosure open={extendedOpen} onToggle={setExtendedOpen} title="Erweitert (FPS, Archivpfad)">
            <label className="flex flex-col gap-1.5">
              <span className={labelCls}>Bildrate (FPS)</span>
              <input
                type="number"
                inputMode="numeric"
                min={15}
                max={60}
                step={1}
                value={fps}
                disabled={busy}
                onChange={(e) => {
                  markSettingsDirty();
                  setFps(Number(e.target.value));
                }}
                className={adminMobileUi.input}
              />
              <span className="text-[12px] leading-snug text-amber-300/80">
                Hinweis: Geänderte FPS plant alle freigegebenen Beiträge zum erneuten Rendern ein.
              </span>
            </label>
            <div className="flex flex-col gap-1">
              <span className={labelCls}>Archiv-Zielordner</span>
              <div className={cn(adminMobileUi.cardInner, 'font-mono text-[13px] text-zinc-400')}>
                <span className="break-all">{archivZiel || '—'}</span>
              </div>
              <span className="text-[12px] text-zinc-500">Am Desktop bearbeiten</span>
            </div>
          </Disclosure>

          {formDirty && (
            <p role="status" className="-mb-1 text-[13px] font-medium text-amber-200">
              Ungespeicherte Änderungen
            </p>
          )}
          <button
            type="button"
            disabled={busy || !bezelValid}
            onClick={() => {
              if (fpsChanged || bezelChanged) {
                setRerenderConfirm('einstellungen');
              } else {
                void saveEinstellungen();
              }
            }}
            className={cn(adminMobileUi.btnPrimary, 'min-h-[48px] w-full')}
          >
            <span>Einstellungen speichern</span>
          </button>
        </div>
      </section>

      {/* ── Archiv & Abgelehnt ────────────────────────────────────────────── */}
      <section className={adminMobileUi.card} aria-label="Archiv & Abgelehnt">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-zinc-100">
            <span>Archiv &amp; Abgelehnt</span>
            <span className={badgeCls}>{archiveCount}</span>
          </h3>
          <button
            type="button"
            disabled={busy || archiveCount === 0}
            onClick={() => setPurgeConfirmOpen(true)}
            className={cn(adminMobileUi.btnDanger, 'min-h-[44px]')}
          >
            <span>Archiv leeren</span>
          </button>
        </div>

        {allArchiv.length === 0 ? (
          <p className="mt-3 text-[13px] text-zinc-500">Keine archivierten oder abgelehnten Beiträge.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {allArchiv.map((b) => {
              const archivBadge = b.archivStatus ? ARCHIV_STATUS_LABELS[b.archivStatus] : null;
              const pathOpen = pathOpenFor === b.id;
              return (
                <li key={b.id} className={adminMobileUi.cardInner}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <strong className="max-w-full truncate text-[14px] font-semibold text-zinc-100">
                          {b.titel}
                        </strong>
                        <span className={badgeCls}>{b.status}</span>
                        {archivBadge && (
                          <span className={badgeCls}>
                            <span className={cn('size-1.5 rounded-full', archivBadge.dot)} aria-hidden="true" />
                            <span>{archivBadge.label}</span>
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] text-zinc-500">({b.einreicherName})</p>
                      {b.status === 'abgelehnt' && b.ablehnungsgrund && (
                        <p className="mt-1 break-words text-[12px] leading-snug text-zinc-300">
                          Begründung: {b.ablehnungsgrund}
                        </p>
                      )}
                      {b.archivPfad && (
                        <button
                          type="button"
                          aria-expanded={pathOpen}
                          onClick={() => setPathOpenFor(pathOpen ? null : b.id)}
                          className="mt-1.5 inline-flex min-h-[32px] items-center gap-1 touch-manipulation text-[12px] text-zinc-400 active:text-zinc-200"
                        >
                          <span>{pathOpen ? 'Archivpfad ausblenden' : 'Archivpfad anzeigen'}</span>
                        </button>
                      )}
                      {pathOpen && b.archivPfad && (
                        <p className="mt-1 break-all font-mono text-[12px] text-zinc-500">
                          <code>{b.archivPfad}</code>
                        </p>
                      )}
                      {b.archivFehler && <p className="mt-1 text-[12px] text-red-400">{b.archivFehler}</p>}
                    </div>
                    <button
                      type="button"
                      aria-label={`Aktionen für ${b.titel}`}
                      disabled={busy}
                      onClick={() => setArchivMenuFor(b)}
                      className={adminMobileUi.btnIcon}
                    >
                      <svg viewBox="0 0 16 16" className="size-5" aria-hidden="true" fill="currentColor">
                        <circle cx="3" cy="8" r="1.3" />
                        <circle cx="8" cy="8" r="1.3" />
                        <circle cx="13" cy="8" r="1.3" />
                      </svg>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ── Speicher & Konto ──────────────────────────────────────────────── */}
      <section className={adminMobileUi.card} aria-label="Speicher & Konto">
        <h3 className="text-[15px] font-semibold text-zinc-100">Speicher &amp; Konto</h3>
        <dl className="mt-3 flex flex-col gap-1.5 text-[12px]">
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Server-Medien</dt>
            <dd className="font-mono tabular-nums text-zinc-300">
              {formatBytes(dashboard.speicher.serverBytes)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Mac-Player</dt>
            <dd className="font-mono tabular-nums text-zinc-300">
              {dashboard.speicher.macUsedBytes !== null && dashboard.speicher.macFreeBytes !== null
                ? `${formatBytes(dashboard.speicher.macUsedBytes)} belegt · ${formatBytes(dashboard.speicher.macFreeBytes)} frei`
                : 'Keine Daten vom Mac'}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Archiv</dt>
            <dd className="text-zinc-300">
              {dashboard.archiveConfigured ? 'Archiv-Mount aktiv' : 'Kein ARCHIVE_ROOT konfiguriert'}
            </dd>
          </div>
        </dl>

        <button
          type="button"
          disabled={busy}
          onClick={() => void controller.handleCleanupNow()}
          className={cn(adminMobileUi.btnSecondary, 'mt-3 min-h-[44px] w-full')}
        >
          <span>Alte Dateien aufräumen</span>
        </button>
        {cleanupResult && (
          <p className="mt-2 text-[12px] leading-snug text-zinc-400">{formatCleanupSummary(cleanupResult)}</p>
        )}

        <button
          type="button"
          onClick={() => setLogoutConfirmOpen(true)}
          className={cn(adminMobileUi.btnDanger, 'mt-4 min-h-[48px] w-full border-red-500/40')}
        >
          <span>Abmelden</span>
        </button>
      </section>

      {/* ── Bestätigungs-Sheets ───────────────────────────────────────────── */}
      <AdminConfirmSheet
        open={calibrationConfirmOpen}
        onOpenChange={setCalibrationConfirmOpen}
        title="Testbild aktivieren?"
        description="Das Kalibrierungs-Testbild ersetzt vorübergehend die öffentliche Videowand. Besucher sehen das Testbild, bis es beendet wird."
        confirmLabel="Testbild aktivieren"
        busy={busy}
        onConfirm={() => {
          setCalibrationConfirmOpen(false);
          void controller.handleToggleCalibration(true);
        }}
      />
      <AdminConfirmSheet
        open={rerenderConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setRerenderConfirm(null);
        }}
        title="Alles neu rendern?"
        description={`${rerenderChanges}: Dadurch werden alle freigegebenen Beiträge und Instagram-Stories neu gerendert. Das kann einige Zeit dauern.`}
        confirmLabel="Speichern & neu rendern"
        busy={busy}
        onConfirm={() => void (rerenderConfirm === 'kalibrierung' ? saveKalibrierung() : saveEinstellungen())}
      />
      <AdminConfirmSheet
        open={purgeConfirmOpen}
        onOpenChange={setPurgeConfirmOpen}
        title="Archiv & Abgelehnt endgültig löschen?"
        description="Alle archivierten und abgelehnten Beiträge sowie deren verbleibende Mediendateien auf dem Server werden sofort und unwiderruflich gelöscht. Bereits exportierte Archiv-Ordner bleiben erhalten."
        confirmLabel="Endgültig löschen"
        destructive
        busy={busy}
        onConfirm={() => {
          setPurgeConfirmOpen(false);
          void controller.handlePurgeArchiv();
        }}
      />
      <AdminConfirmSheet
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTarget ? `„${deleteTarget.titel}“ löschen?` : 'Beitrag löschen?'}
        description="Der Beitrag wird samt Medien aus Wiedergabe, Render-Liste und Speicher gelöscht."
        confirmLabel="Endgültig löschen"
        destructive
        busy={busy}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) {
            void controller.handleDeleteBeitrag(target.id, target.titel);
          }
        }}
      />
      <AdminConfirmSheet
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        title="Abmelden?"
        description="Ungespeicherte Einstellungen gehen verloren. Du kannst dich jederzeit wieder anmelden."
        confirmLabel="Abmelden"
        destructive
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          void controller.handleLogout();
        }}
      />

      {/* ── Archiv-Aktions-Sheet ──────────────────────────────────────────── */}
      <AdminActionSheet
        open={archivMenuFor !== null}
        onOpenChange={(open) => {
          if (!open) setArchivMenuFor(null);
        }}
        title={archivMenuFor?.titel ?? 'Beitrag'}
        items={archivMenuItems}
      />
    </div>
  );
}
