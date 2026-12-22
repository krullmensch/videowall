# Desktop-Studio-Feinschliff und Laufzeitbalken auf der Wand

Datum: 2026-12-22 · Status: Freigegeben

## Warum

Annahme (nicht vom Auftraggeber bestätigt): Einreichende sollen ohne Einweisung zurechtkommen, und wer vor der Wand steht, soll sehen, wie lange ein Beitrag noch läuft.

## Ziele

### 1. Laufzeitbalken auf der echten Wand
- 5 px hoch, unterste Pixelzeilen, ein durchgehender Balken über 3240 px: Er läuft erst über Monitor 1, dann 2, dann 3.
- Weiß auf halbtransparenter schwarzer Spur, damit er auf hellen und dunklen Inhalten sichtbar ist.
- Der Player zeichnet ihn live, in Wandkoordinaten vor Zuschnitt und Drehung (`FrameSlicer.slice`). Fortschritt = Position / Dauer des laufenden Items (`PlaybackEngine`).
- Gilt für Beiträge und Instagram-Stories. Kein Balken bei Kalibrierbild, Fallback-Bild, Leerlauf oder unbekannter Dauer.
- Er ist auch in der Live-Vorschau im Admin und in der Mac-App sichtbar und läuft dort flüssig (Punkt 8).
- **Schalter „Laufzeitbalken“** in den Admin-Einstellungen (Desktop und mobil) und in der Mac-App an der Live-Vorschau. Beide bedienen dieselbe Einstellung: Aus heißt aus auf der Wand und in beiden Vorschauen. Standard: an.
- Die Einstellung liegt auf dem Server und gelangt über `playlist.json` zum Player, wie Drehung und fps. Fehlt das Feld (älterer Server), gilt „an“. Eine Änderung greift ohne Neustart und ohne neues Rendern, das laufende Video läuft weiter.
- Die Mac-App ändert sie mit ihrem Geräte-Token über einen neuen Geräte-Endpunkt, der nur dieses eine Feld annimmt. Ist der Server nicht erreichbar, springt der Schalter zurück und zeigt den Fehler.
- Die Editor-Vorschau im Upload-Bereich zeigt den Balken nicht.

### 2. Kopfzeile
- „Beitrag einreichen“ in der Navigation oben links entfällt. Der Absende-Button oben rechts bleibt.
- Außerhalb des Admins steht dort nur „Admin-Bereich“ (`/admin`), im Admin nur „Upload-Bereich“ (`/`).
- Beschriftung ab `md` sichtbar, darunter nur das Icon mit `aria-label`.

### 3. Texte und Styling
- Leere Canvas: die drei Schritte stehen als nummerierte Liste untereinander.
- Keine Großschreibung per CSS mehr: `ui.label`, `sectionLabel` in `adminMobileUi.ts`, Timeline-Kopf „Monitore“, Wochentage im Datumswähler, `MobileTopBar`. Gilt für Desktop, Mobil und Admin.
- `ui.label` wird 12 px, `font-medium`, `text-zinc-300`, ohne `tracking-wide`. Feldbeschriftungen in der rechten Leiste, inklusive „Abspielzeitraum“, sehen dadurch gleich aus.
- Rechte Leiste im Upload-Bereich: Überschrift „Beitrag einreichen“ und Erklärsatz entfallen. Eine nur für Screenreader sichtbare `h1` bleibt.
- Button „Vorschau“ über der Canvas entfällt. Der abgeschnittene Bildrest bei „Wand-Ausschnitt“ ist immer sichtbar, solange der Clip ausgewählt ist (heutiger Standard).

