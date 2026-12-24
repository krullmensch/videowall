import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogOut, MoreHoriz, Refresh, Upload, WarningTriangle, Xmark } from 'iconoir-react';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import type { Tab } from '../../../lib/adminFormat';
import { cn } from '../../../lib/ui';
import { useMobileStudioChrome } from '../../mobile/MobileChromeContext';
import { showToast } from '../../ui/Toaster';
import { AdminActionSheet, AdminConfirmSheet } from './AdminMobileSheets';
import { AdminMobileEingang } from './AdminMobileEingang';
import { AdminMobileLive } from './AdminMobileLive';
import { AdminMobileMore } from './AdminMobileMore';
import { AdminMobileQueue } from './AdminMobileQueue';
import { AdminMobileStories } from './AdminMobileStories';
import { AdminMobileTabBar, type AdminMobileTab } from './AdminMobileTabBar';

export interface AdminMobileShellProps {
  controller: AdminDashboardController;
}

const TAB_TITLES: Record<AdminMobileTab, string> = {
  live: 'Live',
  eingang: 'Eingang',
  queue: 'Beiträge',
  stories: 'Stories',
  mehr: 'Mehr',
};

/**
 * Maps the mobile tab onto the shared controller tab:
 * - Live/Eingang/Beiträge → `uebersicht` (5 s polling stays active, paused by preview/sort state)
 * - Stories → `instagram` (no polling; refresh also reloads Instagram)
 * - Mehr → `einstellungen` (no polling)
 */
function controllerTabFor(tab: AdminMobileTab): Tab {
  if (tab === 'stories') return 'instagram';
  if (tab === 'mehr') return 'einstellungen';
  return 'uebersicht';
}

const iconBtn =
  'inline-flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-xl text-zinc-300 transition-colors active:bg-white/[0.08] disabled:opacity-40 disabled:pointer-events-none';

