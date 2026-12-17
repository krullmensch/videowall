# Onboarding-Tutorial Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Beim ersten Besuch von `/` führt eine 5-Schritte-Tour den Standard-Workflow mit einem mitgelieferten Beispiel-Clip vor; dazu eine Datenschutz-Seite.

**Architecture:** Eigene React-Tour (`src/tutorial/`), gesteuert von `UploadPage`. Während der Tour rendert `UploadPage` abgeleiteten Demo-Zustand statt des echten (echter State bleibt unberührt). Demo-Asset hat Sonder-ID; URL-Helfer und Preview-Status-Hook lösen sie auf statische Dateien unter `/tutorial/` auf. Clip wird separat mit raea gebaut.

**Tech Stack:** React 19, TypeScript, Vite 5, Tailwind 4, Vitest + Testing Library (jsdom), raea + ffmpeg für den Clip.

**Spec:** `docs/superpowers/specs/2026-12-17-onboarding-tutorial-design.md`

## Global Constraints

- localStorage-Schlüssel exakt `videowand.tutorial.v1`, Werte `"done"` | `"skipped"`. Keine Cookies. Jeder Zugriff in `try/catch`.
- Demo-Asset-ID exakt `__tutorial_demo__`; Video-URL `/tutorial/werkschau.mp4`, Poster `/tutorial/werkschau-poster.jpg`.
- Während der Tour: kein Aufruf von `createBeitrag`, `updateBeitrag`, `einreichen`, `deleteAsset`, `uploadAssetWithTus`.
- Echter State (assets, selectedAssetIds, timeline, selectedClipId, titel, einreicherName, kontakt, abspielVon, abspielBis) wird durch die Tour nie geschrieben.
- Demo-Formularwerte: Titel `Beispiel Clip`, Name `Alex Beispiel`, Kontakt leer, Zeitraum leer.
- UI-Texte Deutsch, du-Form. Neue Abhängigkeiten: keine.
- Tests: `pnpm --filter @videowand/web exec vitest run <file> --reporter=dot`; Typecheck: `pnpm --filter @videowand/web typecheck`.
- Commits auf Branch `feat/onboarding-tutorial`, conventional commits (`feat(web): …`).
- Ausführung: Sonnet-Subagents; Opus nur, wenn ein Task zweimal am Review scheitert.

## Review Focus

1. **Bestehende Tests:** jsdom-localStorage ist leer → Tour startet in jedem bestehenden `UploadPage`-Test und blockiert Klicks. Erwartung: `test/setup.ts` setzt den Merker vor jedem Test auf `"done"`; Tour-Tests löschen ihn gezielt. (Task 1)
2. **„?“ mitten in der Arbeit:** Nutzer:in hat Assets/Timeline/Titel, startet Tour, überspringt → alles exakt wie vorher, nichts gespeichert. (Test in Task 5)
3. **localStorage wirft** (Safari privat/blockiert): Tour startet, Überspringen schließt sie trotzdem, kein Crash. (Task 1 + Task 5)
4. **Einstellungen-Endpoint hängt/fehlerhaft:** Tour startet nach spätestens 1,5 s mit `DEFAULT_BEZEL_PX`. (Test in Task 5)
5. **Tastatur während Tour:** Enter/Space auf fokussiertem „Einreichen“ dahinter darf nichts auslösen; Esc beendet Tour und setzt Merker. (Task 4 + Task 5)

---

### Task 1: Tutorial-Merker, Demo-Daten, Test-Setup

**Files:**
- Create: `apps/web/src/tutorial/storage.ts`, `apps/web/src/tutorial/demo.ts`
- Modify: `apps/web/test/setup.ts`
- Test: `apps/web/test/tutorialStorage.test.ts`, `apps/web/test/tutorialDemo.test.ts`