### 4. Bereichsauswahl zwischen Canvas und Timeline
- `[Alle] [1] [2] [3]`, Einfachauswahl, mittig in der Abspielleiste. Damit liegt sie direkt unter der Canvas und kostet keine Höhe.
- „Bereich“ entfällt in der rechten Leiste. „Projektion“ bleibt dort.
- Mit Auswahl: zeigt den Bereich der ausgewählten Clips und ändert ihn. Bei gemischten Bereichen ist kein Feld aktiv. Bei Kollision bleibt alles unverändert und die Konfliktmeldung erscheint.
- Ohne Auswahl: legt das Ziel für den neuen Button „Einfügen“ daneben fest (Start: „Alle“). Er setzt die angehakten Medien am Abspielkopf ein, bei Belegung in die nächste passende Lücke. Mehrere Medien landen in der Reihenfolge des Anhakens hintereinander.
- **Nur Angehaktes wird eingefügt.** Das gilt für „Einfügen“, die „+“-Buttons je Spur und die Vorlagen. Es gibt keinen Ersatz durch das erste oder neueste Medium. Ist nichts angehakt, passiert in der Timeline nichts. Stattdessen leuchtet die Medien-Leiste links rund 2 s auf (Rahmen und Hintergrund, bei `prefers-reduced-motion` ohne Animation), scrollt zur Medienliste und zeigt „Hake zuerst ein Medium an.“, bei leerer Liste „Lade zuerst ein Medium hoch.“ Der Text wird auch Screenreadern gemeldet und verschwindet, sobald etwas angehakt oder hochgeladen ist.
- Neu hochgeladene Medien werden nicht automatisch angehakt. Haken bleiben nach dem Einfügen gesetzt.
- Die „+“-Buttons je Spur und Drag & Drop bleiben. Die Tasten A, 1, 2, 3 wirken wie die Buttons.
- Im Nur-Lesen-Modus ausgeblendet.

### 5. Timeline
- **Fester Maßstab:** 60 s füllen immer exakt die sichtbare Spurbreite ohne Beschriftungsspalte. Pixel pro Sekunde ändern sich nie durch Clips, Ziehen oder Trimmen, nur durch die Fensterbreite. Längere Beiträge verlängern den scrollbaren Bereich.
- Die Spurhöhe bleibt gleich, wenn der horizontale Scrollbalken erscheint.
- **Loops:** Die schwarzen Eckkerben entfallen. Loop-Grenzen bleiben an der gestrichelten Kontur erkennbar.
- **Snapping:** Anfang und Ende eines Clips rasten beim Verschieben und Trimmen innerhalb von 8 px an Kanten anderer Clips, Abspielkopf und 0 ein. Medien aus der Bibliothek rasten beim Ablegen mit dem Anfang ein. Hilfslinie beim Einrasten.
- Ein Magnet-Schalter in der Abspielleiste schaltet es ab, Standard an, nicht gespeichert. Alt schaltet es beim Trimmen kurzzeitig ab. Beim Verschieben behält Alt seine heutige Funktion (Wand-Clip auf Einzelmonitor).
- Rasten Clipkante und Loop-Grenze gleichzeitig, gewinnt der nähere Punkt. Ein eingerasteter Clip darf nicht wegen Rundung als Kollision gelten.

### 6. Mehrfachauswahl (nur Desktop)
- Shift- oder Cmd/Ctrl-Klick fügt Clips hinzu oder entfernt sie. Aufziehen eines Rahmens auf leerer Spurfläche wählt alle berührten Clips, mit Shift zusätzlich zur Auswahl. Cmd/Ctrl+A wählt alle, Escape hebt auf.
- Shift während des Ziehens macht einen einzelnen Clip weiterhin zum Wand-Clip. Als Klick gilt eine Bewegung unterhalb der Ziehschwelle.
- Ziehen an einem ausgewählten Clip verschiebt die Gruppe. Abstände bleiben, der früheste Clip stoppt bei 0. Vertikal wandern Einzelmonitor-Clips gemeinsam um dieselbe Zahl Spuren, begrenzt auf 1 bis 3, Wand-Clips bleiben Wand-Clips. Kollidiert ein Clip, wird die ganze Gruppe nicht verschoben.
- Entf löscht alle ausgewählten Clips. Trimmen wirkt nur auf den gegriffenen Clip.
- Jede Gruppenaktion ist genau ein Undo-Schritt.
- Rechte Leiste bei mehreren Clips: „3 Clips ausgewählt“ und „Clips entfernen“, keine Einzelwerte. Auf der Canvas erscheint dann kein Bearbeitungsrahmen.

### 7. Vorlagen
- **Querformat über alle drei:** Sind Clips ausgewählt, werden sie zu Wand-Clips. Sonst wird jedes angehakte Medium als Wand-Clip eingefügt, hintereinander.
- **Drei Hochformate:** Sind genau drei Clips ausgewählt, kommen sie in zeitlicher Reihenfolge (bei gleichem Start nach Spur) auf Monitor 1, 2, 3, mit gemeinsamem Start beim frühesten Clip und „Monitor füllen“. Ihre Dauern bleiben. Sonst werden die ersten drei angehakten Medien eingefügt. Sind weniger als drei angehakt, leuchtet die Medien-Leiste auf und zeigt „Hake drei Medien an.“
- Neues landet am Abspielkopf, bei Belegung in der nächsten passenden Lücke. Umgewandelte Clips behalten ihren Start oder rücken in die nächste passende Lücke.
- Danach sind die betroffenen Clips ausgewählt, der Abspielkopf springt auf ihren Anfang und die Timeline scrollt dorthin.

