import { Link } from 'react-router-dom';

// TODO: URL der allgemeinen HSBI-Datenschutzerklärung eintragen
export const HSBI_DATENSCHUTZ_URL = '';

const H2 = 'text-[14px] font-semibold text-zinc-100';
const P = 'text-[13px] leading-relaxed text-zinc-300 text-pretty';

export function DatenschutzPage() {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8">
        <div
          role="note"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200"
        >
          Entwurf – Freigabe durch den Datenschutz der Hochschule ausstehend
        </div>

        <h1 className="text-[20px] font-semibold text-zinc-50">Datenschutz</h1>

        <section className="flex flex-col gap-2" aria-labelledby="ds-verantwortlich">
          <h2 id="ds-verantwortlich" className={H2}>Verantwortliche Stelle</h2>
          <p className={P}>
            Verantwortlich ist die Hochschule Bielefeld (HSBI). Es gilt zusätzlich die{' '}
            {HSBI_DATENSCHUTZ_URL ? (
              <a
                href={HSBI_DATENSCHUTZ_URL}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                allgemeine Datenschutzerklärung der Hochschule Bielefeld
              </a>
            ) : (
              'allgemeine Datenschutzerklärung der Hochschule Bielefeld'
            )}
            .
          </p>
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="ds-beitraege">
          <h2 id="ds-beitraege" className={H2}>Beiträge einreichen</h2>
          <p className={P}>
            Beim Einreichen werden die hochgeladenen Dateien, der Titel, dein Name sowie optional ein
            Kontakt und ein Abspielzeitraum gespeichert. Zweck ist die Prüfung deines Beitrags und seine
            Anzeige auf der Videowand. Die Daten liegen auf einem Server der Hochschule.
          </p>
          <p className={P}>
            Aufbewahrung: Beiträge, die du nie einreichst (Entwürfe), werden 7 Tage nach der letzten
            Änderung gelöscht. Bei abgelehnten Beiträgen werden die hochgeladenen Dateien und das
            Vorschaubild 14 Tage nach der Ablehnung gelöscht. Der Eintrag selbst (Titel, Name, Kontakt,
            Timeline) bleibt bestehen. Archivierte Beiträge werden in das Archiv der Hochschule
            exportiert: Originaldateien, gerendertes Video, Vorschaubild und eine Datei mit Titel, Name,
            Kontakt (falls angegeben), Timeline sowie Erstellungs- und Archivierungsdatum. Danach werden
            die Dateien auf dem Server gelöscht.
          </p>
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="ds-status">
          <h2 id="ds-status" className={H2}>Privater Status-Link</h2>
          <p className={P}>
            Zu jedem Beitrag gibt es einen privaten Status-Link. Wer diesen Link kennt, kann den Beitrag
            sehen. Gib ihn nur weiter, wenn du das möchtest. Solange dein Beitrag noch ein Entwurf ist oder auf
            Freigabe wartet, kannst du ihn über den Link zurückziehen. Dabei werden die hochgeladenen Medien und die
            Timeline-Daten des Beitrags gelöscht. Danach ist ein Zurückziehen nicht mehr möglich.
          </p>
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="ds-browser">
          <h2 id="ds-browser" className={H2}>Speicherung im Browser</h2>
          <p className={P}>
            Die Seite speichert in deinem Browser nur Einträge im <code>localStorage</code>. Der Schlüssel{' '}
            <code className="font-mono text-zinc-100">videowand.tutorial.v1</code> merkt sich, dass du das
            Tutorial auf der Startseite gesehen oder übersprungen hast, damit es nicht bei jedem Besuch
            erneut startet. Der Schlüssel{' '}
            <code className="font-mono text-zinc-100">videowand.mobileDraftId.v1</code> speichert
            vorübergehend die ID deines unvollendeten Entwurfs (dein
            privater Status-Link), damit deine Eingaben bei einem App-Wechsel oder Neuladen nicht verloren
            gehen. Der Eintrag wird gelöscht, sobald du den Entwurf einreichst oder verwerfst. Bis dahin
            kann jeder, der Zugriff auf die Browserdaten deines Geräts hat, über die gespeicherte ID deinen
            Entwurf öffnen, ansehen, ändern oder zurückziehen. Reiche den Entwurf auf gemeinsam genutzten
            Rechnern deshalb ein oder verwirf ihn über „Neuer Entwurf“ (am Smartphone: „Entwurf verwerfen“),
            bevor du den Platz verlässt. Für Einreichende werden keine
            Cookies gesetzt; nur der Admin-Bereich nutzt ein Anmelde-Cookie. Es wird kein Tracking
            eingesetzt und keine Daten an Dritte weitergegeben.
          </p>
          <p className={P}>
            Die Speicherung ist für den von dir gewünschten Dienst unbedingt erforderlich (§ 25 Abs. 2
            Nr. 2 TDDDG). Du kannst den Eintrag jederzeit über die Browserdaten (Website-Daten bzw.
            lokaler Speicher) löschen. Das Tutorial startest du jederzeit neu über das „?“ in der
            Kopfzeile der Einreichen-Seite.
          </p>
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="ds-logs">
          <h2 id="ds-logs" className={H2}>Server-Protokolle</h2>
          <p className={P}>
            Der Server protokolliert Zugriffe nur in dem Umfang, der für den technischen Betrieb
            erforderlich ist. Einzelheiten dazu klärt der Datenschutz der Hochschule.
          </p>
        </section>

        <Link to="/" className="inline-flex min-h-11 items-center self-start text-[13px] text-zinc-400 underline">
          Zurück zur Startseite
        </Link>
      </div>
    </main>
  );
}
