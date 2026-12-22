# Desktop-Studio-Feinschliff, Laufzeitbalken und Live-Vorschau: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Den Desktop-Editor verständlicher machen (Snapping, Mehrfachauswahl, Bereichsauswahl, Vorlagen) und auf Wand, Admin und Mac-App einen flüssigen Laufzeitbalken samt mitlaufender Live-Vorschau zeigen.

**Architecture:** Der Player zeichnet den Balken in `FrameSlicer`, gesteuert über eine Servereinstellung, die über `playlist.json` ankommt. Die Live-Vorschau spielt fertige Videos lokal ab (Mac-App: Originaldatei, Admin: kleine Kopie vom Worker) und richtet sich nach der gemeldeten Position. Timeline-Regeln liegen als reine Funktionen in `timelineOps.ts`, `TimelineEditor` ruft sie nur auf.

**Tech Stack:** Swift/AVFoundation/CoreImage/SwiftUI, Node/Fastify/better-sqlite3, React/Tailwind, Vitest, XCTest, ffmpeg.

**Spec:** `docs/superpowers/specs/2026-12-22-desktop-studio-feinschliff-design.md`

## Global Constraints

- Timeline-Schema bleibt `version: 1`. Kein Beitrag wird neu gerendert.
- Alle Oberflächentexte deutsch, Bezeichnungen exakt wie in der Spec.
- Mobile Oberfläche behält ihr Verhalten, abgesehen von Textstil, Einstellungsschalter und Live-Vorschau.
- Editoränderungen gelten für `UploadPage` und `StatusPage`.
- Keine neuen Abhängigkeiten.
- Alte Server, Worker oder Playlists ohne neue Felder müssen weiter funktionieren: `laufzeitbalken` fehlt = an.
- Tests gezielt und leise: `pnpm --filter ./apps/web exec vitest run test/<datei> --reporter=dot` (analog `apps/server`, `apps/worker`), `swift test --package-path player --filter <Klasse>`, `swift test --package-path mac-app --filter <Klasse>`. Nach jeder TypeScript-Aufgabe `pnpm typecheck`.
- Vor Änderungen an bestehenden Tests prüfen, ob sie altes, laut Spec entfallendes Verhalten beschreiben. Nur diese anpassen.
- Nur eigene Dateien committen. `.serena/project.yml` ist eine fremde Änderung und bleibt unangetastet.

## Review Focus

- Krumme Fließkommazeiten beim Einrasten: Clips stoßen lückenlos an, ohne falsche Konfliktmeldung (Task 5).
- Einfügen verlängert die Timeline: Der Abspielkopf springt trotzdem zum neuen Clip und wird nicht auf die alte Länge begrenzt (Task 9).
- Derselbe Beitrag läuft in Schleife: Die Vorschau beginnt von vorn und bleibt nicht am Ende stehen (Task 11, 12).
- Browser-Uhr geht falsch: Die Vorschau zeigt trotzdem die richtige Stelle (Task 10, 11).
- Beitrag wird gelöscht oder gesperrt: Seine Videokopie ist danach nicht mehr abrufbar (Task 10).

## Ausführung

- **Sonnet implementiert alle Aufgaben**, nacheinander in der Reihenfolge 1 bis 13, auf einem eigenen Branch. Je Aufgabe ein frischer Subagent.
- Zwischen den Aufgaben gibt es kein Modell-Review. Weiter geht es nur, wenn die Tests der Aufgabe und der Typecheck grün sind.
- **Opus prüft am Ende einmal den ganzen Branch** gegen Spec und Plan, mit Schwerpunkt auf Review Focus sowie Task 1, 5, 7 und 10. Befunde behebt Sonnet, Opus prüft die Korrekturen nach.
- Scheitert Sonnet an einer Aufgabe zweimal, wird das gemeldet. Es wird nicht stillschweigend das Modell gewechselt.

## Aufgaben

| Task | Inhalt | Braucht |
|---|---|---|
| 1 | Balken im Player | – |
| 2 | Einstellung und Schalter | 1 |
| 3 | Kopfzeile, Texte, Styling | – |
| 4 | Fester Timeline-Maßstab | 3 |
| 5 | Reine Timeline-Funktionen | – |
| 6 | Snapping | 4, 5 |
| 7 | Mehrfachauswahl | 6 |
| 8 | Bereichsauswahl, Einfügen, Medien-Hinweis | 7 |
| 9 | Vorlagen und Tutorialtext | 8 |
| 10 | Videokopien und Positionsmeldung | 2 |
| 11 | Live-Vorschau im Admin | 10 |
| 12 | Live-Vorschau in der Mac-App | 2, 10 |
| 13 | Gesamtprüfung | alle |
| 14 | NDI-Simulationsmodus (nach 12, vor 13) | 1, 10, 12 |

---

### Task 1: Balken im Player

**Files:**
- Modify: `player/Sources/WallPlayerCore/FrameSlicer.swift`, `PlaybackEngine.swift`, `Playlist.swift`
- Test: `player/Tests/WallPlayerCoreTests/FrameSlicerTests.swift`, `PlaylistTests.swift`, `PlaybackEngineTests.swift`