Punkte 3 bis 7 gelten für die Upload- und die Statusseite, da beide denselben Editor nutzen.

### 8. Live-Vorschau als Video (Admin und Mac-App)
- Statt des Standbilds läuft das fertige Video des aktuellen Beitrags oder der Story stumm mit, an der vom Player gemeldeten Stelle. Der Laufzeitbalken liegt als eigene Ebene darüber, mindestens 3 px hoch, und folgt der Videoposition und dem gemeinsamen Schalter.
- **Kein zusätzliches Standbild neben dem Video.** Das vorhandene Standbild erscheint nur anstelle des Videos: bei Testbild, Fallback-Bild, Leerlauf, veraltetem Status oder solange noch keine Videokopie vorliegt. Bei veraltetem Status ist es als veraltet gekennzeichnet.
- **Mac-App:** spielt die Datei aus dem Medienordner ab, nur solange die Vorschau sichtbar ist.
- **Admin (Desktop und mobil):** Der Worker erzeugt nach jedem Rendern eine kleine H.264-Kopie (960 px breit, ohne Ton, Faststart) und lädt sie einmalig hoch. Für bereits gerenderte Videos holt er das aus der vorhandenen Datei nach, einzeln und mit niedriger Priorität. Neu gerendert wird nichts.
- Der Server liefert die Kopien nur an angemeldete Admins aus, mit Range-Unterstützung. Er löscht sie zusammen mit dem Beitrag oder der Story und ersetzt sie nach neuem Rendern.
- **Gleichlauf:** Der Player schreibt seinen Status bei jedem Wechsel sofort, sonst wie bisher. Der Worker meldet Wechsel innerhalb von etwa 1 s. Die Meldung enthält das Alter der Position, damit die Uhren der Geräte nicht übereinstimmen müssen. Zwischen Meldungen läuft das Video frei weiter und springt erst ab 1 s Abweichung nach. Im Admin sind beim Wechsel wenige Sekunden Verzug in Ordnung.
- Am Videoende bleibt das letzte Bild stehen, bis der nächste Wechsel gemeldet ist. Läuft derselbe Beitrag erneut, beginnt er von vorn.

## Nicht-Ziele
- Kein Livestream des tatsächlich ausgegebenen Bildes. Die Vorschau zeigt, was laut Player läuft.

- Keine Kombinationen wie Monitor 1+3, keine Änderung am Timeline-Schema oder am Rendern. Server und Worker ändern sich nur für die Einstellung des Laufzeitbalkens und die Live-Vorschau.
- Kein Ripple: Lücken schließen sich nicht von selbst.
- Keine Mehrfachauswahl und keine neue Bereichsauswahl auf Mobil.
- Kein Zoom der Desktop-Timeline.

## Rahmenbedingungen

- Undo/Redo, Tutorial, Nur-Lesen-Ansicht im Admin und die mobile Oberfläche funktionieren weiter.
- Snapping, Lückensuche und Gruppenverschieben liegen als reine Funktionen in `apps/web/src/lib/timelineOps.ts`. `collectSnapPoints`, `snapTime` und `findInsertStart` existieren dort bereits.
- Der Balken muss innerhalb der Bildzeit des Players bleiben. Der erste Aufruf wird wie der bisherige Slice vorgewärmt.
- Der Balken wird erst sichtbar, wenn der Player auf dem Wand-Mac aktualisiert ist. Für die Schalter müssen zusätzlich Server, Worker und Mac-App aktualisiert sein.

## Ansätze

**Laufzeitbalken**
- *Player live (gewählt):* gilt sofort für alle Inhalte und lässt die Dateien unverändert. Braucht ein Player-Update.
- *Fest ins Video rendern:* kein Player-Update, aber alle bestehenden Beiträge und Stories müssten neu gerendert werden.

**Schalter für den Laufzeitbalken**
- *Eine gemeinsame Einstellung auf dem Server (gewählt):* Admin und Mac-App zeigen immer denselben Stand. Die Mac-App braucht zum Umschalten eine Verbindung.
- *Eigene lokale Einstellung in der Mac-App:* ginge offline, aber die beiden Schalter könnten sich widersprechen.

