# Videowand Hochschule – Design

Stand: 2026-12-08 · Status: Entwurf zur Freigabe

## 1. Absicht und Warum

An der Hochschule hängen drei Full-HD-Monitore im **Hochformat** nebeneinander und bilden zusammen eine querformatige Videowand. Heute bespielt ein Mac Mini mit **TouchDesigner** die Monitore über **NDI** (drei BirdDog-Konverter → HDMI). Inhalte landen in einem freigegebenen Sciebo-Ordner; ein Admin verschiebt Dateien von Hand in `_active`, TouchDesigner spielt ab, was dort liegt.

Probleme heute:
- TouchDesigner ist für diese Aufgabe schwergewichtig und nicht performant genug.
- Querformat-Material (FHD/4K, 16:9) muss für drei Hochformat-Monitore passend sein; zwischen den Monitoren „verschwinden" je ca. 99 px (Rahmen-/Bezel-Kompensation). Wer Inhalte erstellt, muss das heute selbst wissen und beachten.
- Das Kuratieren per Dateiverschieben ist umständlich und fehleranfällig.

Ziel: ein System **ohne TouchDesigner**, mit
1. einer öffentlichen (intern weitergegebenen) Upload-Seite mit **Timeline-Editor**, in dem man per Drag & Drop festlegt, was wie lange auf welchem Monitor läuft – inklusive „ein Querformat über alle drei" und „drei Hochformate nebeneinander",
2. einer **Admin-Seite**, die den `_active`-Ordner ersetzt (Freigabe, Warteschlange, was läuft gerade),
3. einem schlanken, performanten **Player** auf dem Mac Mini, der weiterhin NDI an die BirdDogs liefert.

## 2. Ziele, Nicht-Ziele, Anti-Ziele

**Ziele**
- Uploader:innen brauchen kein Wissen über Pixelmaße oder Bezel: der Editor zeigt die Wand maßstabsgetreu inklusive Stege.
- Ein Upload = ein **Beitrag** (fest, vom Uploader komponiert). Der Admin gibt frei, ordnet die Warteschlange, spielt sofort ab, entfernt – er ändert Beiträge **nicht**.
- Ruckelfreie, bildgenau synchrone Wiedergabe auf allen drei Monitoren; nahtlose Übergänge zwischen Beiträgen.
- Mac Mini läuft unbeaufsichtigt: startet nach Neustart/Absturz selbst, spielt auch bei Serverausfall die zuletzt bekannte Playlist weiter.

**Nicht-Ziele (v1)**
- Kein Rendern im Browser der Uploader (WebCodecs/ffmpeg.wasm) – evtl. später.
- Keine Benutzerkonten für Uploader, kein Hochschul-SSO.
- Admin kann Beiträge nicht mischen oder bearbeiten.
- Keine Übergangseffekte zwischen Clips, kein Ton (siehe Annahmen).
- Keine Hardware-Änderung: Mac Mini + NDI + BirdDog bleiben.

**Anti-Ziele** (wäre ein Fehlschlag, auch wenn es technisch läuft)
- Monitore laufen sichtbar auseinander oder ruckeln.
- Die Wand wird schwarz, weil Server/Netz kurz weg sind oder die Queue leer ist.
- Betrieb ist aufwendiger als heute (manuelle Installationsorgien auf dem Mac, Dateien von Hand schieben).
- Rendern auf dem Mac beeinträchtigt die laufende Wiedergabe.

## 3. Rahmenbedingungen

