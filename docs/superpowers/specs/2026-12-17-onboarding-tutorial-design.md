# Onboarding-Tutorial Einreichen-Seite – Design

Stand: 2026-12-17 · Status: Entwurf zur Freigabe

## 1. Absicht und Warum

Wer zum ersten Mal auf die Einreichen-Seite (`/`, `UploadPage`) kommt, sieht eine Studio-Oberfläche mit drei Spalten (Medien · Wand-Vorschau + Timeline · Details/Vorlagen) und muss den Ablauf selbst erraten. Ein kurzes Tutorial soll den **Standard-Workflow einmal vorführen**: Die Person schaut zu, die Seite führt die Schritte mit einem **Beispielmedium** selbst aus. Ziel: Erstnutzer:innen ohne Vorwissen kommen ohne Rückfrage zum ersten Beitrag.

## 2. Ziele, Nicht-Ziele, Anti-Ziele

**Ziele**
- Startet automatisch beim ersten Besuch von `/`; danach nicht mehr (abgeschlossen **oder** übersprungen).
- Jederzeit erneut startbar über einen „?“-Knopf in der Kopfzeile (nur auf `/`).
- Führt 5 Schritte vor, jeweils mit hervorgehobenem Bereich und kurzer Erklärkarte.
- Beispielmedium: eigener 30-s-Clip im HSBI-Corporate-Design, füllt die ganze Wand.
- Funktioniert auf Desktop und Handy (gestapeltes Layout).

**Nicht-Ziele**
- Kein interaktives „Mach es selbst“-Tutorial; Nutzer:in klickt nur „Weiter“/„Zurück“/„Überspringen“.
- Kein Tutorial für Status-Seite oder Admin-Bereich.
- Keine Mehrsprachigkeit (Deutsch, wie die übrige Oberfläche).
- Kein Consent-/Cookie-Banner (siehe 4). Datenschutz-Seite ja (siehe 4).

**Anti-Ziele** (Fehlschlag, auch wenn es technisch läuft)
- Das Tutorial legt einen Beitrag auf dem Server an oder lädt etwas hoch.
- Das Beispielmedium bleibt nach dem Tutorial im Beitrag oder wird mit eingereicht.
- Ein erneuter Start mitten in der Arbeit löscht oder verändert die eigene Arbeit (Assets, Timeline, Formularfelder).
- Die Seite lädt spürbar langsamer, weil das Video immer mitgeladen wird.
- Das Tutorial lässt sich nicht abbrechen oder blockiert die Seite nach einem Fehler.

## 3. Rahmenbedingungen (aus dem Projekt)

- `UploadPage` legt beim ersten Upload sofort einen Beitrag-Entwurf an (`ensureBeitrag` → `createBeitrag`). Das Tutorial darf diesen Pfad **nicht** berühren.
- Die Vorschau lädt Medien nur per Asset-ID vom Server (`assetFileUrl`, `assetVideoPreviewUrl`, `assetVideoPosterUrl` in `apps/web/src/api/client.ts`) und fragt bei Videos den Konvertierungsstatus ab (`useVideoPreviewStatus`, genutzt in `WallPreviewCanvas` und `MediaLibrary`); `WallPreviewCanvas` macht zusätzlich einen `HEAD` auf die Preview-URL.
- Wiedergabe/Zeit liegt intern in `TimelineEditor` (`usePlayback`); von außen derzeit nicht steuerbar.
- Wandfläche inkl. Stege: 3 × 1080 + 2 × 99 = **3438 × 1920** px (`canvasSize()` in `packages/shared/src/wallGeometry.ts`). Steg-Breite kommt zur Laufzeit aus den Einstellungen (`bezelPx`), Default 99.
- Die Web-App speichert bisher nichts im Browser; Schriften werden selbst gehostet.
- Kein `public/`-Ordner in `apps/web` bisher; Vite liefert `apps/web/public/*` unter `/` aus.

## 4. Speicherung „Tutorial gesehen“ und Recht