**Interfaces:**
- Produces (`storage.ts`): `TUTORIAL_STORAGE_KEY = 'videowand.tutorial.v1'`; `type TutorialOutcome = 'done' | 'skipped'`; `hasSeenTutorial(): boolean` (false bei Fehler); `markTutorialSeen(outcome: TutorialOutcome): void` (schluckt Fehler).
- Produces (`demo.ts`): `TUTORIAL_DEMO_ASSET_ID = '__tutorial_demo__'`; `TUTORIAL_DEMO_VIDEO_URL = '/tutorial/werkschau.mp4'`; `TUTORIAL_DEMO_POSTER_URL = '/tutorial/werkschau-poster.jpg'`; `isTutorialDemoAsset(id: string | null | undefined): boolean`; `createTutorialDemoAsset(bezelPx: number): Asset` (`typ 'video'`, `mimeType 'video/mp4'`, `breite/hoehe = canvasSize(bezelPx)`, `dauer 30`, `beitragId ''`, `originalName 'werkschau-beispiel.mp4'`, `groesseBytes 0`, `pfad ''`, `erstelltAm` fester ISO-String); `createTutorialDemoTimeline(asset: Asset): { timeline: Timeline; clipId: string }` (via `applyFullWallTemplate({version:1,clips:[]}, [asset], [])`, Clip-`dauer` auf 30 setzen); `TUTORIAL_DEMO_FORM = { titel: 'Werkschau Gestaltung', einreicherName: 'Alex Beispiel', kontakt: '', abspielVon: '', abspielBis: '' }`.

- [ ] **Step 1: Failing tests**
  - `hasSeenTutorial()` false bei leerem Storage; nach `markTutorialSeen('skipped')` true und `localStorage.getItem(TUTORIAL_STORAGE_KEY) === 'skipped'`.
  - Mit `vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })`: `hasSeenTutorial()` → `false`; analog `setItem` wirft → `markTutorialSeen('done')` wirft nicht.
  - `createTutorialDemoAsset(99)` → `breite 3438`, `hoehe 1920`, `id '__tutorial_demo__'`; `createTutorialDemoAsset(120).breite === 3*1080+2*120`.
  - `createTutorialDemoTimeline(asset).timeline.clips` hat Länge 1, `assetId === '__tutorial_demo__'`, `start 0`, `dauer 30`, `bereich` gleich dem von `applyFullWallTemplate` erzeugten.
- [ ] **Step 2:** Tests laufen lassen → FAIL (Module fehlen).
- [ ] **Step 3:** `storage.ts` und `demo.ts` implementieren. In `test/setup.ts` `beforeEach(() => { try { localStorage.setItem('videowand.tutorial.v1', 'done'); } catch {} })` ergänzen (Import `beforeEach` aus vitest).
- [ ] **Step 4:** Neue Tests + komplette Web-Suite (`vitest run --reporter=dot`) → PASS.
- [ ] **Step 5:** Commit `feat(web): tutorial storage flag and demo data`.

### Task 2: Demo-Asset-Auflösung in URL-Helfern, Preview-Status, Canvas

**Files:**
- Modify: `apps/web/src/api/client.ts` (`assetFileUrl`, `assetVideoPreviewUrl`, `assetVideoPosterUrl`), `apps/web/src/hooks/useVideoPreviewStatus.ts`, `apps/web/src/components/WallPreviewCanvas.tsx` (`pollPreviewReady`)
- Test: `apps/web/test/tutorialDemoUrls.test.tsx`

**Interfaces:**
- Consumes: `isTutorialDemoAsset`, `TUTORIAL_DEMO_VIDEO_URL`, `TUTORIAL_DEMO_POSTER_URL` (Task 1).
- Produces: Für ID `__tutorial_demo__`: `assetFileUrl` und `assetVideoPreviewUrl` → `/tutorial/werkschau.mp4`, `assetVideoPosterUrl` → `/tutorial/werkschau-poster.jpg`; `useVideoPreviewStatus('__tutorial_demo__')` → sofort `{ status: 'ready' }` ohne `getAssetPreviewStatus`-Aufruf.

- [ ] **Step 1: Failing tests**
  - Die drei URL-Helfer liefern für Demo-ID die obigen Pfade, für `'abc'` unverändert `/api/assets/abc/…`.
  - `renderHook(() => useVideoPreviewStatus('__tutorial_demo__'))` → `result.current.status === 'ready'` im ersten Render; gemocktes `getAssetPreviewStatus` wurde nicht aufgerufen.
- [ ] **Step 2:** FAIL bestätigen.
- [ ] **Step 3:** Implementieren. Hook: Demo-ID vor `useState`-Init/Effect abfangen (Initialwert `ready`, Effect returned früh). Canvas: in `pollPreviewReady` bei Demo-ID kein `HEAD`, direkt `setVideoStatus(assetId, 'error')` + `ensurePoster(assetId)` (statische Datei kann nicht „processing“ sein).
- [ ] **Step 4:** Test + `WallPreviewCanvas.test.tsx`, `VideoPreviewProgress.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(web): resolve tutorial demo asset to bundled static files`.