- **Hardware fest:** Mac mini 2018 (Intel Core i7 6-Core 3,2 GHz, Intel UHD Graphics 630, 32 GB RAM, macOS Sonoma 14.6.1) + 3× BirdDog NDI→HDMI + 3× 1920×1080-Monitore im Hochformat (je 1080×1920).
- **Signalformat:** Jeder BirdDog bekommt heute ein **1920×1080-Querformat-Bild** per NDI und gibt es 1:1 aus; die Monitore sind physisch gedreht. Der Player muss also jeden 1080×1920-Ausschnitt **um 90° gedreht** in ein 1920×1080-NDI-Bild legen. Drehrichtung je Monitor ist im Admin einstellbar (Kalibrierseite), weil sie von der Montage abhängt.
- **Intel-Mac:** Hardware-Codierung/Dekodierung über Quick Sync bzw. T2 (VideoToolbox) für H.264/HEVC 8 Bit ist vorhanden, aber deutlich schwächer als bei Apple Silicon. Gleichzeitiges Rendern und Abspielen ist das größte technische Risiko → **erster Meilenstein ist ein Messversuch** (Wiedergabe 3240×1920 @30 fps mit 3× NDI-Ausgabe, parallel dazu ein Render-Auftrag; CPU/GPU-Last und verworfene Frames messen). Fällt er schlecht aus, rendert der Worker nur gedrosselt oder in Zeitfenstern (z. B. nachts), was das Design sonst nicht ändert.
- **Mac-Betrieb:** Automatische Anmeldung erlaubt; das Team installiert selbst. Player läuft als LaunchAgent in der angemeldeten Sitzung.
- **Speicher:** Reverse Proxy begrenzt nicht (Uploadgröße, Timeouts, WebSockets ok). Speicherplatz soll sparsam genutzt werden (siehe Aufräumregeln in 9).
- **Server:** vorhandener Hochschulserver mit Docker; dort läuft die Webapp. Der Server ist bereits stark ausgelastet → **kein Video-Rendering auf dem Server**.
- **Rendering auf dem Mac Mini**, parallel zur Wiedergabe.
- **Zugang:** Upload-Seite ohne Login (Link wird nur intern weitergegeben); ein einzelnes Admin-Login. Bot-Schutz nicht erforderlich.
- Eingangsmaterial: Videos FHD/4K (vorwiegend 16:9) und Standbilder.

## 4. Approaches (betrachtet und entschieden)

Bei der Sprach-/Stack-Wahl ging es vor allem um den Player, weil dort die Performance entschieden wird.

| | Webapp | Worker | Player | Bewertung |
|---|---|---|---|---|
| **A (gewählt)** | TypeScript (React + Node) | TypeScript (Node + ffmpeg) | **Swift** (AVFoundation + Metal + NDI-SDK) | Native Hardware-Dekodierung ohne Kopien, robust als Dienst; zweite Sprache nur im kleinen Player. |
| B | TypeScript | Python | Python + GStreamer + NDI-Plugin | Wenig Code, aber GStreamer/NDI-Plugin auf macOS mühsam zu installieren und zu debuggen – genau die Wartungslast, die man loswerden will. |
| C | TypeScript | TypeScript | TypeScript (NDI-Bindings) | Eine Sprache, aber Rohbilder 3240×1920 durch JS → Performance-Engpass. Verworfen. |

**Entscheidung:** A (vom Team gewählt).

Weitere Entscheidung: **Vorab-Rendering**. Jeder Beitrag wird einmalig zu **einer** Videodatei der Wandfläche gerendert; der Player dekodiert eine Datei und schneidet sie erst bei der Ausgabe in drei Teile. Ein Decoder, eine Uhr → die drei Monitore sind per Konstruktion synchron. Alternative „drei getrennte Dateien" verworfen (Sync-Risiko). Alternative „Rendern im Browser" vorerst verworfen (Browser-Unterschiede, langsam mit ffmpeg.wasm).

## 5. Architektur

```
 [Browser: Upload-Link, ohne Login]        [Browser: Admin-Login]
            │ Dateien hochladen + Timeline          │ freigeben, Queue, „jetzt spielen"
            ▼                                       ▼
 ┌──────────────── Hochschulserver (Docker) ────────────────┐
 │  wall-server: Node (API + ausgelieferte React-App)        │
 │  SQLite-DB · Volume mit Originaldateien                   │
 └───────────────────────────┬──────────────────────────────┘
                             │ nur ausgehende HTTPS-Verbindungen vom Mac
                             ▼
 ┌──────────────────────── Mac Mini ─────────────────────────┐
 │  wall-worker (Node): holt Render-Aufträge, ffmpeg mit      │
 │    VideoToolbox-Hardware-Encoder, legt Ergebnis lokal ab,  │
 │    meldet Status + Vorschaubild an Server                  │
 │  wall-player (Swift): Playlist vom Server, lokaler Cache,  │
 │    Decode → Crop in 3 Teile → 3× NDI-Sender                │
 └─────────────────────────────┬─────────────────────────────┘
                               ▼
                 3× BirdDog → 3× Monitor (Hochformat)
```

Der Mac muss vom Server aus **nicht** erreichbar sein; er fragt den Server ab (Polling bzw. WebSocket, vom Mac initiiert).

