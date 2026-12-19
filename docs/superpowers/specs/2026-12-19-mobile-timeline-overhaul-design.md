# Mobile-Timeline-Überarbeitung (Spuren 1·2·3, Filmstreifen, Undo, Hochformat-Fix)

Datum: 2026-12-19 · Status: Entwurf zur Freigabe

## Intent / Warum

Das Mobile-Studio (`apps/web/src/components/mobile/*`) arbeitet heute mit *Szenen*: Alle Medien einer Szene teilen sich Start und Dauer, die Szenenleiste zeigt nur Text-Chips („Szene 1 · 13s“). Das ist für Videos zu ungenau (Dauer in 0,5-s-Schritten, „Video loopt“ ab irgendeinem Punkt), Löschen/Sortieren ist umständlich (Menü + Scrollen), und man sieht nicht, was auf welchem Monitor läuft.

Ziel: eine Touch-Timeline nach dem Vorbild von Instagram Edits / DaVinci Resolve – drei Spuren übereinander (eine pro Monitor), Clips mit Filmstreifen-Thumbnails, freie Positionierung, magnetisches Einrasten. Dazu Undo/Redo, ein Fix für falsch skalierte Hochformat-Fotos und einige Aufräumarbeiten.

## Ziele

1. **Neue Mobile-Timeline** mit drei Spuren **1 · 2 · 3** (Bezeichnung überall nur noch „1/2/3“, nicht „M1“ oder „Monitor 1“ in der Timeline). Ein Wand-Clip (`bereich: 'alle'`) ist ein Block über alle drei Spuren.
2. **Filmstreifen-Thumbnails** auf jedem Clip, Kachelhöhe = Spurhöhe, Kacheln nebeneinander über die Clipbreite verteilt (wie DaVinci). Bilder: das Bild als wiederholte Kachel. **Auch in der Desktop-Timeline** (`TimelineEditor.tsx`).
3. **Freie Spuren (Variante 2):** Jede Spur hat eigene Schnitte. Lücken sind erlaubt (Monitor dort schwarz). Löschen schließt Lücken **nicht** (kein Ripple).
4. **Clip-Länge:**
   - Video: Länge = Videolänge (ab 0) × Loops. Einstellbar nur „× Loops“ (− / + , ganze Zahlen ≥ 1). Keine freie Dauer mehr.
   - Bild: frei per Trimm-Griffen ‹ › (Feinauflösung, kein 0,5-s-Raster), rastet magnetisch an Clip-Kanten der *anderen* Spuren, an Kanten der eigenen Nachbarclips und am Abspielkopf ein. So endet ein Bild exakt mit einem Video daneben.
5. **Bedienung (kein Long-Press nötig):**
   - Tippen auf Clip = auswählen (gelber Rahmen à la Edits).
   - Ziehen auf **ausgewähltem** Clip = verschieben (horizontal in der Zeit, vertikal auf andere Spur; Wand-Clips nur horizontal). Rastet an Kanten/Abspielkopf ein. Überlappung auf derselben Spur ist nicht erlaubt (Clip landet nicht oder wird an nächste freie Position geschnappt).
   - Ziehen auf nicht ausgewähltem Clip / leerer Fläche = Timeline scrollen.
   - Kleines **✕** auf dem (ausgewählten) Clip löscht ihn sofort (rückgängig per Undo).
   - Der bisher gewünschte „Wackelmodus“ zum Sortieren entfällt – durch freies Verschieben überflüssig.
