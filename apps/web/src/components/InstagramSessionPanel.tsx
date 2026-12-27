import { useState, type FormEvent } from 'react';
import type { AdminInstagramOverviewResponse, InstagramProviderMode } from '@videowand/shared';
import { FloppyDisk, Refresh, Trash } from 'iconoir-react';
import {
  SESSION_MIN_POLL_MINUTES,
  dummySessionBadge,
  type InstagramStoriesController,
} from '../hooks/useInstagramStoriesController';
import { cn, ui } from '../lib/ui';
import { adminMobileUi } from './admin/mobile/adminMobileUi';

type Variant = 'desktop' | 'mobile';

const STYLES = {
  desktop: {
    card: 'bg-[#111114] border border-white/10 rounded-lg p-4',
    title: 'text-[14px] font-semibold text-zinc-100',
    text: 'text-[12px]',
    label: ui.label,
    input: ui.input,
    primary: ui.primary,
    secondary: ui.secondary,
    danger: ui.dangerGhost,
    segment: 'h-11 sm:h-8 rounded-md px-3 text-[13px] font-medium cursor-pointer',
  },
  mobile: {
    card: adminMobileUi.card,
    title: 'text-[14px] font-semibold text-zinc-100',
    text: 'text-[13px] leading-snug',
    label: adminMobileUi.sectionLabel,
    input: adminMobileUi.input,
    primary: cn(adminMobileUi.btnPrimary, 'w-full'),
    secondary: cn(adminMobileUi.btnSecondary, 'w-full'),
    danger: cn(adminMobileUi.btnDanger, 'w-full'),
    segment: 'min-h-[44px] rounded-lg px-2 text-[13px] font-semibold touch-manipulation',
  },
} as const;

const MODES: ReadonlyArray<{ id: InstagramProviderMode; label: string; missing: string }> = [
  {
    id: 'meta',
    label: 'Meta API (Offiziell)',
    missing: 'Auf dem Server fehlen IG_APP_ID, IG_APP_SECRET, IG_TOKEN_ENCRYPTION_KEY und PUBLIC_BASE_URL.',
  },
  {
    id: 'session',
    label: 'Dummy-Account (Session-Cookie)',
    missing: 'Auf dem Server fehlt IG_TOKEN_ENCRYPTION_KEY.',
  },
];