## 6. Die Wand-Geometrie

- Jeder Monitor: 1080×1920 (Hochformat).
- **Bezel** `b` = Breite des „unsichtbaren" Streifens zwischen zwei Monitoren in Pixeln, Standard **99 px**, im Admin konfigurierbar (Kalibrierseite mit Testbild).
- **Virtuelle Leinwand** (das, was der Editor zeigt): `(3·1080 + 2·b) × 1920` = **3438×1920** bei b=99 (≈ 16:9).
- **Ausgabedatei** (was gerendert wird): **3240×1920** – die Bezel-Streifen sind herausgeschnitten. Player schneidet bei x = 0, 1080, 2160 je 1080 px breit.
- Ändert sich `b`, müssen freigegebene Beiträge neu gerendert werden (Worker kann das als Stapelauftrag tun).

## 7. Datenmodell (Kern)

```
Asset      { id, beitragId, originalName, typ: video|bild, breite, hoehe, dauer?, pfad }
Beitrag    { id, titel, einreicherName, kontakt?, status, erstelltAm,
             timeline: Timeline, renderStatus, renderFehler?, dauer, vorschauBild? }
  status:  eingereicht | freigegeben | abgelehnt | archiviert
Timeline   { version: 1, clips: Clip[] }
Clip       { id, assetId,
             bereich: "alle" | 1 | 2 | 3,       // über die ganze Wand oder ein Monitor
             start: Sekunden, dauer: Sekunden,   // Position auf der Timeline
             inPunkt?: Sekunden,                 // für Videos: ab wo im Quellclip
             einpassung: "füllen" | "einpassen", // cover (zuschneiden) | contain (Ränder schwarz)
             versatz?: { x, y } }                // Bildausschnitt verschieben bei „füllen"
QueueEintrag { beitragId, position }
Einstellungen { bezelPx, fps, notfallBeitragId, adminPasswortHash,
                renderFensterStart, renderFensterEnde, archivZiel, drehungProMonitor }
```

Regeln:
- Zu jedem Zeitpunkt darf in einem Bereich nur ein Clip liegen; ein Clip mit `bereich: "alle"` belegt alle drei Monitore.
- Beitragsdauer = Ende des letzten Clips. Lücken = schwarz.
- Standbild-Standarddauer beim Hineinziehen: 30 s (wie im bisherigen TouchDesigner-Setup); Videos: ihre Länge (kürzbar).
- Das Timeline-Format ist ein gemeinsamer TypeScript-Typ für Editor, Server und Worker (ein Paket im Monorepo).

## 8. Komponenten