### Task 3: Wiedergabe-Steuerung von außen für `TimelineEditor`

**Files:**
- Modify: `apps/web/src/components/TimelineEditor.tsx`
- Test: `apps/web/test/TimelineEditor.test.tsx` (ergänzen)

**Interfaces:**
- Produces: neue Prop `playbackCommand?: 'play-from-start' | 'stop' | null`. Wechsel auf `'play-from-start'` → `playback.seek(0)` und abspielen; Wechsel auf `'stop'` → pausieren und `seek(0)`; `null`/undefined → nichts. Reagiert nur auf Wertwechsel (Effect auf `[playbackCommand]`), nicht bei jedem Render.
- Zusätzlich: `data-tour="wand"` am Wrapper der Wand-Vorschau, `data-tour="timeline"` am Timeline-Dock.

- [ ] **Step 1: Failing test** `'starts playback from 0 when playbackCommand switches to play-from-start'`: rendern mit Demo-ähnlicher 1-Clip-Timeline und `playbackCommand="stop"`, rerender mit `"play-from-start"` → Play/Pause-Knopf zeigt Pause-Zustand (bestehendes `aria-label` des Knopfs verwenden). Rerender mit `"stop"` → wieder Play-Zustand. Zweiter Test: `container.querySelector('[data-tour="wand"]')` und `[data-tour="timeline"]` existieren.
- [ ] **Step 2:** FAIL bestätigen.
- [ ] **Step 3:** Implementieren (falls `usePlayback` kein `play()` hat, eines ergänzen: `play: () => void`, setzt `playing` true wenn `total > 0`).
- [ ] **Step 4:** `TimelineEditor.test.tsx` komplett → PASS.
- [ ] **Step 5:** Commit `feat(web): external playback command for timeline editor`.

### Task 4: `TutorialTour`-Komponente und Schritte

**Files:**
- Create: `apps/web/src/tutorial/steps.ts`, `apps/web/src/tutorial/TutorialTour.tsx`
- Test: `apps/web/test/TutorialTour.test.tsx`

**Interfaces:**
- Produces (`steps.ts`): `type TutorialStepId = 'medien' | 'wand' | 'timeline' | 'details' | 'einreichen'`; `interface TutorialStep { id: TutorialStepId; title: string; body: string }`; `TUTORIAL_STEPS: TutorialStep[]` in dieser Reihenfolge. Ziel-Element = `document.querySelector('[data-tour="<id>"]')`.
- Produces (`TutorialTour.tsx`): `TutorialTour(props: { steps: TutorialStep[]; stepIndex: number; onStepChange: (i: number) => void; onFinish: () => void; onSkip: () => void })`, per Portal in `document.body`.

Exakte Kartentexte:

| id | title | body |
|---|---|---|
| medien | Medien hochladen | Lade Bilder oder Videos hoch – per Klick oder Drag & Drop. Hier siehst du ein Beispielvideo. |
| wand | Auf der Wand anordnen | Zieh Medien auf einen Monitor oder über die ganze Wand. An den Stegen zwischen den Monitoren fehlt ein Streifen Bild – leg wichtige Inhalte nicht dorthin. |
| timeline | Zeitablauf festlegen | In der Timeline bestimmst du, wann und wie lange etwas läuft. Clips lassen sich verschieben und in der Länge ziehen. |
| details | Angaben ergänzen | Titel und Name sind Pflicht, Kontakt und Abspielzeitraum optional. |
| einreichen | Einreichen | Mit „Beitrag einreichen“ geht dein Beitrag zur Freigabe. Du bekommst einen privaten Status-Link. Was dabei gespeichert wird, steht unter „Datenschutz“. |