**Interfaces:**
- Produces: `FrameSlicer.slice(_ source: CVPixelBuffer, progress: Double? = nil) throws -> [CVPixelBuffer]`; `Playlist.progressBarEnabled: Bool` (JSON-Schlüssel `laufzeitbalken`, Standard `true`).

- [ ] **Step 1: Fehlschlagende Slicer-Tests.** Ausgabe ist 1920×1080 quer. Bei `.cw` liegt die physische Unterkante links (Spalten 0…4), bei `.ccw` rechts (1915…1919).
  - `testProgressBarHalfway`: `progress: 0.5`, je Drehrichtung. Monitor 1 weiß über die ganze Kante, Monitor 2 weiß in der physisch linken Hälfte und dort abgedunkelt in der rechten, Monitor 3 ganz abgedunkelt. Prüfpunkte je 100 px von der Mitte entfernt.
  - `testProgressBarIsExactlyFivePixels`: fünfte Pixelreihe von unten verändert, sechste identisch zu `slice(source)`.
  - `testProgressBarClampsAndNilDrawsNothing`: `-1` wie `0`, `2` wie `1`, `nil` und `.nan` liefern unveränderte Pixel.
- [ ] **Step 2:** `swift test --package-path player --filter FrameSlicerTests`. Expected: FAIL (Parameter fehlt).
- [ ] **Step 3: Implementieren.** Vor dem Zuschnitt in Wandkoordinaten (CoreImage, y = 0 unten): Spur `CGRect(0, 0, 3240, 5)` schwarz mit Alpha 0.5, darüber Weiß mit Breite `round(3240 * progress)`. Der Quellpuffer bleibt unverändert.
- [ ] **Step 4:** Test erneut. Expected: PASS.
- [ ] **Step 5: Fehlschlagende Playlist- und Engine-Tests.**
  - Playlist: `laufzeitbalken` fehlt → `true`, `false` → `false`, danach Datei mit `true` → `true` nach `reloadIfChanged()`.
  - Engine: Während ein Fixture läuft, ist die Unterkante von Monitor 1 nach etwa der Hälfte weiß. Wird `laufzeitbalken` auf `false` gesetzt, verschwindet sie binnen 2 s, ohne dass die Position auf 0 springt. Bei Kalibrierung und Fallback-Bild kein Balken.
- [ ] **Step 6: Implementieren.** `copyAndSlice` berechnet `itemTime / item.duration`, nur bei endlicher Dauer > 0 und aktivem Schalter, sonst `nil`. Der Aufwärm-Slice im `init` nutzt `progress: 0.5`.
- [ ] **Step 7:** `swift test --package-path player`. Expected: PASS.
- [ ] **Step 8: Commit** `feat(player): draw runtime progress bar across all monitors`

### Task 2: Einstellung und Schalter

**Files:**
- Modify: `packages/shared/src/types.ts`, `packages/shared/src/api.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/db/einstellungenRepo.ts`, `apps/server/src/routes/adminEinstellungen.ts`, `apps/server/src/routes/device.ts`, `apps/worker/src/playlistSync.ts`, `apps/web/src/components/admin/AdminDashboardDesktop.tsx`, `apps/web/src/components/admin/mobile/AdminMobileMore.tsx`, `mac-app/Sources/WallControlCore/RuntimeStatusMonitor.swift`, `mac-app/Sources/VideowandApp/AppState.swift`, `StatusDashboardView.swift`
- Create: `mac-app/Sources/WallControlCore/ProgressBarSettingClient.swift`
- Test: `apps/server/test/{admin,device,db}.test.ts`, `apps/worker/test/playlistSync.test.ts`, `apps/web/test/{AdminDashboardPage,AdminDashboardMobile}.test.tsx`, `mac-app/Tests/WallControlCoreTests/ProgressBarSettingClientTests.swift`, `RuntimeStatusMonitorTests.swift`

**Interfaces:**
- Produces: `Einstellungen.laufzeitbalken: boolean`; `UpdateEinstellungenRequest.laufzeitbalken?: boolean`; `DevicePlaylistResponse.laufzeitbalken?: boolean`; `LocalPlaylist.laufzeitbalken: boolean`; `PUT /api/device/laufzeitbalken` mit `{ aktiv: boolean }` → `{ aktiv: boolean }`; Swift `RuntimeSnapshot.progressBarEnabled: Bool` und `ProgressBarSettingClient.setEnabled(_ enabled: Bool, serverURL: String, token: String) async -> Result<Bool, ProgressBarSettingError>`.

- [ ] **Step 1: Fehlschlagende Server- und Worker-Tests.**
  - Neue und bestehende Datenbank ohne Spalte liefern `laufzeitbalken: true`.
  - Admin-PATCH mit `false` wird gespeichert und steht in `GET /api/device/playlist`. PATCH mit `"nein"` → 400. PATCH ohne das Feld lässt es unverändert.
  - Geräte-PUT: ohne Token 401, mit `{ aktiv: false }` 200 und im Admin sichtbar, mit `{ aktiv: 1 }` oder zusätzlichem Feld 400.
  - Worker schreibt `laufzeitbalken` in `playlist.json`, fehlendes Serverfeld → `true`. `enforceLocalExpiry` erhält `false`.