6. **Abspielkopf fest in der Mitte**, Timeline scrollt darunter (wie Edits); Zeitlineal oben. Pinch-Zoom der Zeitachse ist erwünscht, falls ohne großen Aufwand machbar (sonst feste sinnvolle Skala + Zoom-Buttons).
7. **Vorschau loopt dauerhaft** die ganze Timeline (Mobile und Desktop). Ein Schalter zum Abschalten kommt *später*, nicht jetzt.
8. **Medien hinzufügen:** landet am Abspielkopf auf der gewählten Spur (1, 2, 3 oder Wand). Ist dort belegt → nächste freie Lücke dahinter, die lang genug ist (sonst ans Spurende). „Synchron“ legt dasselbe Medium zeitgleich auf 1, 2 und 3. Mehrfachauswahl verteilt wie bisher sinnvoll (bestehende Logik in `assignAssetsToMonitors` als Vorbild).
9. **Undo / Redo** als Buttons in der Mobile-Top-Bar; auf Desktop zusätzlich Buttons + **Cmd/Ctrl+Z** und **Cmd/Ctrl+Shift+Z**. Verlauf: letzte 50 Timeline-Zustände. Ersetzt das bisherige Einmal-Rückgängig im Toast auf Mobile.
10. **„Start im Video“ entfällt** auf Mobile (`MobileEditSheet`) und Desktop (`TimelineEditor`, Feld `inPunkt`). Neue Clips: `inPunkt = 0`. Bestehende Clips behalten ihren Wert (Datenmodell bleibt, nur UI weg).
11. **Begriff „Szene“ → „Clip“** in der gesamten Mobile-UI inkl. Tutorial-Texten.
12. **Layout-Icon** in der Mobile-Tool-Dock-Leiste: drei schwarz-weiße Hochkant-Rechtecke nebeneinander (statt `ViewGrid` 2×2), Stil wie das bestehende Logo-SVG, aber monochrom.
13. **Hochformat-Fix** (Bug): siehe unten.
14. **Hochformat-Hinweis:** Wird ein Hochformatbild (Seitenverhältnis ≈ 9:16 bzw. hoch) als Wand-Clip platziert, erscheint ein Toast: „Hochformat passt genau auf einen Bildschirm“ mit Aktionen **„Synchron auf 1·2·3“** und **„Weitere Medien wählen“**. Bei „Einpassen“ liegt es dann korrekt nur auf dem mittleren Monitor.

## Hochformat-Bug: Ursache und Fix

Befund (Screenshots 10:52/10:53, Szene 2 „Wand“): Bei „Einpassen“ belegt das Foto ~74 % der Wandbreite bei voller Höhe = Seitenverhältnis 4:3 quer (2560×1920 auf 3438×1920). Das Foto ist aber hochkant. Ursache: iPhone-JPEGs/HEIC sind quer gespeichert mit EXIF-Orientation (6/8). `apps/server/src/media/probe.ts` liest `width/height` per ffprobe und dreht nur bei Video-`rotation` – EXIF-Orientation bei Bildern wird ignoriert → `breite/hoehe` vertauscht gespeichert. Browser (`<img>`/Canvas) zeichnet automatisch gedreht → Hochformat-Bitmap in Querformat-Rect gestaucht.

Fix:
- Probe liest EXIF-Orientation bei Bildern (ffprobe-Tags/Side-Data oder kleine EXIF-Lib) und tauscht `breite/hoehe` bei Orientation 5–8.
- Bestehende Assets: einmalige Korrektur (Migration/Backfill beim Serverstart oder Admin-Skript) für Bilder mit falscher Orientierung.
- Worker-Render (`apps/worker/src/timelineFilterBuilder.ts`, `-loop 1 -i`): prüfen, ob ffmpeg 9.x die EXIF-Orientation beim Bild-Input anwendet; falls nicht, explizit drehen (`transpose`), damit Render = Vorschau. Mit Testbild (EXIF 6) verifizieren.
- Erst reproduzieren (Testdatei mit EXIF-Orientation 6), dann fixen.

## Nicht-Ziele

- Kein Ripple-/Magnet-Spur-Verhalten (Lücken bleiben).
- Kein Loop-Aus-Schalter (später).
- Kein Trimmen des Video-*Starts* (wegen Wegfall „Start im Video“).
- Keine Änderung am Render-Pipeline-Format (`Timeline`-Schema bleibt `version: 1`).
- Keine Änderung am Admin-Bereich.