Verhalten:
- Abdunklung über ganze Seite mit Aussparung um das Ziel (Technik frei: SVG-Maske oder `box-shadow: 0 0 0 9999px`), fängt alle Pointer-Events ab. Ziel vor Anzeige `scrollIntoView({ block: 'center' })`; Position bei `resize`/`scroll` (capture) und `ResizeObserver` per rAF neu berechnen. Ziel fehlt → Karte zentriert, ohne Aussparung.
- Karte: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`/`aria-describedby`; Kopf „Schritt n von 5“. Knöpfe „Zurück“ (ab Schritt 2), „Überspringen“, „Weiter“ bzw. auf letztem Schritt „Fertig“. Ab `md` (768 px) neben/unter dem Ziel, im Viewport geklemmt; darunter fixe Leiste am unteren Rand.
- Fokus beim Öffnen und Schrittwechsel auf „Weiter“/„Fertig“; Tab bleibt in der Karte; beim Unmount Fokus zurück auf das vorher aktive Element.
- Tastatur (keydown auf `window`, capture, `preventDefault` + `stopPropagation`): Esc → `onSkip`; → → weiter/fertig; ← → zurück. Enter/Space nur auf Kartenknöpfe wirksam.
- `prefers-reduced-motion`: keine Übergangsanimation der Aussparung.
- Optik: bestehende Tokens/Klassen aus `lib/ui.ts` (`ui.primary`, `ui.secondary`, `ui.ghost`).

- [ ] **Step 1: Failing tests** (Ziel-Elemente mit `data-tour` im Test-DOM anlegen):
  - Rendert Dialog mit Name `Medien hochladen` und Text `Schritt 1 von 5`; kein „Zurück“-Knopf.
  - Klick „Weiter“ → `onStepChange(1)`; auf `stepIndex 4` heißt Knopf „Fertig“ und ruft `onFinish`.
  - `Escape` → `onSkip`; `ArrowRight` auf Index 2 → `onStepChange(3)`; `ArrowLeft` auf Index 2 → `onStepChange(1)`.
  - „Weiter“ hat nach dem Rendern den Fokus.
  - Ein Knopf außerhalb der Tour mit `onClick`-Spy: `fireEvent.keyDown(window, { key: 'Enter' })` und Klick auf die Abdunklung lösen den Spy nicht aus.
- [ ] **Step 2:** FAIL bestätigen.
- [ ] **Step 3:** Implementieren.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(web): tutorial tour overlay component`.

### Task 5: Integration in `UploadPage` (Auto-Start, „?“, Demo-Zustand, Sperren)

**Files:**
- Create: `apps/web/src/tutorial/useTutorial.ts`
- Modify: `apps/web/src/pages/UploadPage.tsx`
- Test: `apps/web/test/UploadPageTutorial.test.tsx`

**Interfaces:**
- Consumes: Task 1–4 (`hasSeenTutorial`, `markTutorialSeen`, `createTutorialDemoAsset`, `createTutorialDemoTimeline`, `TUTORIAL_DEMO_FORM`, `TUTORIAL_STEPS`, `TutorialTour`, Prop `playbackCommand`).
- Produces (`useTutorial.ts`): `useTutorial(ready: boolean): { active: boolean; stepIndex: number; start: () => void; setStepIndex: (i: number) => void; finish: () => void; skip: () => void }`. Auto-Start einmalig, sobald `ready && !hasSeenTutorial()`. `finish` → `markTutorialSeen('done')`, `skip` → `markTutorialSeen('skipped')`; beide setzen `active=false`, `stepIndex=0`.

Regeln in `UploadPage`:
- `einstellungenReady`: true, wenn `getPublicEinstellungen` resolved **oder** rejected **oder** 1,5 s vergangen sind.
- Demo-Daten einmal pro Tour-Start erzeugen (`useMemo` auf `[tutorial.active, bezelPx]`), damit Clip-ID stabil bleibt.
- Abgeleitet, wenn `tutorial.active`: `shownAssets = [demoAsset]`; `shownTimeline = stepIndex >= 1 ? demoTimeline : leer`; `shownSelectedAssetIds = []`; `shownSelectedClipId = null`; Formularfelder zeigen `TUTORIAL_DEMO_FORM`-Werte mit `readOnly`; `DateRangePicker disabled`. `MediaLibrary readOnly`, `TimelineEditor readOnly`, `LayoutTemplates disabled`.
- `playbackCommand`: Schritt 0–1 → `'stop'`, Schritt ≥ 2 → `'play-from-start'`, keine Tour → `'stop'` (stoppt die Demo-Wiedergabe beim Beenden, sonst liefe der Abspielkopf auf der echten Timeline weiter). Wechsel 1→2 startet; 2→3→4 ändert den Wert nicht → läuft weiter.
- Guard: `handleSaveDraft`, `handleSubmit`, `handleDeleteAsset`, Template-Handler, `ensureBeitrag` kehren sofort zurück, wenn Tour aktiv.
- `data-tour`-Attribute: `medien` an linker `aside`, `details` am Block Titel/Name/Kontakt/Zeitraum, `einreichen` am Einreichen-Knopf in `HeaderActions`.
- Knopf in `HeaderActions` vor „Entwurf speichern“: `HelpCircle`-Icon, `aria-label="Tutorial starten"`, `title="Tutorial starten"`, `ui.ghost`, ruft `tutorial.start()`.