- [ ] **Step 2:** Tests laufen lassen. Expected: FAIL.
- [ ] **Step 3: Implementieren.** Spalte per `ensureColumn`: `laufzeitbalken INTEGER NOT NULL DEFAULT 1`. Repo wandelt 0/1 in boolean.
- [ ] **Step 4:** Tests erneut. Expected: PASS.
- [ ] **Step 5: Fehlschlagende Admin-Tests.** Desktop und mobil: `role="switch"` mit Namen „Laufzeitbalken“ spiegelt den Serverstand. Ein Klick sendet sofort `laufzeitbalken: false`, ungespeicherte andere Einstellungen bleiben Entwurf.
- [ ] **Step 6: Implementieren** über das vorhandene `handleSavePartialSettings`. Hilfetext: „Zeigt am unteren Rand der Wand, wie lange ein Beitrag noch läuft.“ Tests: PASS.
- [ ] **Step 7: Fehlschlagende Mac-Tests** mit injiziertem Transport wie in `ServerConnectionTesterTests`: Methode, Pfad, Bearer-Token und Body stimmen, 200 → `.success`, 401, 500 und Zeitüberschreitung → `.failure`. Snapshot liest `laufzeitbalken` aus `playlist.json`, fehlend → `true`.
- [ ] **Step 8: Implementieren.** `Toggle` „Laufzeitbalken“ in der Karte „Live-Vorschau“. `AppState` zeigt den gewünschten Wert, bis der Snapshot ihn bestätigt, höchstens 20 s. Bei Fehler springt er sofort zurück und zeigt eine Meldung unter dem Schalter. Während der Anfrage deaktiviert.
- [ ] **Step 9:** `swift test --package-path mac-app` und `swift build --package-path mac-app`. Expected: PASS.
- [ ] **Step 10: Commit** `feat: shared progress bar setting for admin and mac app`

### Task 3: Kopfzeile, Texte, Styling

**Files:**
- Modify: `apps/web/src/App.tsx`, `lib/ui.ts`, `pages/UploadPage.tsx`, `components/WallPreviewCanvas.tsx`, `components/TimelineEditor.tsx`, `components/DateRangePicker.tsx`, `components/admin/mobile/adminMobileUi.ts`, `components/mobile/MobileTopBar.tsx`
- Create: `apps/web/test/AppHeader.test.tsx`
- Test: `apps/web/test/{UploadPage,WallPreviewCanvas,TimelineEditor}.test.tsx`

- [ ] **Step 1: Fehlschlagende Tests.**
  - Kopfzeile auf `/` und `/beitrag/x`: Link „Admin-Bereich“ → `/admin`, kein Link „Beitrag einreichen“, kein „Upload-Bereich“. Auf `/admin`: nur „Upload-Bereich“ → `/`.
  - Upload-Seite: genau eine `h1` mit Klasse `sr-only`, der Satz „Ordne Bilder und Videos …“ fehlt. Der Button „Beitrag einreichen“ oben rechts bleibt.
  - Leere Canvas: `list` mit drei `listitem`: „Medien links hochladen“, „Auf Monitor, Zeitleiste oder Vorlage legen“, „Rechts prüfen & einreichen“.
  - Kein Button „Vorschau“. Ausgewählter Wand-Ausschnitt wird weiterhin zusätzlich mit Alpha 0.16 gezeichnet.
  - Geloopter Clip: Loop-Segmente enthalten keine Elemente mit `bg-black/50`.
- [ ] **Step 2:** Tests laufen lassen. Expected: FAIL.
- [ ] **Step 3: Implementieren.**
  - `ui.label` = `'text-[12px] font-medium text-zinc-300'`. In `sectionLabel`, Timeline-Kopf, Wochentagen und `MobileTopBar` `uppercase` und `tracking-*` entfernen.
  - Linktext ab `md` sichtbar, darunter Icon mit `aria-label`.
  - `showGhost`-State samt Button entfernen, Verhalten wie `true`. Statuspille und Pixelangabe bleiben.
  - Beide Eckkerben je Loop-Segment entfernen.
- [ ] **Step 4:** Tests erneut, dazu `grep -rn "uppercase" apps/web/src`. Expected: PASS, kein Treffer.
- [ ] **Step 5: Commit** `feat(web): simplify header, copy and label styling`

### Task 4: Fester Timeline-Maßstab

**Files:** Modify `apps/web/src/components/TimelineEditor.tsx`; Test `apps/web/test/TimelineEditor.test.tsx`

**Interfaces:**
- Produces: exportiert `TIMELINE_LABEL_WIDTH_PX = 136` und `timelineContentWidth(viewDuration: number): string`.

- [ ] **Step 1: Fehler nachstellen.** `timelineContentWidth(60)` → `calc(136px + (100% - 136px) * 1)`, `(120)` → Faktor `2`. Komponententest: Bei 60 s, 65 s und 120 s Gesamtlänge trägt das Raster (`data-testid="timeline-grid"`) genau diese Breite. Während ein Clip von 70 s auf 20 s Ende zurückgezogen wird, schrumpft die Breite erst nach `pointerup`. Der Scrollbereich hat immer `overflow-x-scroll`.
- [ ] **Step 2:** Expected: FAIL (heute `width: N%`, Beschriftungsspalte wächst rechnerisch mit).
- [ ] **Step 3: Implementieren.** Beim Ziehen ist `viewDuration` mindestens der Wert beim Start. `dx` enthält zusätzlich die Änderung von `scrollLeft` seit Ziehbeginn.
- [ ] **Step 4:** Expected: PASS. **Step 5: Commit** `fix(web): keep timeline scale constant while editing`