/** Mobile admin: top bar, global banners, scrolling tab body and pinned bottom tab bar. */
export function AdminMobileShell({ controller }: AdminMobileShellProps) {
  const calibrationActive = controller.dashboard?.kalibrierungAktiv === true;
  // Behind the moderation sheet the banner is out of reach; closing the sheet loads the update anyway.
  const showPendingBanner = controller.pendingDashboardUpdate && !controller.mobilePreviewOpen;
  // Top bar (3.5rem) plus 3.25rem for each pinned banner.
  const bannerCount = Number(calibrationActive) + Number(showPendingBanner);
  const toasterTop = `calc(env(safe-area-inset-top, 0px) + ${3.5 + 3.25 * bannerCount}rem)`;
  useMobileStudioChrome(true, toasterTop);
  const navigate = useNavigate();

  const {
    dashboard,
    tab: controllerTab,
    setTab: setControllerTab,
    notice,
    setNotice,
    error,
    setError,
    busy,
  } = controller;

  const [mobileTab, setMobileTab] = useState<AdminMobileTab>(() => {
    if (controller.tab === 'instagram') return 'stories';
    if ((controller.dashboard?.eingang.length ?? 0) > 0) return 'eingang';
    return 'live';
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [pendingTab, setPendingTab] = useState<AdminMobileTab | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  /** Switches the visible tab and the controller tab in the same render. */
  const applyTab = useCallback(
    (next: AdminMobileTab) => {
      setMobileTab(next);
      setControllerTab(controllerTabFor(next));
    },
    [setControllerTab],
  );

  // Align the controller tab with the initial mobile tab (e.g. after a desktop → mobile resize).
  useEffect(() => {
    setControllerTab(controllerTabFor(mobileTab));
  }, []);

  // OAuth return (`?oauth=…`) switches the controller to Instagram → follow on mobile.
  useEffect(() => {
    if (controllerTab === 'instagram') setMobileTab('stories');
  }, [controllerTab]);

  // Forward success notices to the global toaster.
  useEffect(() => {
    if (!notice) return;
    showToast({ id: 'admin-mobile-notice', title: notice, durationMs: 4500 });
    setNotice(null);
  }, [notice, setNotice]);

  const settingsDirty = (() => {
    if (!dashboard) return false;
    const saved = dashboard.einstellungen;
    const rotationsDiffer = ([0, 1, 2] as const).some(
      (i) => controller.rotations[i] !== saved.drehungProMonitor[i],
    );
    return (
      controller.bezelChanged ||
      controller.fpsChanged ||
      (controller.notfallId || null) !== (saved.notfallBeitragId ?? null) ||
      controller.renderStart !== saved.renderFensterStart ||
      controller.renderEnde !== saved.renderFensterEnde ||
      controller.archivZiel !== saved.archivZiel ||
      rotationsDiffer
    );
  })();

  const requestTabSwitch = (next: AdminMobileTab) => {
    if (next === mobileTab) return;
    if (mobileTab === 'mehr' && settingsDirty) {
      setPendingTab(next);
      return;
    }
    applyTab(next);
  };

  const discardSettingsAndSwitch = () => {
    const target = pendingTab;
    controller.handleDiscardSettings();
    setPendingTab(null);
    if (target) applyTab(target);
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await controller.handleRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  if (!dashboard) return null;

  const online = dashboard.jetztLaeuft.online;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-black text-zinc-50">
      {/* ── Top bar ─────────────────────────────────────────────────────── */}
      <div className="shrink-0 pt-[env(safe-area-inset-top,0px)] border-b border-white/10 bg-black">
        <div className="h-12 flex items-center gap-2 px-3">
          <span className="size-2.5 shrink-0 rounded-[3px] bg-white" aria-hidden="true" />
          <h1 className="min-w-0 flex-1 truncate text-[16px] font-semibold tracking-tight text-zinc-50">
            {TAB_TITLES[mobileTab]}
          </h1>
          <span
            className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-400"
            title={online ? 'Wand online' : 'Wand offline'}
          >
            <span
              className={cn('size-2 rounded-full', online ? 'bg-emerald-400' : 'bg-red-400')}
              aria-hidden="true"
            />
            <span>{online ? 'Online' : 'Offline'}</span>
          </span>
          <button
            type="button"
            aria-label="Aktualisieren"
            title="Aktualisieren"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className={iconBtn}
          >
            <Refresh className={cn('size-5', refreshing && 'animate-spin')} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Admin-Menü"
            title="Admin-Menü"
            onClick={() => setMenuOpen(true)}
            className={iconBtn}
          >
            <MoreHoriz className="size-5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ── Global calibration banner ───────────────────────────────────── */}
      {calibrationActive && (
        <div
          role="status"
          aria-label="Testbild aktiv"
          className="shrink-0 flex items-center gap-2 border-b border-amber-400/30 bg-amber-400/15 px-3 py-1"
        >
          <WarningTriangle className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-amber-100">Testbild aktiv</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void controller.handleToggleCalibration(false)}
            className="inline-flex min-h-[44px] shrink-0 touch-manipulation items-center justify-center rounded-lg px-3 text-[13px] font-semibold text-amber-100 transition-colors active:bg-amber-400/20 disabled:opacity-40 disabled:pointer-events-none"
          >
            Beenden
          </button>
        </div>
      )}

      {/* ── Deferred update banner ──────────────────────────────────────── */}
      {showPendingBanner && (
        <div
          role="status"
          aria-label="Neue Änderungen verfügbar"
          className="shrink-0 flex items-center gap-2 border-b border-sky-400/30 bg-sky-400/10 px-3 py-1"
        >
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-sky-100">Neue Änderungen verfügbar</span>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex min-h-[44px] shrink-0 touch-manipulation items-center justify-center rounded-lg px-3 text-[13px] font-semibold text-sky-100 transition-colors active:bg-sky-400/20 disabled:opacity-40 disabled:pointer-events-none"
          >
            Aktualisieren
          </button>
        </div>
      )}

      {/* ── Error banner ────────────────────────────────────────────────── */}
      {error && (
        <div
          role="alert"
          className="shrink-0 flex items-start gap-2 border-b border-red-500/30 bg-red-500/15 pl-3"
        >
          <p className="min-w-0 flex-1 break-words py-3 text-[13px] leading-snug text-red-200">{error}</p>
          <button
            type="button"
            aria-label="Fehlermeldung schließen"
            onClick={() => setError(null)}
            className="inline-flex size-11 shrink-0 touch-manipulation items-center justify-center text-red-200 active:bg-red-500/20"
          >
            <Xmark className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* ── Body ────────────────────────────────────────────────────────── */}
      <main className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain px-3.5 py-3.5">
        {mobileTab === 'live' && (
          <AdminMobileLive controller={controller} onOpenMehr={() => requestTabSwitch('mehr')} />
        )}
        {mobileTab === 'eingang' && <AdminMobileEingang controller={controller} />}
        {mobileTab === 'queue' && <AdminMobileQueue controller={controller} />}
        {mobileTab === 'stories' && <AdminMobileStories controller={controller} />}
        {mobileTab === 'mehr' && <AdminMobileMore controller={controller} />}
      </main>

      <AdminMobileTabBar
        activeTab={mobileTab}
        onSelectTab={requestTabSwitch}
        eingangCount={dashboard.eingang.length}
        queueCount={dashboard.queue.length}
      />

      <AdminActionSheet
        open={menuOpen}
        onOpenChange={setMenuOpen}
        title="Verwaltung"
        items={[
          {
            id: 'upload',
            label: 'Zur Upload-Seite',
            icon: <Upload className="size-5" aria-hidden="true" />,
            onSelect: () => navigate('/'),
          },
          {
            id: 'logout',
            label: 'Abmelden',
            icon: <LogOut className="size-5" aria-hidden="true" />,
            destructive: true,
            onSelect: () => setLogoutOpen(true),
          },
        ]}
      />

      <AdminConfirmSheet
        open={logoutOpen}
        onOpenChange={setLogoutOpen}
        title="Abmelden?"
        description="Du wirst aus der Verwaltung abgemeldet."
        confirmLabel="Abmelden"
        destructive
        onConfirm={async () => {
          setLogoutOpen(false);
          await controller.handleLogout();
        }}
      />

      <AdminConfirmSheet
        open={pendingTab !== null}
        onOpenChange={(next) => {
          if (!next) setPendingTab(null);
        }}
        title="Ungespeicherte Einstellungen"
        description="Du hast Einstellungen geändert, aber noch nicht gespeichert. Beim Wechseln gehen die Änderungen verloren."
        confirmLabel="Verwerfen & wechseln"
        cancelLabel="Hier bleiben"
        destructive
        onConfirm={discardSettingsAndSwitch}
      />
    </div>
  );
}