## Anti-Ziele (wäre ein Fehlschlag, selbst wenn es technisch läuft)

- Timeline ruckelt / scrollt nicht flüssig auf iPhone, oder Thumbnails laden spürbar nach bzw. funktionieren im Stromsparmodus nicht.
- Vorschau und gerendertes Wand-Video weichen ab (z. B. Hochformat in Vorschau richtig, im Render falsch).
- Bestehende eingereichte Beiträge/Entwürfe ändern sich durch das Update sichtbar.
- Versehentliches Verschieben beim Scrollen (deshalb: nur ausgewählte Clips sind ziehbar).

## Constraints

- Datenformat: bestehendes `Timeline`/`Clip` aus `packages/shared/src/types.ts` und Validierung in `packages/shared/src/timeline.ts` (inkl. `overlap`-Prüfung, Loop-Helfer `videoLoopCycleDuration`, `computeVideoLoopSegments`). Mobile bearbeitet künftig direkt diese Timeline – die Szenen-Schicht (`apps/web/src/lib/mobileScenes.ts`, `isMobileSceneCompatible`, „komplexe Desktop-Spuren“-Hinweis) entfällt. Desktop-Entwürfe sind damit auch mobil voll editierbar.
- Rendering der Wand-Vorschau bleibt `WallPreviewCanvas` + `PlaybackClock`.
- iOS Safari ist Hauptziel (Touch, Low-Power-Mode, keine verlässlichen Long-Presses).
- Server hat ffmpeg/ffprobe (Docker-Image), Worker auf Mac mit ffmpeg.
- Bestehende Tests (vitest) müssen weiter laufen; neue Logik testgetrieben.
- Tutorial (`apps/web/src/tutorial/*`, `data-tour="mobile-szenen"` u. a.) muss an neue UI angepasst werden.

## Approaches (betrachtet)

- **A – Eigene Mobile-Touch-Timeline + gemeinsame Logik-Lib + serverseitige Filmstreifen (gewählt).** Reine Rechenlogik aus `TimelineEditor.tsx` (Snapping, Loop-Snap, Überlappung, Einfügeposition) wandert nach `apps/web/src/lib/` bzw. `packages/shared`. Neue Mobile-Timeline-Komponente nutzt sie. Filmstreifen erzeugt der Server per ffmpeg einmalig als Sprite (N Frames nebeneinander) und liefert sie über einen neuen Endpoint; Altbestand lazy beim ersten Abruf. Trade-off: mehr neuer Code, dafür flüssig auf iPhone, unabhängig vom Low-Power-Mode, Desktop bekommt dieselben Streifen gratis.
- **B – Desktop-Timeline touch-fähig machen, Thumbnails im Browser per `<video>`-Seek + Canvas.** Weniger neuer Code, aber Desktop-Timeline ist maus-/zoom-zentriert; viele Video-Seeks sind auf iOS langsam und im Low-Power-Mode blockiert (bekanntes Problem aus der Wiedergabe). Verworfen.
- **(früher verworfen) Gemeinsame Schnitte über alle Spuren (Szenen beibehalten).** Einfacher, aber Nutzer wollte freie Spuren.

## Vom Nutzer entschieden

- Freie Spuren (Variante 2), Lücken bleiben frei, Spurnamen „1 · 2 · 3“.
- Video-Länge = Videolänge × Loops; Bilder frei trimmbar mit Magnet-Snap.
- Bedienung: Tippen wählt, ausgewählter Clip ist ziehbar, ✕ löscht; kein Wackelmodus.
- Einfügen am Abspielkopf / nächste freie Lücke; „Synchron“ = 1·2·3 gleichzeitig.
- Hochformat-Toast mit zwei Aktionen.
- Undo/Redo (50 Schritte), Cmd+Z / Cmd+Shift+Z auf Desktop.
- „Start im Video“ weg; bestehende Werte bleiben.
- Dauer-Loop in Vorschau auf Mobile + Desktop.
- Layout-Icon: drei monochrome Hochkant-Rechtecke.
- Weg A; Filmstreifen auch auf Desktop.