### Task 5: Reine Timeline-Funktionen

**Files:** Modify `apps/web/src/lib/timelineOps.ts`; Test `apps/web/test/timelineOps.test.ts`

**Interfaces (Produces):**
```ts
export interface SnapResult { delta: number; guide: number | null }
export function snapDelta(edges: readonly number[], delta: number, points: readonly number[], tolerance: number): SnapResult;
/** null = Kollision, nichts wird verschoben. trackDelta wirkt nur auf Einzelmonitor-Clips. */
export function moveClips(t: Timeline, ids: readonly string[], delta: number, trackDelta: number): Timeline | null;
export function deleteClips(t: Timeline, ids: readonly string[]): Timeline;
export function setClipsBereich(t: Timeline, ids: readonly string[], bereich: ClipBereich, assets: readonly Asset[]): Timeline | null;
export interface PlacementResult { timeline: Timeline; clipIds: string[]; start: number }
export function insertAssets(t: Timeline, assets: readonly Asset[], bereich: ClipBereich, at: number): PlacementResult;
export function insertThreeMonitors(t: Timeline, assets: readonly [Asset, Asset, Asset], at: number): PlacementResult;
export function convertToFullWall(t: Timeline, ids: readonly string[]): PlacementResult;
export function arrangeOnMonitors(t: Timeline, ids: readonly [string, string, string]): PlacementResult;
```

- [ ] **Step 1: Fehlschlagende Tests.**
  - `snapDelta([10, 15], 4.9, [20], 0.2)` → `{ delta: 5, guide: 20 }`. Außerhalb der Toleranz: Delta unverändert, `guide: null`. Bei zwei Treffern gewinnt der nähere.
  - `moveClips`: Gruppe mit Starts 2 und 5, Delta −3 → 0 und 3. Clips auf 1 und 2 mit `trackDelta: 2` → 2 und 3. Wand-Clip behält `'alle'`. Kollision eines Mitglieds mit einem fremden Clip → `null`. Mitglieder kollidieren nicht mit ihren eigenen alten Plätzen.
  - Rundung: Vorgänger endet bei `0.1 + 5.2` (5.300000000000001), Clip wird mit Ziel 5.3 angelegt → Ergebnis nicht `null`, `validateTimeline` ohne Fehler, Abstand ≤ 0.002 s.
  - `setClipsBereich`: Zwei gleichzeitige Clips auf 1 und 2 nach 3 → `null`. Einzelmonitor → `'alle'` entfernt `projektion`; Wand → Monitor setzt `defaultProjektionForAsset`; Monitor → Monitor behält sie.
  - `insertAssets`: Zwei 30-s-Bilder bei 0 auf leerer Timeline → Starts 0 und 30. Lücke von 10 s vor einem Clip ist für 30 s zu klein → dahinter.
  - `insertThreeMonitors`: Bereiche 1, 2, 3, gemeinsamer Start, Dauer = kürzeste Mediendauer, `projektion: 'monitor'`.
  - `convertToFullWall`: Zwei gleichzeitige Clips werden nacheinander gelegte Wand-Clips, Reihenfolge Start, dann Spur.
  - `arrangeOnMonitors`: Starts 0, 30, 60 → alle 0, Bereiche 1, 2, 3, Dauern unverändert. Belegter Zielplatz → gemeinsame nächste Lücke für die längste Dauer.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren** mit `findInsertStart`, `buildDefaultClip`, `createThreeMonitorClips`. `moveClips` begrenzt das Delta auf frühesten Start ≥ 0 und `trackDelta` auf Spuren 1 bis 3. Rundung auf ms; kollidiert das Ergebnis, werden Delta +0.001 und −0.001 versucht, erst dann `null`.
- [ ] **Step 4:** Expected: PASS. **Step 5: Commit** `feat(web): pure group, insert and template timeline operations`

### Task 6: Snapping

**Files:** Modify `apps/web/src/components/TimelineEditor.tsx`; Test `apps/web/test/TimelineEditor.test.tsx`

**Interfaces:** Consumes `collectSnapPoints`, `snapDelta`, `moveClips` (Task 5).

- [ ] **Step 1: Fehlschlagende Tests** (Spurbreite 600 px = 60 s, also 8 px = 0,8 s).
  - Clip mit 0,5 s Abstand zum Nachbarn loslassen → stößt exakt an, keine Konfliktmeldung, `timeline-snap-guide` war während des Ziehens sichtbar und ist danach weg.
  - Ende rastet am Abspielkopf ein. Trimmen rechts und links rastet an fremden Kanten ein. Mit Alt beim Trimmen nicht.
  - Loop-Grenze bei 10,0 und fremde Kante bei 10,5, Zeiger bei 10,4 → 10,5.
  - Schalter „Magnetisches Einrasten“ (`aria-pressed`, Standard `true`) aus → Position folgt dem Zeiger, Loop-Einrasten ebenfalls aus.
  - Medium aus der Bibliothek 0,5 s neben einer Kante ablegen → Start auf der Kante.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren.** Toleranz `8 * secPerPx`. Eigene Clips sind aus den Einrastpunkten ausgenommen. Der Magnet-Schalter steht rechts in der Abspielleiste vor Undo. Fehlt das passende Icon in `iconoir-react`, das nächstliegende vorhandene nehmen.
