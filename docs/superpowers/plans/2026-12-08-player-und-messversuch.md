# Player + Messversuch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein nativer Swift-Player für den Mac mini, der eine lokale Playlist aus 3240×1920-Videos endlos abspielt, jedes Frame in drei um 90° gedrehte 1920×1080-Bilder zerlegt und über drei NDI-Sender ausgibt – plus ein Messversuch, der zeigt, ob der Mac mini 2018 parallel dazu rendern kann.

**Architecture:** Swift Package `WallPlayer` mit Bibliothek `WallPlayerCore` (reine Logik + AVFoundation/CoreImage, testbar) und Executable `wall-player`. Ein `PlaybackEngine` liest Frames per `AVPlayerItemVideoOutput`, ein `FrameSlicer` erzeugt die drei Ausschnitte per CoreImage (Metal), ein `FrameSink`-Protokoll entkoppelt die NDI-Ausgabe (für Tests durch einen Fake ersetzt). Server-Anbindung kommt erst in Plan 3; hier liest der Player `playlist.json` aus einem lokalen Ordner.

**Tech Stack:** Swift 5.9+ (Xcode 16 auf macOS Sonoma 14.6), XCTest, AVFoundation, CoreImage/Metal, NDI SDK for Apple (C-API, `libndi.dylib`), ffmpeg (Homebrew) für Testmaterial und Messversuch, Bash.

**Spec:** `docs/superpowers/specs/2026-12-08-videowall-design.md` (Abschnitte 3, 6, 8.5, 10)

## Global Constraints

- Zielhardware: Mac mini 2018, Intel Core i7 6-Core 3,2 GHz, Intel UHD Graphics 630, 32 GB RAM, macOS Sonoma 14.6.1.
- Eingangsvideo des Players: **3240×1920**, 30 fps, ohne Ton (H.264 oder HEVC).
- Monitor-Ausschnitte: x = 0, 1080, 2160; je **1080×1920**.
- NDI-Ausgabe pro Monitor: **1920×1080**, Querformat, Ausschnitt um 90° gedreht; Drehrichtung je Monitor konfigurierbar (`cw` | `ccw`).
- NDI-Sendernamen Standard: `WALL-1`, `WALL-2`, `WALL-3`.
- Alle drei Sender bekommen pro Quell-Frame **denselben Timecode**.
- Leere oder unbrauchbare Playlist → Notfall-Datei; fehlt auch die → schwarzes Bild, nie „kein Signal" (Sender bleiben aktiv).
- Bildrate Standard 30 fps (konfigurierbar).

## Review Focus

1. **Datei in der Playlist fehlt oder ist defekt** (z. B. halb kopiert) → wird übersprungen, Wiedergabe läuft mit der nächsten weiter, Fehler wird geloggt. Test in Task 3 und Task 6.
2. **Video hat falsche Auflösung** (z. B. 1920×1080 statt 3240×1920) → wird übersprungen statt verzerrt ausgegeben. Test in Task 6.
3. **`playlist.json` wird während der Wiedergabe geändert oder ist kurz ungültiges JSON** → laufender Beitrag spielt weiter, die neue Liste gilt ab dem nächsten Wechsel, ungültige Datei wird ignoriert (letzte gültige Liste bleibt). Test in Task 3.
4. **Alle Einträge fehlen / Notfall-Datei fehlt** → Sender schicken weiter schwarze Frames im Takt. Test in Task 6.
5. **Variable Bildrate oder 25-fps-Quelle** → Ausgabe bleibt bei konfigurierten fps (Frame wird wiederholt/ausgelassen), Timecodes steigen monoton. Test in Task 6.

---

## Dateistruktur