## Festlegungen nach Builder-Check (Claudes Calls, vom Nutzer prüfbar)

1. **Bestandsclips & Loops:** Bestehende Clips bleiben unverändert, bis sie bearbeitet werden. Loop-Zyklus = `videoLoopCycleDuration` (= `asset.dauer − inPunkt`). Angezeigte Loops = `dauer / Zyklus`, gerundet auf eine Nachkommastelle (z. B. „× 1,4“). Erstes − / + rastet auf ganze Vielfache (`N × Zyklus`, N ≥ 1). Kein Loops-Feld im Datenmodell; wird aus `dauer` berechnet.
2. **Desktop behält freie Videodauer** (mit dem vorhandenen Loop-Snap beim Trimmen). Die Loops-Regel gilt nur für die Mobile-UI; Mobile muss daher Nicht-Vielfache darstellen können (Punkt 1).
3. **EXIF-Backfill** korrigiert `breite/hoehe` aller betroffenen Bild-Assets (Bugfix; Entwürfe sollen richtig aussehen). `versatz` ist normiert (−1…1) und braucht keine Anpassung. Bereits gerenderte Wand-Videos werden **nicht** automatisch neu gerendert.
4. **Ziehen/Ablegen:** Passt der Clip am Zielort nicht (Überlappung laut bestehender `overlap`-Regel, Wand kollidiert mit 1/2/3), schnappt er an die nächstgelegene freie Position, in die er passt; gibt es keine in sinnvoller Nähe, springt er zurück. Gleiche Lücken-Logik wie beim Einfügen. Monitor-Clips wechseln per Vertikal-Ziehen zwischen 1/2/3; Wechsel Monitor ↔ Wand nur über das Layout-Sheet, nicht per Ziehen.
5. **Trimm-Griffe:** nur bei Bildern, an beiden Enden (linker Griff verschiebt Start, Ende bleibt). Mindestlänge = bestehendes `MIN_DAUER` des Desktops. Videos haben keine Griffe, nur „× Loops“.
6. **Filmstreifen-Fallback:** Solange das Sprite fehlt oder fehlschlägt: Poster (`/api/assets/:id/poster`) als wiederholte Kachel, sonst neutrale Fläche mit Typ-Icon. Sprite-Endpoint `/api/assets/:id/filmstrip` mit derselben Zugriffsregel wie `/api/assets/:id/file`; Erzeugung lazy beim ersten Abruf und zusätzlich direkt nach Upload.

## Dem Builder überlassen

- Genaue Snap-Toleranz (px-basiert, Richtwert ~8–12 px), Spurhöhe, Zoomstufen.
- Anzahl Frames pro Filmstreifen-Sprite und Auflösung (Richtwert: 1 Frame/Sekunde, max. ~60 Frames, Höhe ~96 px), Cache-Header, Speicherort im Storage.
- Wie die Bearbeiten-/Layout-Sheets an die neue Auswahl gekoppelt werden (Auswahl = aktiver Clip statt aktive Szene).
- Darstellung von Wand-Clips über drei Spuren und Konflikte (Wand-Clip vs. Monitor-Clips im selben Zeitraum: nicht erlaubt bzw. wie heutige `overlap`-Validierung).
- Migration bestehender lokaler Mobile-Zustände (Szenen → Timeline ist ohnehin `scenesToTimeline`).
- Reihenfolge der Arbeitspakete; Aufteilung auf Subagents (Präferenz Nutzer: Standard-Tasks über lokales Qwen-Modell, schwierige Tasks – Timeline-Interaktion, Datenmodell-Umbau, EXIF/Render – mit Sonnet/Opus).