- [ ] **Step 4:** Expected: PASS. **Step 5: Commit** `feat(web): magnetic snapping in desktop timeline`

### Task 7: Mehrfachauswahl

**Files:**
- Modify: `apps/web/src/hooks/useStudioController.ts`, `components/TimelineEditor.tsx`, `pages/UploadPage.tsx`, `pages/StatusPage.tsx`
- Test: `apps/web/test/TimelineEditor.test.tsx`, `UploadPage.test.tsx`

**Interfaces:**
- Produces: Controller `selectedClipIds: string[]`, `setSelectedClipIds(ids: string[])`. `selectedClipId` bleibt und ist nur bei genau einem Clip gesetzt; `setSelectedClipId(id | null)` setzt die Liste. `TimelineEditor`-Props `selectedClipIds?: string[]`, `onSelectClips?: (ids: string[]) => void` ersetzen `selectedClipId`/`onSelectClip`. Neue Komponente `MultiClipInspector({ count, onRemove })` in `TimelineEditor.tsx`.

- [ ] **Step 1: Fehlschlagende Tests.**
  - Shift- und Cmd-Klick fügen hinzu und entfernen, Klick ohne Taste wählt nur einen. Cmd/Ctrl+A wählt alle, im Eingabefeld nicht. Escape hebt auf.
  - Rahmen auf leerer Spur wählt alle berührten Clips, mit Shift zusätzlich. Ein einfacher Klick auf leere Fläche hebt auf, das Loslassen nach dem Rahmen nicht.
  - Drei Clips ausgewählt, einen ziehen → alle verschoben, `onChange` genau einmal aufgerufen. Kollision → kein `onChange`, Konfliktmeldung.
  - Klick ohne Bewegung auf einen Clip der Gruppe wählt nur diesen.
  - Entf löscht alle, ein `onChange`. Ein Undo auf der Upload-Seite stellt alle wieder her.
  - Trimmen eines Gruppenmitglieds ändert nur dieses.
  - Shift während des Ziehens eines einzelnen Einzelmonitor-Clips macht ihn weiterhin zum Wand-Clip.
  - Rechte Leiste bei drei: „3 Clips ausgewählt“, Button „Clips entfernen“, kein Feld „Startzeit“. Auf der Canvas kein `wall-selection`.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren.** Auswahl wird erst bei `pointerup` ohne Bewegung (≤ 2 px horizontal, ≤ 4 px vertikal) umgeschaltet. Gruppen-Snapping nutzt Anfang und Ende aller bewegten Clips. Verschwundene IDs werden aus der Auswahl entfernt.
- [ ] **Step 4:** Zusätzlich `MobileStudio.test.tsx`. Expected: PASS. **Step 5: Commit** `feat(web): multi-select in desktop timeline`

### Task 8: Bereichsauswahl, Einfügen, Medien-Hinweis

**Files:**
- Create: `apps/web/src/hooks/useDesktopTimelineActions.ts`, `apps/web/src/components/BereichPicker.tsx`, `apps/web/test/desktopTimelineActions.test.tsx`
- Modify: `components/TimelineEditor.tsx`, `components/MediaLibrary.tsx`, `pages/UploadPage.tsx`, `pages/StatusPage.tsx`, `styles.css`

**Interfaces:**
- Consumes: `insertAssets`, `setClipsBereich` (Task 5), `selectedClipIds` (Task 7).
- Produces:
```ts
export interface TimelineEditorHandle { getTime(): number; revealTime(t: number): void }
export interface MediaPrompt { message: string; nonce: number }
export function useDesktopTimelineActions(controller: StudioController, editorRef: RefObject<TimelineEditorHandle | null>): {
  insertChecked(bereich: ClipBereich): void;
  mediaPrompt: MediaPrompt | null;
  requireChecked(count: 1 | 3): Asset[] | null; // null = Hinweis ausgelöst
};
```
  `TimelineEditor` erhält `ref` und `onInsert?: (bereich: ClipBereich) => void`, die Prop `selectedAssetIds` entfällt. `MediaLibrary` erhält `prompt?: MediaPrompt | null`. `BereichPicker({ value: ClipBereich | null, onChange, disabled? })`.