/** Umschalter zwischen offizieller Meta API und Dummy-Account; nicht konfigurierte Modi sind gesperrt. */
export function InstagramModeSwitch({
  overview,
  busy,
  onChange,
  variant,
}: {
  overview: AdminInstagramOverviewResponse;
  busy: boolean;
  onChange: (mode: InstagramProviderMode) => void;
  variant: Variant;
}) {
  const configured = { meta: overview.metaConfigured, session: overview.sessionConfigured };
  return (
    <div
      role="group"
      aria-label="Instagram-Anbindung"
      className={cn(
        'grid grid-cols-1 gap-1 rounded-xl border border-white/10 bg-[#111114] p-1 min-[400px]:grid-cols-2',
        variant === 'desktop' && 'rounded-lg sm:w-fit',
      )}
    >
      {MODES.map(({ id, label, missing }) => {
        const active = overview.settings.providerMode === id;
        return (
          // Der Hinweis hängt am Rahmen, weil gesperrte Knöpfe keinen Tooltip zeigen.
          <span key={id} title={configured[id] ? undefined : missing} className="flex">
            <button
              type="button"
              aria-pressed={active}
              aria-description={configured[id] ? undefined : missing}
              disabled={busy || !configured[id]}
              onClick={() => onChange(id)}
              className={cn(
                STYLES[variant].segment,
                'w-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:pointer-events-none disabled:opacity-40',
                active ? 'bg-white text-black' : 'text-zinc-300 hover:bg-white/[0.06] active:bg-white/[0.06]',
              )}
            >
              {label}
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** Globale Session des Dummy-Accounts: Status, Cookie-Eingabe, Test und Löschen. Zeigt den Cookie nie an. */
export function InstagramSessionPanel({
  overview,
  busy,
  controller,
  variant,
}: {
  overview: AdminInstagramOverviewResponse;
  busy: boolean;
  controller: Pick<InstagramStoriesController, 'handleSaveDummySession' | 'handleTestDummySession' | 'setPendingAction'>;
  variant: Variant;
}) {
  const [cookie, setCookie] = useState('');
  const styles = STYLES[variant];
  const session = overview.dummySession;
  const badge = dummySessionBadge(session);
  const halted = session.status === 'expired' || session.status === 'checkpoint';
  const locked = busy || !overview.sessionConfigured;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (locked || !cookie.trim()) return;
    if (await controller.handleSaveDummySession(cookie.trim())) setCookie('');
  };

  return (
    <section aria-label="Dummy-Account-Session" className={cn(styles.card, 'flex flex-col gap-3')}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={styles.title}>Dummy-Account-Session</h3>
        <span className={ui.badge}>
          <span className={cn('size-1.5 rounded-full', badge.dot)} aria-hidden="true" />
          <span>{badge.label}</span>
        </span>
        {session.username && <span className={cn(styles.text, 'text-zinc-400')}>@{session.username}</span>}
      </div>

      {session.error && <p className={cn(styles.text, 'break-words text-red-400')}>{session.error}</p>}
      {halted && (
        <p className={cn(styles.text, 'text-amber-200')}>
          Der automatische Abruf ist angehalten, bis ein neuer Cookie gespeichert ist oder der Test gelingt. Bereits
          geladene Stories laufen bis zu ihrem Ablauf weiter.
        </p>
      )}
      {overview.settings.pollIntervalMinutes < SESSION_MIN_POLL_MINUTES && (
        <p className={cn(styles.text, 'text-amber-200')}>
          Abgerufen wird alle {overview.settings.pollIntervalMinutes} Min. Für den Dummy-Account sind mindestens{' '}
          {SESSION_MIN_POLL_MINUTES} Min. empfohlen, sonst drosselt Instagram schneller.
        </p>
      )}

      <form className="flex flex-col gap-2" onSubmit={(e) => void submit(e)}>
        <label className="flex flex-col gap-1.5">
          <span className={styles.label}>Session-Cookie (sessionid oder ganze Cookie-Zeile)</span>
          <input
            type="password"
            value={cookie}
            disabled={locked}
            onChange={(e) => setCookie(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={styles.input}
          />
        </label>
        <ol className={cn(styles.text, 'list-decimal space-y-1 pl-5 text-zinc-400')}>
          <li>Im Browser auf instagram.com mit einem reinen Dummy-Account anmelden (keinen persönlichen Account nutzen) und angemeldet bleiben.</li>
          <li>Entwicklertools (F12) → Netzwerk-Tab öffnen, Seite neu laden und eine Anfrage an instagram.com anklicken.</li>
          <li>Den gesamten Request-Header „cookie“ (inkl. sessionid, csrftoken, mid, datr) kopieren und hier einfügen (alternativ reicht auch nur der Wert von „sessionid“).</li>
        </ol>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={locked || !cookie.trim()} className={styles.primary}>
            <FloppyDisk className="size-3.5" aria-hidden="true" />
            <span>Speichern & testen</span>
          </button>
          <button
            type="button"
            disabled={locked || !session.configured}
            onClick={controller.handleTestDummySession}
            className={styles.secondary}
          >
            <Refresh className="size-3.5" aria-hidden="true" />
            <span>Verbindung testen</span>
          </button>
          <button
            type="button"
            disabled={busy || !session.configured}
            onClick={() => controller.setPendingAction({ kind: 'delete-session' })}
            className={styles.danger}
          >
            <Trash className="size-3.5" aria-hidden="true" />
            <span>Session löschen</span>
          </button>
        </div>
      </form>
    </section>
  );
}