```
player/
  Package.swift
  Sources/
    CNDI/module.modulemap               System-Library-Target für das NDI SDK
    WallPlayerCore/
      WallGeometry.swift                Ausschnitte + Drehung (reine Mathematik)
      PlayerConfig.swift                Konfiguration (JSON)
      Playlist.swift                    playlist.json lesen, Schleife, Notfall
      FrameSlicer.swift                 CVPixelBuffer 3240×1920 → 3× 1920×1080
      FrameSink.swift                   Protokoll + NDISink
      PlaybackEngine.swift              AVFoundation-Wiedergabe, Takt, Wechsel
      Stats.swift                       Frame-Statistik (gesendet, wiederholt, verpasst)
    wall-player/main.swift              Einstieg, Signal-Handling, Log
  Tests/WallPlayerCoreTests/
    WallGeometryTests.swift
    PlayerConfigTests.swift
    PlaylistTests.swift
    FrameSlicerTests.swift
    NDISinkTests.swift                  nur wenn NDI_TESTS=1
    PlaybackEngineTests.swift
    Fixtures/make-fixtures.sh           erzeugt Testvideos mit ffmpeg
deploy/mac/
  de.hochschule.wall-player.plist       LaunchAgent
  install-player.sh
tools/messversuch/
  make-testvideo.sh
  run.sh
  auswerten.sh
  README.md
```

---

### Task 1: Package-Gerüst + WallGeometry

**Files:**
- Create: `player/Package.swift`, `player/Sources/WallPlayerCore/WallGeometry.swift`
- Test: `player/Tests/WallPlayerCoreTests/WallGeometryTests.swift`

**Interfaces:**
- Produces:
  - `enum Rotation: String, Codable { case cw, ccw }`
  - `struct WallGeometry { static let sourceSize = CGSize(width: 3240, height: 1920); static let outputSize = CGSize(width: 1920, height: 1080); static func cropRect(monitor: Int) -> CGRect }` (monitor 0…2; CoreImage-Koordinaten, Ursprung unten links)
  - `static func transform(for rotation: Rotation, monitor: Int) -> CGAffineTransform` – bildet den Ausschnitt auf `(0,0,1920,1080)` ab.

`Package.swift`: Produkte `WallPlayerCore` (library), `wall-player` (executable), Testtarget. Plattform `.macOS(.v14)`. NDI-Target kommt erst in Task 5.

- [ ] **Step 1: Failing tests**

```swift
func testCropRects() {
    XCTAssertEqual(WallGeometry.cropRect(monitor: 0), CGRect(x: 0, y: 0, width: 1080, height: 1920))
    XCTAssertEqual(WallGeometry.cropRect(monitor: 1), CGRect(x: 1080, y: 0, width: 1080, height: 1920))
    XCTAssertEqual(WallGeometry.cropRect(monitor: 2), CGRect(x: 2160, y: 0, width: 1080, height: 1920))
}
func testTransformMapsCropOntoOutput() {
    for r in [Rotation.cw, .ccw] { for m in 0..<3 {
        let out = WallGeometry.cropRect(monitor: m).applying(WallGeometry.transform(for: r, monitor: m))
        XCTAssertEqual(out.integral, CGRect(x: 0, y: 0, width: 1920, height: 1080))
    }}
}
func testCwPutsTopOfPortraitOnRight() {
    // Punkt oben-mitte des Monitors 1 (Hochformat) landet bei cw am rechten Rand, vertikal mittig
    let p = CGPoint(x: 1080 + 540, y: 1919).applying(WallGeometry.transform(for: .cw, monitor: 1))
    XCTAssertEqual(p.x, 1919, accuracy: 1); XCTAssertEqual(p.y, 540, accuracy: 1)
}
func testCcwPutsTopOfPortraitOnLeft() {
    let p = CGPoint(x: 540, y: 1919).applying(WallGeometry.transform(for: .ccw, monitor: 0))
    XCTAssertEqual(p.x, 0, accuracy: 1); XCTAssertEqual(p.y, 540, accuracy: 1)
}
```

- [ ] **Step 2:** `cd player && swift test --filter WallGeometryTests` → FAIL (Typen fehlen).
- [ ] **Step 3:** `WallGeometry` implementieren: Translation um `-cropRect.origin`, dann Rotation ±90° um den Ursprung, dann Translation zurück in den positiven Bereich.
- [ ] **Step 4:** `swift test --filter WallGeometryTests` → PASS.
- [ ] **Step 5:** `git add player && git commit -m "feat(player): package skeleton and wall geometry"`

---

### Task 2: PlayerConfig

**Files:**
- Create: `player/Sources/WallPlayerCore/PlayerConfig.swift`
- Test: `player/Tests/WallPlayerCoreTests/PlayerConfigTests.swift`