- [ ] **Step 1: Fehlschlagende Tests.**
  - `group` „Bereich“ mit „Alle“, „1“, „2“, „3“ steht in der Abspielleiste, auch bei eingeklappter Timeline, und nicht mehr in der rechten Leiste. Im Nur-Lesen-Modus fehlen Gruppe und „Einfügen“.
  - Ausgewählter Clip auf 2 → „2“ gedrückt. Klick auf „3“ verschiebt ihn. Gemischte Gruppe → nichts gedrückt. Kollision → Meldung, Timeline unverändert. Tasten A, 1, 2, 3 wirken auf die ganze Gruppe.
  - Ohne Auswahl ist „Alle“ gedrückt, Klick auf „2“ und „Einfügen“ setzt angehakte Medien auf Monitor 2 am Abspielkopf ein, in Reihenfolge des Anhakens. Haken bleiben.
  - Ohne Haken: „Einfügen“ und „+“ ändern die Timeline nicht. `MediaLibrary` hat `data-highlight="true"` und zeigt in `role="status"` „Hake zuerst ein Medium an.“, ohne Medien „Lade zuerst ein Medium hoch.“ `data-highlight` endet nach 2 s. Der Text verschwindet nach Anhaken oder Upload. Zweiter Klick löst erneut aus.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren.** „Bereich“ aus `ClipInspector` entfernen. Hervorhebung per Rahmen und Hintergrund, Animation nur ohne `prefers-reduced-motion`, `scrollIntoView` auf die Medienliste. Alte Ersatzwahl (`assets[0]`) und `earliestFreeStart` entfernen, wo ungenutzt. Während des Tutorials sind alle Aktionen wirkungslos.
- [ ] **Step 4:** Expected: PASS. **Step 5: Commit** `feat(web): area picker with explicit media insertion`

### Task 9: Vorlagen und Tutorialtext

**Files:**
- Modify: `apps/web/src/hooks/useDesktopTimelineActions.ts`, `components/TimelineEditor.tsx`, `pages/UploadPage.tsx`, `pages/StatusPage.tsx`, `hooks/useStudioController.ts`, `tutorial/steps.ts`
- Test: `apps/web/test/{desktopTimelineActions,TimelineEditor,UploadPage,tutorialDemo}.test.ts*`

**Interfaces:** Consumes Task 5 und 8. Produces: Hook-Funktionen `applyFullWall(): void`, `applyThreeMonitors(): void`.

- [ ] **Step 1: Fehlschlagende Tests.**
  - Clip von 0 bis 30 s vorhanden, ein Medium angehakt, Abspielkopf 0, „Querformat über alle drei verteilen“ → Wand-Clip ab 30 s, ausgewählt, Abspielkopf bei 30 s (`aria-valuenow`), obwohl die Timeline vorher nur 30 s lang war.
  - Zwei angehakt → zwei Wand-Clips hintereinander. Zwei Clips ausgewählt, nichts angehakt → beide werden Wand-Clips.
  - „Drei Hochformate nebeneinander“: genau drei Clips ausgewählt → umgeordnet. Sonst drei angehakte → eingefügt. Zwei angehakte → Timeline unverändert, „Hake drei Medien an.“
  - Jede Vorlage ist genau ein Undo-Schritt.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren.** `revealTime` merkt sich das Ziel und springt erst, wenn die neue Timeline gerendert ist, dann scrollt es den Clip in Sicht. `applyFullWallTemplate`, `applyThreeMonitorTemplate`, `TemplateResult`, `templateHint` und die Vorlagen im eingebetteten Fallback von `TimelineEditor` entfernen, betroffene Tests auf die neuen Funktionen umstellen.
- [ ] **Step 4: Tutorialtext** im Schritt `timeline`: „In der Timeline bestimmst du, wann und wie lange etwas läuft. Darüber wählst du, ob ein Clip auf Monitor 1, 2, 3 oder auf allen erscheint.“
- [ ] **Step 5:** `pnpm --filter ./apps/web test`. Expected: PASS. **Step 6: Commit** `fix(web): make templates act on selection and checked media`

### Task 10: Videokopien und Positionsmeldung

**Files:**
- Create: `apps/server/src/media/liveVideos.ts`, `apps/worker/src/liveVideoSync.ts`, `apps/server/test/liveVideos.test.ts`, `apps/worker/test/liveVideoSync.test.ts`
- Modify: `apps/server/src/media/storage.ts`, `media/cleanupService.ts`, `db/schema.ts`, `db/playerStatusRepo.ts`, `routes/device.ts`, `routes/adminBeitraege.ts`, `routes/adminInstagram.ts`, `routes/publicBeitraege.ts`, `packages/shared/src/{types,api}.ts`, `apps/worker/src/{deviceClient,heartbeat,workerLoop,config,ffmpegRunner,index}.ts`, `player/Sources/WallPlayerCore/PlaybackEngine.swift`, `player/Sources/wall-player/main.swift`
- Test: `apps/server/test/device.test.ts`, `apps/worker/test/{heartbeat,workerLoop}.test.ts`, `player/Tests/WallPlayerCoreTests/PlaybackEngineTests.swift`