- Speicherort: `localStorage`, Schlüssel `videowand.tutorial.v1`, Wert `"done"` oder `"skipped"`. Keine Cookies.
- Gesetzt beim Abschließen **und** beim Überspringen/Schließen (Esc, X, „Überspringen“).
- Zugriff in `try/catch`; ist `localStorage` nicht verfügbar (privates Fenster, blockiert), startet das Tutorial einfach bei jedem Besuch – kein Fehler.
- Rechtliche Einordnung (keine Rechtsberatung): § 25 TDDDG gilt für jede Speicherung im Endgerät, also auch `localStorage`. Ausnahme § 25 Abs. 2 Nr. 2: unbedingt erforderlich für einen vom Nutzer gewünschten Dienst. Ein Merker für die eigene Entscheidung „Tutorial nicht mehr zeigen“ (kein Tracking, keine Dritten, keine Personenbeziehung) fällt nach verbreiteter Auffassung darunter → **kein Banner**. Hinweis gehört in die Datenschutzinformation. Bestätigung durch den Datenschutz der Hochschule empfohlen.
- **Datenschutz-Seite (vom Team gewählt):** neue Route `/datenschutz` in der Web-App (`DatenschutzPage`, in `App.tsx` vor dem Catch-all). Kurzer, sachlicher Text, oben deutlich als **„Entwurf – Freigabe durch den Datenschutz der Hochschule ausstehend“** markiert, bis die Freigabe da ist. Inhalt:
  - Verantwortliche Stelle: Hochschule Bielefeld, Verweis/Link auf die allgemeine HSBI-Datenschutzerklärung (URL als Konstante, Platzhalter bis bekannt).
  - Einreichen: hochgeladene Dateien, Titel, Name, optional Kontakt und Abspielzeitraum; Zweck (Prüfung und Anzeige auf der Videowand); Speicherort (Hochschulserver); Löschung/Archivierung nach den bestehenden Aufräumregeln (Spec 2026-12-08, Abschnitt 9).
  - Privater Status-Link: wer ihn kennt, sieht den Beitrag; Zurückziehen möglich.
  - Browser-Speicher: nur `localStorage`-Merker `videowand.tutorial.v1`, keine Cookies, kein Tracking, keine Dritten; Begründung § 25 Abs. 2 Nr. 2 TDDDG; Löschen über Browser-Daten, Tutorial jederzeit über „?“ erneut startbar.
  - Server-Logs nur im technisch nötigen Umfang (Formulierung: Builder hält allgemein, Details klärt der Datenschutz).
  - Link „Datenschutz“: klein und dezent am unteren Ende der Details-Spalte der Einreichen-Seite und auf der Status-Seite; zusätzlich im Text der Tutorial-Karte von Schritt 5 erwähnt. *(Platzierung: Entscheidung Claude, weil das Layout keine Fußzeile hat)*
- Versionierter Schlüssel (`v1`): bei großer Überarbeitung des Tutorials auf `v2` erhöhen, dann sehen alle es einmal neu.

## 5. Approaches

| | Beschreibung | Trade-off |
|---|---|---|
| **A (gewählt)** | Eigene React-Tour-Komponente: Zielbereiche per `data-tour`-Attribut markiert, Overlay mit Ausschnitt, Erklärkarte, Schritt-Aktionen ändern Seitenzustand | Keine Abhängigkeit, passt optisch, volle Kontrolle über „Vorführen“ und Warten auf Video; ~300–400 Zeilen inkl. Positionierung/Scrollen |
| B | driver.js für Highlight/Popover, Aktionen über dessen Hooks | Weniger Positionierungscode; zusätzliche Abhängigkeit, Theme-Anpassung, Lebenszyklus passt schlechter zu zustandsändernden, asynchronen Schritten |
| C | react-joyride o. ä. | Schwer, React-19-Kompatibilität wackelig. Verworfen. |

Entscheidung: **A** (vom Team gewählt).

## 6. Ablauf (die 5 Schritte)

Overlay: Seite abgedunkelt, Zielbereich ausgespart (heller Rahmen), daneben Karte mit „Schritt n/5“, Titel, 1–2 Sätze, Knöpfe **Zurück** · **Überspringen** · **Weiter** (letzter Schritt: **Fertig**). Tastatur: Esc = Überspringen, ←/→ = Zurück/Weiter.

| # | Zielbereich | Aktion der Seite | Karteninhalt (sinngemäß) |
|---|---|---|---|
| 1 | Medienspalte | Beispielmedium erscheint in der Medienliste | „Lade Bilder oder Videos hoch – per Klick oder Drag & Drop.“ |
| 2 | Wand-Vorschau | Clip wird über alle drei Monitore gelegt (wie Vorlage „Ganze Wand“) | „Zieh Medien auf einen Monitor oder über die ganze Wand. An den Stegen zwischen den Monitoren fehlt ein Streifen Bild – wichtige Inhalte dort vermeiden.“ |
| 3 | Timeline | Vorschau spielt ab | „Hier legst du fest, wann und wie lange etwas läuft. Clips verschieben, Länge ziehen.“ |
| 4 | Details-Spalte (Titel/Name/Zeitraum) | nichts | „Titel und Name sind Pflicht, Kontakt und Abspielzeitraum optional.“ |
| 5 | Einreichen-Knopf | nicht gedrückt | „Mit Einreichen geht dein Beitrag zur Freigabe. Du bekommst einen privaten Status-Link.“ |