**Live-Vorschau**
- *A, mitlaufendes Video (vom Auftraggeber gewählt):* flüssig und schonend für die Ausspielung, zeigt aber den Soll-Zustand.
- *B, Livestream vom Player:* zeigt das echte Bild, belastet aber den Wand-Mac dauerhaft und braucht Streaming-Technik auf dem Server.

**Bereichsauswahl**
- *A, Einfachauswahl (vom Auftraggeber gewählt):* passt zum Datenmodell und ersetzt die Buttons der Sidebar.
- *B, Kombinationen:* flexibler, legt aber mehrere Clips pro Medium an.

**Timeline-Maßstab**
- *Fest, 60 s = Spurbreite (gewählt):* keine Sprünge, lange Beiträge werden gescrollt.
- *Immer alles einpassen:* kein Scrollen, streckt aber bei jeder Längenänderung. Das ist genau das gemeldete Problem.

## Umsetzung

Nacheinander, da 2 bis 5 größtenteils dieselbe Datei `TimelineEditor.tsx` berühren. Nach jedem Paket laufen Tests und Typecheck.

| Paket | Inhalt |
|---|---|
| 1 | Laufzeitbalken im Player, Einstellung über Server und Worker, Schalter in Admin und Mac-App (Punkt 1), unabhängig von den übrigen |
| 2 | Kopfzeile, Texte, Styling, Loop-Kerben, Vorschau-Button (Punkte 2, 3, Teil von 5) |
| 3 | Maßstab und Snapping (Punkt 5) |
| 4 | Mehrfachauswahl, dann Bereichsauswahl (Punkte 6, 4) |
| 5 | Vorlagen, Tutorialtexte anpassen (Punkt 7) |
| 6 | Live-Vorschau als Video in Admin und Mac-App (Punkt 8), baut auf Paket 1 auf |

Sonnet setzt alle Pakete um, Opus prüft am Ende den gesamten Stand.

Timeline-Dehnung und Vorlagenfehler werden zuerst mit einem fehlschlagenden Test nachgestellt. Die Ursachen wurden bisher nur im Code gelesen.

## Nachtrag: NDI-Simulationsmodus (2026-12-22)

Entscheidung: Das MacBook übernimmt die Rolle des späteren Wand-Macs, damit der ganze Ablauf gegen den echten Server testbar ist, ohne NDI SDK, Empfänger oder Mac mini.

- `config.json`: `simulation` (Standard `false`, dann ändert sich nichts).
- Mit `true` sendet der Player nie NDI, sondern zeigt genau die Ausgabe-Buffer zurückgedreht in einem Fenster „Videowand – Simulation (kein NDI)“.
- Eine simulierte Ausgabe heißt überall „NDI aktiv (Simulation)“ (Mac-App orange, Admin mit gelbem Punkt), Statusdatei `sinkKind: "simulation"`, Heartbeat-Feld `simulation`.
- Der Server unterscheidet Macs nicht: Nur ein Mac darf gleichzeitig das Geräte-Token benutzen.

## Abnahme

- Player-Test: Bei 50 % ist Monitor 1 voll, Monitor 2 halb, Monitor 3 leer, in beiden Drehrichtungen an der physisch unteren Kante, genau 5 px.
- Balken im Admin ausschalten: Er verschwindet auf der Wand und in beiden Vorschauen, und die Mac-App zeigt „aus“. Umgekehrt genauso.
- Live-Vorschau: Video und Balken laufen in Admin und Mac-App flüssig, ein Wechsel erscheint im Admin nach wenigen Sekunden. Bei Testbild erscheint das Standbild.
- „Einfügen“, „+“ und beide Vorlagen ohne Haken: Die Timeline bleibt unverändert, die Medien-Leiste leuchtet auf.
- Ein Clip wird über 60 s hinaus gezogen: Pixel pro Sekunde und Spurhöhe bleiben gleich, der Clip bleibt unter der Maus.
- Zwei Clips stoßen per Snapping lückenlos und ohne Konfliktmeldung aneinander.
- Drei Clips gemeinsam verschieben, dann einmal Undo: alle drei sind zurück.
- Vorlage bei belegter Timeline: Das Ergebnis ist sofort auf der Canvas zu sehen.
- Sichtprüfung im Browser auf Upload-, Status- und Admin-Seite sowie mobil.