**Interfaces (Produces):**
- `DeviceHeartbeatRequest.positionAgeMs?: number`; `PlayerStatus.positionAgeMs: number` (Alter zum Zeitpunkt der Antwort: gemeldetes Alter plus Serverzeit seit Empfang); `PlayerStatus.liveVideoVersion: string | null` (zur aktuellen ID).
- Gerät: `GET /api/device/live-videos` → `{ items: { id: string; version: string }[] }`; `PUT /api/device/live-videos/:id?version=<v>` mit `video/mp4`.
- Admin: `GET /api/admin/live-videos/:id` (Range, `Cache-Control: private`); `GET /api/admin/player/status` → `{ status: PlayerStatus | null; online: boolean; laufzeitbalken: boolean }`.
- Server: `pruneLiveVideos(ctx: AppContext): void` behält nur IDs aus aktueller Playlist, Notfall-Beitrag und laufendem Titel, sofern sie noch existieren und nicht gesperrt sind.
- Player: `PlaybackEngine.onItemChange: (() -> Void)?`.

- [ ] **Step 1: Fehlschlagende Server-Tests.**
  - Upload und Abruf mit Range → 206. Admin-Routen ohne Anmeldung und Geräte-Routen ohne Token → 401. Pfadtricks in `id`, Version außerhalb `^[0-9-]+$` → 400, unbekannte ID → 404, Überschreiten des bestehenden Upload-Limits → 413.
  - Neue Version ersetzt die alte erst nach vollständigem Upload.
  - Nach Löschen, Archivieren oder Ablehnen eines Beitrags und nach Sperren oder Ablauf einer Story → 404.
  - Heartbeat mit `positionAgeMs: 400`, Serveruhr 2 s weiter → `positionAgeMs: 2400`. Ohne Feld → Start bei 0. Negativ → 400.
- [ ] **Step 2: Implementieren.** Ablage `live-videos/<id>~<version>.mp4`, in `measureUsedBytes` und `deleteFile` aufnehmen. Upload in temporäre Datei, dann umbenennen. `pruneLiveVideos` in den genannten Lösch- und Sperrpfaden, im Cleanup und bei der Geräteliste aufrufen. Tests: PASS.
- [ ] **Step 3: Fehlschlagende Worker-Tests.**
  - `LiveVideoSync.tick()` vergleicht `playlist.json` (Einträge und Fallback) mit der Serverliste. Version = `<Dateigröße>-<floor(mtimeMs)>`. Gleiche Version → kein ffmpeg. Fehlende oder geänderte → genau eine Kopie pro Tick, zuerst der laufende Titel. Temporäre Datei liegt im System-Temp-Ordner und wird auch nach Fehlern gelöscht. Server ohne Route (404) → still übersprungen.
  - Kein Umwandeln, solange ein Render-Job läuft.
  - Heartbeat sendet `positionAgeMs` = jetzt minus `updatedAt`. Wechselt `currentFile` oder springt die Position zurück, geht binnen 1 s ein zusätzlicher Heartbeat raus, sonst bleibt es beim Intervall.
- [ ] **Step 4: Implementieren.** ffmpeg: `-vf scale=960:-2 -an -c:v libx264 -preset veryfast -crf 28 -pix_fmt yuv420p -g <fps> -movflags +faststart -threads 2`, gestartet mit `nice -n 15`. Prüfintervall 30 s (`WALL_LIVE_VIDEO_POLL_MS`), Statusprüfung 1 s. Tests: PASS.
- [ ] **Step 5: Fehlschlagender Player-Test:** `onItemChange` feuert beim Start, bei jedem Titelwechsel, bei jeder Wiederholung eines Einzeltitels und beim Wechsel in den Leerlauf, sonst nicht.
- [ ] **Step 6: Implementieren.** `main.swift` schreibt bei Wechsel den Status ohne Vorschaubild auf der Main-Queue, mit `engine.stats`, damit `reportStats()` seine Intervallwerte behält. Alle Tests: PASS.
- [ ] **Step 7: Commit** `feat: provide live preview copies and precise playback position`

### Task 11: Live-Vorschau im Admin

**Files:**
- Create: `apps/web/src/components/admin/LiveWallPreview.tsx`, `apps/web/src/lib/livePlayback.ts`, `apps/web/test/{LiveWallPreview.test.tsx,livePlayback.test.ts}`
- Modify: `apps/web/src/api/client.ts`, `components/admin/AdminDashboardDesktop.tsx`, `components/admin/mobile/AdminMobileLive.tsx`

**Interfaces:**
- Consumes: Routen und Felder aus Task 10.
- Produces: `expectedPosition(status: Pick<PlayerStatus, 'positionSeconds' | 'positionAgeMs'>, msSinceResponse: number): number`; `correctedTime(current: number, expected: number, duration: number): number | null` (`null` = nicht springen); `LiveWallPreview({ previewKey }: { previewKey: number })`.

- [ ] **Step 1: Fehlschlagende Tests.**
  - `expectedPosition({ positionSeconds: 10, positionAgeMs: 2400 }, 600)` → `13`.
  - `correctedTime(10, 10.8, 30)` → `null`, `(10, 11.2, 30)` → `11.2`, `(30, 0.5, 30)` → `0.5`, `(30, 31, 30)` → `null`, `(20, 40, 30)` → `30`.
  - Komponente: Status mit Version → stummes `video` mit `playsInline` und Quelle `/api/admin/live-videos/<id>?v=<version>`, kein Standbild. ID null, Version null, `online: false` oder Ladefehler → nur Standbild; offline mit Text „Vorschau veraltet“.
  - Balken `live-progress` folgt `currentTime / duration`, fehlt bei `laufzeitbalken: false`, bei Standbild und bei unbekannter Dauer.
  - Gleiche ID, Position wieder 0 → Video springt an den Anfang und spielt.
  - Abfrage alle 2 s, nicht im Hintergrund-Tab, beendet beim Unmount.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren.** `msSinceResponse` aus `performance.now()`, nie aus der Browser-Uhrzeit. Balken per `requestAnimationFrame` direkt am Element, Höhe `max(3px, 0.26%)`. Desktop und mobil ersetzen ihr `<img>` durch die Komponente. Die Anzeige „Position“ daneben nutzt weiterhin das Dashboard.