- [ ] **Step 1: Failing tests** (API-Mocks wie in `UploadPage.test.tsx`; in `beforeEach` `localStorage.removeItem('videowand.tutorial.v1')`):
  - Erstbesuch: Dialog `Medien hochladen` erscheint; Medienliste zeigt `werkschau-beispiel.mp4`.
  - Merker `"done"` gesetzt → kein Dialog nach Rendern + `await` von `getPublicEinstellungen`.
  - „Überspringen“ → Dialog weg, `localStorage.getItem(...) === 'skipped'`; durch alle 5 Schritte mit „Fertig“ → `'done'`.
  - Nach Schritt 5 + „Fertig“: `werkschau-beispiel.mp4` nicht mehr im Dokument; `createBeitrag`, `updateBeitrag`, `einreichen`, `uploadAssetWithTus` nie aufgerufen.
  - Review Focus 2: Merker `"done"`, Titel „Mein Titel“ eintippen, „Tutorial starten“ klicken → Titelfeld zeigt `Werkschau Gestaltung`; „Überspringen“ → Titelfeld zeigt wieder `Mein Titel`.
  - Review Focus 4: `getPublicEinstellungen` gibt nie resolvendes Promise zurück, `vi.useFakeTimers()`, 1500 ms vorspulen → Dialog sichtbar.
  - Review Focus 3: `setItem` wirft → „Überspringen“ schließt Dialog ohne Fehler.
- [ ] **Step 2:** FAIL bestätigen.
- [ ] **Step 3:** Implementieren.
- [ ] **Step 4:** Neue Tests + komplette Web-Suite + Typecheck → PASS.
- [ ] **Step 5:** Commit `feat(web): run onboarding tutorial on upload page`.

### Task 6: Datenschutz-Seite und Links

**Files:**
- Create: `apps/web/src/pages/DatenschutzPage.tsx`
- Modify: `apps/web/src/App.tsx` (Route `/datenschutz` vor `*`), `apps/web/src/pages/UploadPage.tsx` (Link unten in rechter Spalte), `apps/web/src/pages/StatusPage.tsx` (Link unten im Hauptlayout ab Zeile ~358)
- Test: `apps/web/test/DatenschutzPage.test.tsx`

**Interfaces:**
- Produces: `DatenschutzPage()`; Konstante `HSBI_DATENSCHUTZ_URL = ''` in derselben Datei mit Kommentar `// TODO: URL der allgemeinen HSBI-Datenschutzerklärung eintragen`; leer → Satz ohne Link („…allgemeine Datenschutzerklärung der Hochschule Bielefeld“).

Inhalt (Überschriften, Text knapp und sachlich, Abschnitt 4 der Spec): Banner oben `Entwurf – Freigabe durch den Datenschutz der Hochschule ausstehend`; Abschnitte „Verantwortliche Stelle“, „Beiträge einreichen“, „Privater Status-Link“, „Speicherung im Browser“ (nennt Schlüssel `videowand.tutorial.v1`, keine Cookies, kein Tracking, keine Dritten, § 25 Abs. 2 Nr. 2 TDDDG, Löschen über Browserdaten, Neustart über „?“), „Server-Protokolle“ (allgemein). Scrollbares Layout (`overflow-y-auto`, `max-w-2xl`), da `App` auf `md` `overflow-hidden` setzt.

- [ ] **Step 1: Failing tests:** `/datenschutz` rendert Überschrift `Datenschutz`, Text `Entwurf – Freigabe durch den Datenschutz der Hochschule ausstehend` und `videowand.tutorial.v1`; auf `/` existiert `link` mit Namen `Datenschutz` und `href="/datenschutz"`.
- [ ] **Step 2:** FAIL bestätigen.
- [ ] **Step 3:** Implementieren; Link klein (`text-[11px] text-zinc-500 underline`).
- [ ] **Step 4:** Test + `UploadPage.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(web): add draft privacy page and links`.