### 8.1 Upload-Seite (öffentlich, React)
1. Titel + **Name der einreichenden Person** (beides Pflicht, freies Textfeld, keine Prüfung), Kontakt (optional). Der Name wird überall mit angezeigt: im Admin-Eingang, in der Warteschlange, bei „Jetzt läuft" und im Archiv (`beitrag.json` und Ordnername, z. B. `Videowand/2026-12_Weihnachtsfeier_Max-Muster/`).
2. Dateien per Drag & Drop hochladen; **fortsetzbarer Upload** (tus-Protokoll), weil 4K-Dateien groß sind. Server prüft Typ und liest Metadaten (ffprobe ist im Server-Container leichtgewichtig vorhanden; nur Analyse, kein Rendering).
3. **Timeline-Editor**:
   - Oben: Vorschau der Wand maßstabsgetreu (drei Hochformate mit sichtbaren Stegen), abspielbar (Canvas-Vorschau im Browser; muss nicht pixelgenau sein).
   - Darunter vier Spuren: **„Ganze Wand"**, **Monitor 1**, **Monitor 2**, **Monitor 3**.
   - Asset aus der Mediathek auf eine Spur ziehen; Clip verschieben, Kanten ziehen = Dauer ändern; Clip anklicken → Einpassung/Versatz/In-Punkt.
   - Schnellaktionen: „Querformat über alle drei verteilen" (= Clip auf Spur „Ganze Wand", füllen) und „Drei Hochformate nebeneinander" (drei Clips gleicher Dauer auf Monitor 1–3).
   - Konflikte (Überlappung „Ganze Wand" mit Monitor-Spur) werden beim Ablegen verhindert/visuell markiert.
4. Absenden → Status „eingereicht". Der Uploader bekommt einen **privaten Status-Link** (nicht ratbare ID), über den er den Status sehen und bis zur Freigabe noch bearbeiten/zurückziehen kann.

### 8.2 Admin-Seite (Login mit einem Admin-Passwort)
- **Jetzt läuft:** Beitrag, Fortschritt, Live-Vorschaubild (vom Player gemeldet), Player-Status (online, letzte Meldung, NDI-Sender aktiv).
- **Eingang:** eingereichte Beiträge mit Vorschau (Editor im Nur-Lese-Modus) → freigeben / ablehnen.
- **Warteschlange:** freigegebene, fertig gerenderte Beiträge; Reihenfolge per Drag & Drop; „Jetzt abspielen"; aus Queue nehmen; archivieren/löschen.
- **Render-Status:** geplant (Nachtfenster) / läuft (Fortschritt) / fertig / Fehler (mit Meldung, „erneut versuchen"); Knopf „Sofort rendern".
- **Einstellungen:** Bezel-Breite + Kalibrier-Testbild, Notfall-Beitrag, fps.

Freigabe löst den Render-Auftrag aus. Erst fertig gerenderte Beiträge kommen in die Queue (neu freigegebene hinten an).

**Wiedergabe-Logik (vom Team bestätigt: Schleife):** Die Queue läuft endlos in Schleife über alle Beiträge darin. Beiträge bleiben drin, bis der Admin sie herausnimmt. „Jetzt abspielen" springt zu diesem Beitrag; danach geht es mit dem in der Queue folgenden Beitrag weiter (Call). Der Notfall-Beitrag läuft nur, wenn die Queue leer ist.

### 8.3 wall-server (Node + TypeScript, Docker)
- REST/JSON-API (z. B. Fastify), liefert die gebaute React-App aus.
- SQLite (Datei im Volume); Originaldateien im Volume.
- Endpunkte für den Mac (per **Geräte-Token** abgesichert): Render-Auftrag holen, Original-Assets herunterladen, Status/Vorschaubild melden, Playlist abrufen, Heartbeat senden.
- Admin-Session per Cookie; Passwort aus Umgebungsvariable beim ersten Start.
- Läuft hinter dem vorhandenen Reverse Proxy der Hochschule.

### 8.4 wall-worker (Node + TypeScript, Mac Mini)
- Holt Aufträge per Polling; lädt Originale; baut aus der Timeline einen **ffmpeg-filter_complex** (scale/crop/pad je Clip auf die virtuelle Leinwand 3438×1920, dann Bezel-Streifen herausschneiden → 3240×1920).
- Encoding mit **VideoToolbox** (Hardware), H.264 High (oder HEVC), konstante Bildrate, ohne Ton, ein Keyframe-Intervall von 1 s.
- **Rendert standardmäßig nachts** in einem einstellbaren Zeitfenster (Vorschlag 01:00–06:00). Freigegebene Beiträge warten bis dahin mit Status „geplant". Im Admin gibt es pro Beitrag **„Sofort rendern"**; dann startet der Auftrag direkt (mit niedriger Priorität neben der Wiedergabe).
- Läuft mit niedriger Priorität (`nice`/`taskpolicy`), immer nur ein Auftrag gleichzeitig. Ein Auftrag, der über das Nachtfenster hinaus läuft, wird zu Ende gerendert.
- Ergebnis landet im lokalen Medien-Ordner des Players; Server bekommt Status, Dauer, Vorschaubild (JPEG).
- Dienst per `launchd`, Neustart bei Absturz.

### 8.5 wall-player (Swift, Mac Mini)
- Holt regelmäßig die Playlist (geordnete Liste von Beitrags-IDs + „Jetzt abspielen"-Befehl); hält eine lokale Kopie, spielt bei Serverausfall weiter.
- Dekodiert mit **AVFoundation** (Hardware), nimmt Frames per `AVPlayerItemVideoOutput`, schneidet mit Metal/CoreImage drei 1080×1920-Bereiche heraus, dreht jeden um 90° (Richtung je Monitor konfigurierbar) in ein 1920×1080-Bild und sendet sie über **drei NDI-Sender** (feste Namen, z. B. `WALL-1`, `WALL-2`, `WALL-3`) im Takt der Datei.
- Nahtloser Übergang: nächsten Beitrag vorladen (AVQueuePlayer).
- Leere Queue oder fehlende Datei → Notfall-Beitrag; fehlt auch der → Standbild/Logo, nie „kein Signal".
- Meldet Heartbeat, aktuellen Beitrag, Position und alle paar Sekunden ein Vorschaubild an den Server.
- Dienst per `launchd` (Login-Agent oder Daemon), Neustart bei Absturz.

## 9. Betrieb

- **Server:** `docker compose up` mit einem Container + zwei Volumes (DB, Medien). Backups = Volumes sichern.
- **Mac:** Installationsskript, das ffmpeg (statisch gebaut, mitgeliefert oder via Homebrew), Node-Worker, Player-App und die `launchd`-Plists installiert; Konfiguration (Server-URL, Geräte-Token) in einer Datei.
- **Aufräumregeln (Call):** Uploads max. 4 GB pro Datei. Originale abgelehnter Beiträge werden nach 14 Tagen gelöscht. **Archivierte Beiträge** werden in das bestehende Archiv der Hochschule (Social Media, Eventfotos) exportiert: ein eigener Ordner pro Beitrag mit Originaldateien, gerendertem Video, Vorschaubild und einer `beitrag.json` (Titel, Einreicher, Timeline, Laufzeitraum). Nach erfolgreichem Export werden die Dateien auf dem Server gelöscht. Das Archiv besteht aus normalen Ordnern auf dem Hochschul-VPS (verwaltet über Filebrowser Quantum). Der Archivordner wird per Docker-Bind-Mount in den `wall-server`-Container eingehängt; der Export schreibt dort in einen Unterordner (z. B. `Videowand/<JJJJ-MM>_<titel>/`). Der Zielordner ist im Admin konfigurierbar. Dateirechte (Benutzer/Gruppe) müssen so passen, dass Filebrowser Quantum die Dateien sehen und verwalten kann; ggf. danach den Index von Filebrowser neu anstoßen. Nie abgesendete Entwürfe werden nach 7 Tagen gelöscht. Auf dem Mac liegen nur gerenderte Dateien von Beiträgen in der Queue plus Notfall-Beitrag; was aus der Queue fliegt, wird lokal gelöscht. Die Admin-Seite zeigt den belegten Speicher auf Server und Mac.
- **Migration:** Sciebo-`_active` wird abgelöst; bestehende Inhalte kann der Admin einmalig als Beiträge hochladen.

## 10. Annahmen / Calls (vom Assistenten gesetzt, bitte prüfen)

- Kein Ton (Monitore ohne Lautsprecher).
- Ausgabe 30 fps (konfigurierbar); Quellmaterial wird darauf konvertiert.
- Bezel-Standard 99 px, Gesamtleinwand 3438×1920.
- Uploader erhalten einen privaten Status-Link; Bearbeiten nur bis zur Freigabe.
- Originaldateien bleiben auf dem Server, solange der Beitrag eingereicht oder freigegeben ist; danach Export ins Archiv bzw. Löschung (siehe 9).
- Render-Nachtfenster standardmäßig 01:00–06:00.
- Upload-Größe max. 4 GB pro Datei; Aufräumregeln wie in 9.
- Drehung der NDI-Bilder passiert im Player (nicht im gerenderten Video), damit die Drehrichtung ohne Neu-Rendern einstellbar bleibt.
- Ausgabe-Codec H.264 per Hardware; HEVC als Option, falls Dateigrößen stören.
- Synchronität: Ziel ist „mindestens so gut wie heute mit TouchDesigner". Die drei NDI-Sender bekommen identische Zeitstempel/Timecodes pro Frame; früh im Projekt wird mit einem Testvideo (laufender Zähler über alle drei Monitore) gemessen. Frame-genaue Synchronisierung über die BirdDog-Empfänger hinweg ist kein eigenes Arbeitspaket, solange der Test unauffällig ist.

## 11. Dem Builder überlassen

- Konkrete Bibliotheken (Fastify vs. Express, dnd-kit vs. eigene Timeline-Komponente, ORM ja/nein).
- Polling vs. WebSocket zwischen Mac und Server.
- Exakte ffmpeg-Filterketten und Encoder-Parameter (Bitrate), solange die Wiedergabe ruckelfrei ist.
- Wie der Player die drei Ausschnitte technisch erzeugt (Metal, CoreImage, Offsets), solange sie synchron und kopierarm sind.
- UI-Gestaltung im Detail.