- [ ] **Step 4:** Expected: PASS. **Step 5: Commit** `feat(web): smooth live wall preview in admin`

### Task 12: Live-Vorschau in der Mac-App

**Files:**
- Create: `mac-app/Sources/WallControlCore/LivePreviewTarget.swift`, `mac-app/Sources/VideowandApp/LivePreviewView.swift`, `mac-app/Tests/WallControlCoreTests/LivePreviewTargetTests.swift`
- Modify: `mac-app/Sources/WallControlCore/RuntimeStatusMonitor.swift` (`PlayerTelemetry.updatedAt: Date?`), `mac-app/Sources/VideowandApp/StatusDashboardView.swift`

**Interfaces:**
```swift
public enum LivePreviewTarget: Equatable, Sendable {
    case video(url: URL, position: Double)
    case still(isStale: Bool)
    public static func resolve(player: PlayerTelemetry?, mediaDirectory: URL, now: Date, fileExists: (URL) -> Bool) -> LivePreviewTarget
    public static func correctedTime(current: Double, expected: Double, duration: Double) -> Double?
}
```

- [ ] **Step 1: Fehlschlagende Tests.** Position 10 bei 2 s altem Status → `.video(…, 12)`. Kalibrierung, kein `currentFile`, fehlende Datei → `.still(false)`. Veralteter Status → `.still(true)`. `currentFile` mit Pfadanteilen → nur der Dateiname im Medienordner zählt. `correctedTime` mit denselben fünf Fällen wie in Task 11.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Implementieren.** `LivePreviewView` hält einen stummen `AVPlayer` in einem `AVPlayerLayer`, `preventsDisplaySleepDuringVideoPlayback = false`, liest den Status jede Sekunde und pausiert, sobald Fenster und Popover verborgen sind. Balken als eigene Ebene mit 30 Aktualisierungen pro Sekunde, mindestens 3 pt hoch, abhängig von `progressBarEnabled`. Standbild und Kennzeichnung „Vorschau veraltet“ wie bisher, aber nur im Fall `.still`.
- [ ] **Step 4:** `swift test --package-path mac-app` und `swift build --package-path mac-app`. Expected: PASS. **Step 5: Commit** `feat(mac-app): smooth live wall preview`

### Task 13: Gesamtprüfung

- [ ] **Step 1:** `pnpm test`, `pnpm typecheck`, `pnpm build`, `swift test --package-path player`, `swift test --package-path mac-app`. Expected: alles grün.
- [ ] **Step 2:** Lokal mit Testdaten starten und jeden Punkt unter „Abnahme“ der Spec im Browser prüfen: Upload-, Status- und Adminseite bei 1440 px sowie mobil bei 390 px. Screenshots nur im Scratchpad ablegen.
- [ ] **Step 3:** Player lokal mit Fixture und Worker gegen den lokalen Server laufen lassen: `maxSliceMillis` mit und ohne Balken vergleichen (muss unter 1000 / fps bleiben), Schalter in beide Richtungen, Titelwechsel im Admin messen.
- [ ] **Step 4:** `docs/INSTALLATION.md` um Update-Reihenfolge Server → Worker → Player → Mac-App ergänzen und committen: `docs: document rollout of progress bar and live preview`
- [ ] **Step 5:** Offen benennen, was nur an der echten Wand prüfbar ist: Sichtbarkeit der 5 px am Displayrand und Bildstabilität über NDI.

### Task 14: NDI-Simulationsmodus

Läuft nach Task 12 und vor Task 13. Siehe Nachtrag in der Spec.

**Files:**
- Player: `PlayerConfig.swift`, `FrameSink.swift`, neu `SimulationSink.swift`, `wall-player/SimulationWindow.swift`, `main.swift`
- Mac-App: `RuntimeStatusMonitor.swift`, Status- und Menüleistenansicht, `InstallerPipeline.swift`, `ConfigStore.swift`
- Worker `heartbeat.ts`, Server (`schema.ts`, `playerStatusRepo.ts`, `routes/device.ts`), shared, Web (Admin Desktop und mobil)

- [ ] **Step 1:** Player mit Tests (Konfig, Senkenwahl, Rückdrehung), Commit `feat(player): add simulated NDI output window`
- [ ] **Step 2:** Heartbeat, Server, Web und Mac-App mit Tests, Doku, Commit `feat: show simulated NDI state in admin and mac app`
- [ ] **Step 3:** Manueller Lauf mit temporärem Medienordner: Statusdatei, sauberes SIGTERM, `maxSliceMs`.