### Task 7: Beispiel-Clip mit raea (unabhängig, parallel zu Task 1–6 möglich)

**Files:**
- Create: `tools/tutorial-clip/` (raea-Projekt: `werkschau.tsx`, `README.md`, `render.sh`, `assets/hsbi-logo-weiss.svg`, `assets/hsbi-logo-schwarz.svg`), `.gitignore`-Eintrag für Font-Kopien/Renderausgaben in `tools/tutorial-clip/`
- Create: `apps/web/public/tutorial/werkschau.mp4`, `apps/web/public/tutorial/werkschau-poster.jpg`

**Vorgaben:**
- **Zuerst Skill `raea` laden** und dessen Workflow folgen.
- Komposition 3438 × 1920, 30 fps, exakt 900 Frames, kein Ton.
- Drei Felder je 1080 px breit bei x = 0, 1179, 2358; Stege x = 1080–1179 und 2259–2358: **keine Schrift, kein Logo** darin. Mindestens ein Flächen-/Formelement läuft durchgehend über alle drei Felder.
- Schrift HSBI Lausanne aus `$HSBI_FONT_DIR` (Default im `render.sh`: entpackte `…/FH Dokumente/Ressourcen/Corporate Design/Hausschrift/HSBI_Lausanne_OTFs.zip` nach `tools/tutorial-clip/.fonts/`, gitignored). OTFs nie committen.
- Logo: `…/Ressourcen/Corporate Design/Logos/HSBI-Logos/HSBI_Logo_RGB_weiss.svg` bzw. `_schwarz.svg` nach `assets/` kopieren.
- Farben: `#78232D`, `#6EAFC8`, `#9BAF87`, `#C8A591`, `#D7D2C3`, `#000000`, `#FFFFFF`, `#F2F2F2`, `#7F7F7F`.
- Inhalt: „Beispiel Clip“ · „Do, 21. Januar 2027“ · „18 Uhr“ · „Lampingstraße 3“ · „Eintritt frei“. Kein separater „Beispiel“-Marker nötig (Titel kennzeichnet). 3–4 Szenen à 7–10 s; Texte und Farbflächen gleiten (Slide) herein und hinaus, alle Bewegungen mit In-Out-Easing (z. B. easeInOutCubic), ruhiges Tempo; letzter Frame ≈ erster (loopbar).
- Ausgabe: Vollauflösung rendern, dann `raea media ffmpeg` (oder ffmpeg): `scale=1720:960`, `libx264 -profile:v high -pix_fmt yuv420p -r 30 -an -movflags +faststart`, Bitrate so wählen, dass Datei ≤ 5 MB. Poster = Frame mit Titel lesbar, JPEG 1720 × 960, ≤ 300 KB.

- [ ] **Step 1:** raea-Skill laden, Projekt anlegen, Komposition bauen.
- [ ] **Step 2:** Review-Stills bei Frame 0, 300, 600, 899 rendern; prüfen: keine Schrift in Stegen, Text lesbar, „Beispiel“ sichtbar. Stills dem Controller zeigen.
- [ ] **Step 3:** `render.sh` ausführen → mp4 + Poster.
- [ ] **Step 4:** Verifizieren: `ffprobe` zeigt `h264`, `1720x960`, `30/1`, Dauer 30.0 s ±0.05, keine Audiospur; `ls -l` ≤ 5 MB / ≤ 300 KB.
- [ ] **Step 5:** Commit `feat(tools): tutorial demo clip (raea)` inkl. mp4/jpg.

### Task 8: End-to-End-Check im Build

- [ ] **Step 1:** `pnpm --filter @videowand/web build`; prüfen, dass `apps/web/dist/tutorial/werkschau.mp4` existiert.
- [ ] **Step 2:** Server lokal mit `staticDir` auf `apps/web/dist` starten (wie in `apps/server` dokumentiert); `curl -sI http://localhost:<port>/tutorial/werkschau.mp4` → `200`, `content-type: video/mp4`; `curl -sI -H 'Range: bytes=0-99' …` → `206`.
- [ ] **Step 3:** Browser: `/` in frischem Profil → Tour startet, Video läuft in Schritt 3; Handy-Breite (390 px) → Leiste unten, Scrollen zu jedem Ziel; Safari + Firefox kurz gegenprüfen.
- [ ] **Step 4:** Komplette Web-Suite + Typecheck → PASS. Ergebnisse im PR-Text festhalten.