„Zurück“ stellt den Zustand des vorherigen Schritts wieder her (Schritt-Aktionen sind idempotent: jeder Schritt setzt den Demo-Zustand komplett, statt inkrementell zu ändern).

Texte final formulieren beim Bau; kurz, du-Form, wie die übrige Oberfläche.

## 7. Zustandsregeln

- Während das Tutorial läuft, zeigt `UploadPage` einen **Demo-Zustand** (Demo-Asset + Demo-Timeline) statt des echten Zustands. Der echte Zustand (Assets, Auswahl, Timeline, ausgewählter Clip, Formularfelder) wird **nicht verändert**; nach Ende wird wieder der echte Zustand angezeigt.
  - Umsetzungsrichtung: abgeleitete Werte `shownAssets = tutorial ? [DEMO_ASSET] : assets` usw., nicht Überschreiben-und-Zurücksetzen.
- Während des Tutorials sind Speichern/Einreichen/Upload/Löschen gesperrt (Overlay fängt Klicks ab; zusätzlich Handler-Guard, damit z. B. Tastatur-Fokus nichts auslöst).
- Der Demo-Zustand **ersetzt** die Anzeige vollständig (auch bei wiederkehrenden Nutzer:innen mit eigener Arbeit): Medienliste zeigt nur das Demo-Asset, Timeline nur den Demo-Clip, Details-Felder zeigen Demo-Werte (Titel „Beispiel Clip“, Name „Alex Beispiel“, Zeitraum leer). Echte Werte bleiben unangetastet im State. *(Entscheidung Claude: Tour soll für alle gleich aussehen; echte Namen gehören nicht in eine Vorführung.)*
- Demo-Asset: feste ID `__tutorial_demo__`, `typ: 'video'`, `breite`/`hoehe` = `canvasSize(bezelPx)` (also bei Default 3438 × 1920), `dauer: 30`, `beitragId: ''`. Weicht die konfigurierte Steg-Breite vom Default ab, wird das Video per `einpassung` minimal gestreckt – akzeptiert. *(Entscheidung Claude)*
- Demo-Timeline: **ein** Clip, `bereich` wie Vorlage „Ganze Wand“ (`applyFullWallTemplate`), Start 0, Dauer 30 s.
- Wiedergabe: Beim Betreten von Schritt 3 Abspielkopf auf 0 und Play; läuft in Schritt 4/5 weiter; bei Ende/Überspringen Stop. *(Entscheidung Claude)*
- Auto-Start erst, wenn `getPublicEinstellungen` geantwortet hat oder nach max. 1,5 s Timeout (damit `bezelPx` stimmt). Der „?“-Knopf wird über `HeaderActions`/`HeaderSlot` von `UploadPage` gerendert, existiert also nur auf `/`.
- URL-Auflösung: `assetFileUrl`/`assetVideoPreviewUrl`/`assetVideoPosterUrl` liefern für diese ID `/tutorial/werkschau.mp4` bzw. `/tutorial/werkschau-poster.jpg`. `useVideoPreviewStatus` meldet für diese ID sofort `ready` ohne Netzwerkabfrage; der `HEAD`-Check in `WallPreviewCanvas` wird für diese ID übersprungen.
- Video wird erst geladen, wenn das Tutorial startet (kein `<link rel=preload>`).
- Wiedergabe: `TimelineEditor` braucht eine kleine Steuermöglichkeit von außen (z. B. Prop `autoPlay` oder imperatives Handle), damit Schritt 3 abspielt und Schritt 4/5 weiterlaufen lassen dürfen. Genaue Form: Builder.

## 8. Handy

- Gleiche Schritte in gleicher Reihenfolge, auch wenn die Medienspalte auf dem Handy unter der Vorschau liegt (Scrollen ist ok). Vor jedem Schritt `scrollIntoView({ block: 'center' })` auf den Zielbereich, Karte unten am Bildschirmrand als Leiste (statt neben dem Ziel).
- Ausschnitt-Position bei Scroll/Resize neu berechnen (`ResizeObserver` + `scroll`-Listener, gedrosselt per `requestAnimationFrame`).