**Interfaces:**
- Produces: `struct PlayerConfig: Codable, Equatable { var mediaDir: String; var fallbackFile: String?; var senderNames: [String]; var rotations: [Rotation]; var fps: Int; var statsIntervalSeconds: Int; static func load(from url: URL) throws -> PlayerConfig }`
- Defaults (fehlende Schlüssel): `senderNames = ["WALL-1","WALL-2","WALL-3"]`, `rotations = [.cw,.cw,.cw]`, `fps = 30`, `statsIntervalSeconds = 10`, `fallbackFile = nil`. `mediaDir` ist Pflicht.
- Fehler: `PlayerConfigError.invalid(String)` wenn `senderNames.count != 3`, `rotations.count != 3` oder `fps` nicht in 1…60.

- [ ] **Step 1: Failing tests** – `testDefaultsApplied` (JSON nur mit `mediaDir` → obige Defaults), `testRejectsTwoSenders` (wirft `.invalid`), `testRejectsFps0`, `testMissingMediaDirThrows`.
- [ ] **Step 2:** `swift test --filter PlayerConfigTests` → FAIL.
- [ ] **Step 3:** Implementieren mit eigenem `init(from:)` und `decodeIfPresent`.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(player): config loading with defaults`.

---

### Task 3: Playlist (Schleife, fehlende Dateien, Notfall)

**Files:**
- Create: `player/Sources/WallPlayerCore/Playlist.swift`
- Test: `player/Tests/WallPlayerCoreTests/PlaylistTests.swift`

**Interfaces:**
- Consumes: `PlayerConfig` (Task 2)
- Produces:
  - Dateiformat `<mediaDir>/playlist.json`: `{ "items": ["a.mp4", "b.mp4"], "playNow": "b.mp4" | null, "revision": 7 }`
  - `final class Playlist { init(config: PlayerConfig, fileManager: FileManager = .default); func reload(); func next() -> URL?; var current: URL? { get } }`
  - `next()` Regeln: übernimmt eine neu geladene Liste erst beim Aufruf; `playNow` (bei neuer `revision`) hat Vorrang und danach geht es mit dem Eintrag **nach** `playNow` weiter; am Listenende wieder von vorn; Einträge, deren Datei fehlt oder 0 Byte groß ist, werden übersprungen; ist kein Eintrag spielbar → `fallbackFile` (falls vorhanden) sonst `nil`.
  - `reload()` bei ungültigem JSON: behält die letzte gültige Liste, loggt Warnung.

- [ ] **Step 1: Failing tests** (temporäres Verzeichnis, leere Dummy-Dateien mit 1 Byte):
  - `testLoopsInOrder`: items [a,b,c] → next() liefert a,b,c,a.
  - `testSkipsMissingAndEmptyFiles`: items [a,missing,empty0,c] → a,c,a.
  - `testPlayNowJumpsThenContinuesAfterIt`: aktuell a gespielt, neue revision mit playNow=c bei items [a,b,c,d] → next() = c, dann d, dann a.
  - `testPlayNowOnlyOncePerRevision`: gleiche revision erneut geladen → kein zweiter Sprung.
  - `testFallbackWhenEmpty`: items [] + fallbackFile vorhanden → fallback; ohne fallback → nil.
  - `testInvalidJsonKeepsLastList`: gültig [a,b] laden, dann Datei mit `{"items":[` überschreiben, reload() → next() liefert weiter aus [a,b].
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementieren.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(player): looping playlist with play-now and fallback`.

---

### Task 4: FrameSlicer

**Files:**
- Create: `player/Sources/WallPlayerCore/FrameSlicer.swift`
- Test: `player/Tests/WallPlayerCoreTests/FrameSlicerTests.swift`

**Interfaces:**
- Consumes: `WallGeometry`, `Rotation` (Task 1)
- Produces: `final class FrameSlicer { init(rotations: [Rotation]); func slice(_ source: CVPixelBuffer) throws -> [CVPixelBuffer] }` – liefert genau 3 Puffer, je 1920×1080, `kCVPixelFormatType_32BGRA`, aus einem `CVPixelBufferPool` (keine Neuallokation pro Frame). `FrameSlicerError.wrongSourceSize(width:height:)` bei Quelle ≠ 3240×1920.
- CoreImage mit `CIContext(mtlDevice: MTLCreateSystemDefaultDevice()!, options: [.cacheIntermediates: false])`.

- [ ] **Step 1: Failing tests** – Hilfsfunktion erzeugt einen BGRA-Puffer 3240×1920: Drittel 0 rot, 1 grün, 2 blau; in jedem Drittel oben (obere 100 px) ein weißer Balken.
  - `testEachOutputHasItsMonitorColor`: Mittelpixel von Ausgabe 0/1/2 = rot/grün/blau (±2 pro Kanal).
  - `testCwPutsTopMarkerOnRight`: rotations [.cw,.cw,.cw] → Pixel (1900, 540) in Ausgabe 1 weiß, Pixel (20, 540) grün.
  - `testCcwPutsTopMarkerOnLeft`: rotations [.ccw,.ccw,.ccw] → (20,540) weiß.
  - `testRejectsWrongSize`: 1920×1080-Quelle → wirft `.wrongSourceSize(width: 1920, height: 1080)`.
  - `testOutputSizes`: alle 1920×1080.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementieren: `CIImage(cvPixelBuffer:)` → `cropped(to:)` → `transformed(by:)` → `context.render(_:to:)` in Pool-Puffer.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(player): slice and rotate frames for three monitors`.

---

### Task 5: NDI-Anbindung (CNDI + NDISink)

**Voraussetzung:** NDI SDK for Apple installiert (Standardpfad `/Library/NDI SDK for Apple/`, Header `include/Processing.NDI.Lib.h`, Bibliothek `lib/macOS/libndi.dylib`). In `player/README.md` dokumentieren.

**Files:**
- Create: `player/Sources/CNDI/module.modulemap`, `player/Sources/WallPlayerCore/FrameSink.swift`
- Modify: `player/Package.swift` (systemLibrary-Target `CNDI`, `linkerSettings: [.unsafeFlags(["-L/Library/NDI SDK for Apple/lib/macOS", "-Xlinker", "-rpath", "-Xlinker", "/Library/NDI SDK for Apple/lib/macOS"])]` am Target `WallPlayerCore`)
- Test: `player/Tests/WallPlayerCoreTests/NDISinkTests.swift`

**Interfaces:**
- Produces:
  - `protocol FrameSink: AnyObject { func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) }` (genau 3 Frames, Timecode in 100-ns-Einheiten wie NDI)
  - `final class NDISink: FrameSink { init(names: [String]) throws }` – ruft `NDIlib_initialize()` einmal, erzeugt drei Sender mit `clock_video = false`, sendet BGRA per `NDIlib_send_send_video_v2` (`frame_rate_N = fps`, `frame_rate_D = 1`, `picture_aspect_ratio = 16/9`, progressiv, gleicher `timecode` für alle drei). Puffer werden während des Sendens gelockt (`CVPixelBufferLockBaseAddress` read-only).
  - `NDISinkError.initFailed`, `.senderCreateFailed(name: String)`.

- [ ] **Step 1: Failing test** (übersprungen, wenn `NDI_TESTS` ≠ `1`): `testSendersAreDiscoverable` – NDISink mit Namen `TEST-1..3` erzeugen, ein schwarzes Frame senden, mit `NDIlib_find_create_v2` bis 5 s suchen → alle drei Quellen, deren Name mit `(TEST-1)`, `(TEST-2)`, `(TEST-3)` endet, werden gefunden.
- [ ] **Step 2:** `NDI_TESTS=1 swift test --filter NDISinkTests` → FAIL.
- [ ] **Step 3:** Module map (`header "/Library/NDI SDK for Apple/include/Processing.NDI.Lib.h"`, `link "ndi"`) und `NDISink` implementieren.
- [ ] **Step 4:** → PASS. Zusätzlich manuell: NDI Studio Monitor/Tools zeigt die drei Quellen.
- [ ] **Step 5:** Commit `feat(player): NDI sink with three synchronized senders`.

---

### Task 6: PlaybackEngine

**Files:**
- Create: `player/Sources/WallPlayerCore/PlaybackEngine.swift`, `player/Sources/WallPlayerCore/Stats.swift`, `player/Tests/WallPlayerCoreTests/Fixtures/make-fixtures.sh`
- Test: `player/Tests/WallPlayerCoreTests/PlaybackEngineTests.swift`

**Interfaces:**
- Consumes: `Playlist` (Task 3), `FrameSlicer` (Task 4), `FrameSink` (Task 5), `PlayerConfig` (Task 2)
- Produces:
  - `final class PlaybackEngine { init(config: PlayerConfig, playlist: Playlist, slicer: FrameSlicer, sink: FrameSink, clock: TickSource = DispatchTickSource()); func start(); func stop(); var stats: Stats { get } }`
  - `protocol TickSource { func start(fps: Int, handler: @escaping (_ tickIndex: Int64) -> Void); func stop() }` – Tests nutzen eine schnelle Fake-Quelle.
  - `struct Stats { var sent: Int; var repeated: Int; var skippedFiles: Int; var blackFrames: Int; var maxSliceMillis: Double }`
- Verhalten: pro Tick neuestes verfügbares Frame aus `AVPlayerItemVideoOutput` (`kCVPixelFormatType_32BGRA`) holen; kein neues Frame → letztes erneut senden (`repeated += 1`); Timecode = `tickIndex * 10_000_000 / fps` (monoton). Am Ende eines Items (`AVPlayerItemDidPlayToEndTime`) → `playlist.reload()` und `playlist.next()`; nächstes Item wird vorgeladen (`AVQueuePlayer` mit max. 2 Items). Datei nicht ladbar oder Videotrack ≠ 3240×1920 (`naturalSize` geprüft beim Laden) → überspringen, `skippedFiles += 1`. `playlist.next() == nil` → schwarze Frames senden (`blackFrames += 1`), alle 5 s erneut `reload()`.

`make-fixtures.sh` erzeugt mit ffmpeg: `ok_3s.mp4` (3240×1920, 30 fps, 3 s, testsrc2), `ok25_3s.mp4` (25 fps), `wrongsize.mp4` (1920×1080, 2 s), `broken.mp4` (die ersten 4 KB von ok_3s.mp4). Tests überspringen, wenn Fixtures fehlen, mit Hinweis auf das Skript.

- [ ] **Step 1: Failing tests** (FakeSink sammelt `(timecode, frames.count)`; Echtzeit-Tick mit 30 fps, Timeout 10 s):
  - `testPlaysFileAndSendsTriples`: Playlist [ok_3s] einmal abspielen → alle Sendungen haben 3 Frames, Anzahl Sendungen in 3 s = 90 ±5.
  - `testTimecodesStrictlyIncrease`.
  - `testSkipsWrongSizeAndBroken`: Playlist [wrongsize, broken, ok_3s] → `skippedFiles == 2`, danach werden Frames aus ok_3s gesendet.
  - `testBlackWhenNothingPlayable`: Playlist [] ohne Fallback → nach 1 s `blackFrames > 20`, Sendungen laufen weiter.
  - `test25fpsSourceOutputsAt30`: Playlist [ok25_3s] → ~90 Sendungen in 3 s, `repeated > 0`.
- [ ] **Step 2:** `bash Tests/WallPlayerCoreTests/Fixtures/make-fixtures.sh && swift test --filter PlaybackEngineTests` → FAIL.
- [ ] **Step 3:** Implementieren (`DispatchTickSource` über `DispatchSourceTimer` mit `.strict`, auf eigener Queue mit QoS `.userInteractive`).
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(player): playback engine with looping, skipping and black fallback`.

---

### Task 7: Executable, Statistik-Log, LaunchAgent

**Files:**
- Create: `player/Sources/wall-player/main.swift`, `deploy/mac/de.hochschule.wall-player.plist`, `deploy/mac/install-player.sh`, `player/README.md`

**Interfaces:**
- Consumes: alles aus Task 2–6
- Produces: CLI `wall-player --config <pfad>`; schreibt alle `statsIntervalSeconds` eine JSON-Zeile nach stdout: `{"t":"2026-…Z","sent":…,"repeated":…,"skippedFiles":…,"blackFrames":…,"maxSliceMs":…,"current":"a.mp4"}`. SIGTERM → sauberes `stop()`, Exit 0.
- LaunchAgent: `RunAtLoad`, `KeepAlive = true`, Log nach `~/Library/Logs/wall-player.log`. `install-player.sh`: `swift build -c release`, Binary nach `/usr/local/bin/wall-player`, Konfig-Vorlage nach `~/Library/Application Support/wall-player/config.json` (nur wenn nicht vorhanden), Plist nach `~/Library/LaunchAgents/`, `launchctl bootstrap gui/$(id -u)`.

- [ ] **Step 1:** Smoke-Test als Skript `player/Tests/smoke.sh`: baut Release, startet `wall-player` mit Konfig auf Fixture-Ordner (Playlist [ok_3s]) für 6 s, sendet SIGTERM; erwartet Exit 0 und ≥ 1 Statistikzeile mit `"sent"` > 100.
- [ ] **Step 2:** `bash player/Tests/smoke.sh` → FAIL.
- [ ] **Step 3:** `main.swift`, Plist, Install-Skript, README (Voraussetzungen: Xcode 16, NDI SDK, Homebrew-ffmpeg; automatische Anmeldung aktivieren; Ruhezustand/Bildschirmschoner aus).
- [ ] **Step 4:** → PASS. Manuell: `install-player.sh` auf dem Mac mini, nach Neustart + Auto-Login erscheinen `WALL-1..3` im Netz, `launchctl kickstart -k` startet neu.
- [ ] **Step 5:** Commit `feat(player): CLI, stats log and launch agent`.

---

### Task 8: Messversuch

**Files:**
- Create: `tools/messversuch/make-testvideo.sh`, `tools/messversuch/run.sh`, `tools/messversuch/auswerten.sh`, `tools/messversuch/README.md`

**Interfaces:**
- Consumes: `wall-player` (Task 7), Statistik-JSON-Zeilen.
- Produces: Bericht `tools/messversuch/ergebnis-<datum>.md` mit Kennzahlen je Phase.

Testvideos (`make-testvideo.sh`, ffmpeg):
- `sync_3240x1920.mp4`: 10 min, 30 fps; in **jedem** Drittel groß die Frame-Nummer und ein laufender Balken – zum Abfotografieren aller drei Monitore (Sync-Kontrolle).
- `last_3240x1920.mp4`: 10 min, 30 fps, realistisches Bewegtmaterial (`testsrc2` + Rauschen), H.264 per `h264_videotoolbox`.
- `quelle_4k.mp4`: 10 min 3840×2160 als Render-Eingang.

`run.sh` misst drei Phasen à 5 min, Statistik-Intervall 5 s, parallel CPU/RAM per `top -l 0 -s 5 -stats pid,cpu,mem` (ohne root):
1. nur Wiedergabe (`last`),
2. Wiedergabe + paralleles Rendern `quelle_4k.mp4` → 3240×1920 mit `ffmpeg -c:v h264_videotoolbox` unter `taskpolicy -b`,
3. Wiedergabe + paralleles Rendern ohne `taskpolicy` (Worst Case).

`auswerten.sh` erzeugt den Bericht: je Phase `repeated`-Anteil in %, `maxSliceMs`, CPU-Mittel/Max von wall-player und ffmpeg, Render-Geschwindigkeit (`speed=` aus ffmpeg-Log).

**Akzeptanz:** Phase 1: `repeated` < 0,1 %, keine sichtbaren Ruckler. Ergebnis von Phase 2 entscheidet (im Bericht festhalten):
- `repeated` < 0,5 % und keine sichtbaren Ruckler → „Sofort rendern" darf neben der Wiedergabe laufen.
- sonst → Worker rendert nur im Nachtfenster; „Sofort rendern" pausiert die Wiedergabe nicht, sondern rendert gedrosselt (Ansatz in Plan 3 festlegen).

- [ ] **Step 1:** `make-testvideo.sh` schreiben und ausführen → drei Dateien mit erwarteter Auflösung (`ffprobe` prüft 3240×1920 / 3840×2160, 30 fps).
- [ ] **Step 2:** `run.sh` + `auswerten.sh` schreiben; Trockenlauf mit 30 s je Phase → Bericht entsteht mit allen Kennzahlen.
- [ ] **Step 3:** Voller Lauf auf dem Mac mini mit angeschlossenen BirdDogs; währenddessen `sync`-Video kurz laufen lassen und alle drei Monitore gemeinsam fotografieren (Frame-Nummern vergleichen, Abweichung im Bericht notieren).
- [ ] **Step 4:** Bericht mit Entscheidung „parallel rendern ja/nein" committen.
- [ ] **Step 5:** Commit `chore(messversuch): scripts and results for Mac mini 2018`.
