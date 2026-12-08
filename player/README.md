# wall-player

Nativer Player für die Videowand. Er spielt Videos mit 3240×1920 (30 fps, ohne Audio) und zerlegt jedes Frame in drei Streifen von 1080×1920. Jeder Streifen wird gedreht und als 1920×1080 über einen von drei NDI-Sendern (`WALL-1..3`) ausgegeben, alle mit demselben Timecode. Ist die Playlist leer oder nichts abspielbar, sendet er das Fallback-Video oder Schwarzbilder, nie „kein Signal“.

## Voraussetzungen (Mac mini)

- macOS 14, Xcode 16 (oder Command Line Tools mit Swift 5.9+)
- **NDI SDK for Apple** unter `/Library/NDI SDK for Apple`, mit `include/Processing.NDI.Lib.h` und `lib/macOS/libndi.dylib` (Download auf ndi.video). Liegt das SDK woanders, setzt man beim Bauen `NDI_SDK_DIR=<SDK-Wurzel>`. Fehlt der Header, lässt SwiftPM die NDI-Targets weg: Der Player baut dann trotzdem, verwirft aber alle Frames (`NullSink`, Warnung im Log).
- Homebrew-ffmpeg, nur für Testvideos und den Messversuch: `brew install ffmpeg`
- Systemeinstellungen:
  - **Automatische Anmeldung** des Player-Benutzers aktivieren, weil der LaunchAgent in der Benutzersitzung läuft.
  - **Ruhezustand aus**: unter Energie Ruhezustand verhindern, zusätzlich `sudo pmset -a sleep 0 displaysleep 0 disksleep 0`.
  - **Bildschirmschoner aus**.

## Installation

```bash
deploy/mac/install-player.sh
```

Das Skript erledigt Folgendes:

- Release-Build und Installation nach `/usr/local/bin/wall-player`.
- Konfig-Vorlage nach `~/Library/Application Support/wall-player/config.json`, aber nur, wenn dort noch keine liegt.
- Medienordner `~/WallMedia` mit leerer `playlist.json` anlegen.
- LaunchAgent `de.hochschule.wall-player` (RunAtLoad, KeepAlive) installieren und starten.

Nach einem Neustart mit Auto-Login sind `WALL-1..3` im NDI-Netz sichtbar.

| Aktion | Befehl |
|---|---|
| Log | `tail -f ~/Library/Logs/wall-player.log` |
| Neustart | `launchctl kickstart -k gui/$(id -u)/de.hochschule.wall-player` |
| Stoppen | `launchctl bootout gui/$(id -u)/de.hochschule.wall-player` |

## Konfiguration

```json
{
  "mediaDir": "/Users/wand/WallMedia",
  "fallbackFile": "fallback.mp4",
  "senderNames": ["WALL-1", "WALL-2", "WALL-3"],
  "rotations": ["cw", "cw", "cw"],
  "fps": 30,
  "statsIntervalSeconds": 10
}
```

`mediaDir` ist Pflicht. Alle anderen Schlüssel sind optional, ihre Defaults stehen oben (bei `fallbackFile` ist der Default `null`).

- `rotations`: pro Monitor die Drehung im Uhrzeigersinn (`cw`) oder gegen den Uhrzeigersinn (`ccw`).
- `fallbackFile`: relativ zu `mediaDir` oder als absoluter Pfad.

Die Playlist `<mediaDir>/playlist.json` wird am Ende jedes Videos neu eingelesen:

```json
{ "items": ["a.mp4", "b.mp4"], "playNow": null, "revision": 7 }
```

- Ist `playNow` gesetzt und die `revision` neu, kommt diese Datei als nächste dran.
- Fehlende oder leere Dateien werden übersprungen.
- Dateien mit falscher Größe oder ohne lesbaren Videotrack werden ebenfalls übersprungen und in `skippedFiles` gezählt (jede unveränderte Datei nur einmal).
- Ist kein Eintrag abspielbar, sendet der Player Schwarzbilder und liest die Playlist alle 5 s neu ein.

## Statistik

Der Player schreibt alle `statsIntervalSeconds` eine JSON-Zeile nach stdout. Die Zähler zählen kumulativ seit dem Start, nur `maxSliceMs` gilt jeweils für das letzte Intervall.

```json
{"blackFrames":0,"current":"a.mp4","maxSliceMs":4.1,"repeated":12,"sent":9000,"skippedFiles":0,"t":"2026-12-08T20:00:00Z"}
```

| Feld | Bedeutung |
|---|---|
| `sent` | gesendete Frame-Tripel |
| `repeated` | Ticks ohne neues Quellframe, das letzte Tripel wurde erneut gesendet |
| `blackFrames` | Ticks mit Schwarzbild |
| `maxSliceMs` | langsamster Zerlegevorgang im Intervall |
| `current` | laufende Datei, `null` bei Schwarzbild |

SIGTERM oder SIGINT beendet den Player sauber mit Exit 0. Vorher gibt er noch eine letzte Statistikzeile aus.

## Entwicklung

```bash
cd player
bash Tests/WallPlayerCoreTests/Fixtures/make-fixtures.sh   # Testvideos (git-ignoriert)
swift test
bash Tests/smoke.sh                                        # Release-Build + 6 s Echtlauf
NDI_TESTS=1 swift test --filter NDISinkTests               # nur mit NDI SDK + Runtime
```

Die NDI-Tests sind im Paket nur enthalten, wenn das SDK vorhanden ist. Ohne `NDI_TESTS=1` werden sie übersprungen.