## 9. Barrierefreiheit

- Karte ist `role="dialog"` mit `aria-labelledby`/`aria-describedby`, Fokus springt auf „Weiter“, Fokus bleibt in der Karte; nach Ende Fokus zurück auf vorheriges Element.
- `prefers-reduced-motion`: keine Ausschnitt-Animation, Video startet trotzdem (es ist Inhalt, kein Effekt).

## 10. Beispiel-Clip

- Gebaut mit **raea** (React/TSX-Komposition), Quelle im Repo unter `tools/tutorial-clip/`.
- Gestaltet und gerendert in voller Wandauflösung 3438 × 1920, **ausgeliefert in halber Auflösung 1720 × 960** (H.264 High, yuv420p, 30 fps, 30 s, kein Ton, `+faststart`, Ziel ≤ 5 MB): `apps/web/public/tutorial/werkschau.mp4` plus `werkschau-poster.jpg`. Grund: Die Vorschau zeigt die Wand nie größer als ~1500 px breit; halbe Auflösung spielt sicher auch auf Handys und hält die Datei klein. *(Entscheidung Claude)*
- Auslieferung in Produktion: Vite kopiert `public/` nach `dist`, der Server liefert `dist` per `@fastify/static` (Range-Requests unterstützt) – kein zusätzlicher Pfad nötig. Builder prüft einmal per `curl -I` gegen den Build, dass `/tutorial/werkschau.mp4` als `video/mp4` und nicht als SPA-Fallback-HTML kommt.
- raea ist lokal installiert (`~/.local/bin/raea`).
- Inhalt: fiktives Event, z. B. **„Beispiel Clip“ · Do, 21. Januar 2027 · 18 Uhr · Lampingstraße 3 · Eintritt frei**. Datum muss in der Zukunft liegen und darf mit keinem realen HSBI-Termin verwechselt werden; Titel „Beispiel Clip“ macht die Kennzeichnung; Texte und Formen gleiten mit In-Out-Easing herein und hinaus.
- Gestaltung im HSBI-CD: Schrift HSBI Lausanne; Farben aus der Präsentationsvorlage: Bordeaux `#78232D`, Hellblau `#6EAFC8`, Salbei `#9BAF87`, Sand `#C8A591`/`#D7D2C3`, Schwarz/Weiß/Grau; HSBI-Logo (RGB weiß/schwarz SVG).
- Aufbau: drei Hochformat-Felder (je 1080 × 1920) mit 99-px-Stegen; **keine Schrift und kein Logo im Steg-Bereich**; ein durchlaufendes Bildelement (Fläche/Form) über alle drei Felder, damit der Steg-Effekt sichtbar wird. Ruhige Bewegung, 3–4 Szenen à 7–10 s, nahtlos loopbar (letztes Bild ≈ erstes).
- Quellen: `…/FH Dokumente/Ressourcen/Corporate Design/` (Hausschrift-ZIP, Logos). **Schrift-OTFs werden nicht ins Repo committet** (Lizenz); `tools/tutorial-clip` liest sie über einen lokalen Pfad (Umgebungsvariable). Logo-SVG darf ins Repo.

## 11. Teststrategie

- Unit (Vitest): Persistenz-Helfer (`get/set` mit `localStorage`-Ausfall), URL-Auflösung für Demo-ID, Schrittlogik (Weiter/Zurück/Überspringen setzt Merker).
- Komponententest `UploadPage`: Erstbesuch → Tutorial sichtbar; Merker gesetzt → nicht sichtbar; Überspringen setzt Merker; nach Ende sind `assets`/`timeline` unverändert und es gab **keinen** Aufruf von `createBeitrag`/Upload.
- Manuell: Desktop + Handy-Breite im Browser, Video spielt in Chrome/Safari/Firefox.

## 12. Dem Builder überlassen

- Komponentenschnitt (`TutorialTour`, `useTutorial`, Schritt-Definitionen), genaue Overlay-Technik (SVG-Maske vs. `box-shadow`-Ausschnitt).
- Form der Wiedergabe-Steuerung von `TimelineEditor`.
- Finale Kartentexte, Szenengestaltung des Clips innerhalb der CD-Vorgaben.
- Umsetzung über Subagents: Sonnet als Standard, Opus nur bei festgefahrenen Problemen.
