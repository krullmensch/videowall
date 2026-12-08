# Messversuch Mac mini 2018

Hier wird gemessen, ob der Mac mini die Wand ruckelfrei bespielt und ob er dabei gleichzeitig rendern kann. Das Ergebnis entscheidet, ob es „Sofort rendern“ neben der Wiedergabe gibt oder ob nur im Nachtfenster gerendert wird.

## Voraussetzungen

- `wall-player` ist installiert (`deploy/mac/install-player.sh`), mit NDI SDK. Die drei BirdDogs zeigen `WALL-1..3`.
- `brew install ffmpeg` und `python3` (kommt mit den Xcode Command Line Tools).
- Den LaunchAgent stoppen, sonst laufen zwei Player mit denselben NDI-Namen:
  `launchctl bootout gui/$(id -u)/de.hochschule.wall-player`

## Ablauf

```bash
cd tools/messversuch
./make-testvideo.sh          # ca. 3 x 10 min Material nach media/ (git-ignoriert), prüft per ffprobe
./run.sh sync                # Sync-Video; alle drei Monitore gemeinsam fotografieren, Ctrl-C beendet
./run.sh                     # 3 Phasen à 5 min (~16 min), danach Bericht ergebnis-<datum>.md
```

Phasen von `run.sh`, mit einer Statistikzeile alle 5 s und `top` alle 5 s:

1. nur Wiedergabe von `last_3240x1920.mp4`
2. Wiedergabe und gleichzeitig Rendern von `quelle_4k.mp4` → 3240×1920 (`h264_videotoolbox`) unter `taskpolicy -b`
3. dasselbe ohne `taskpolicy` (Worst Case)

Variablen für einen kurzen Trockenlauf:

```bash
DURATION_SECONDS=20 MEDIA_DIR=/tmp/mv ./make-testvideo.sh
PHASE_SECONDS=30 WARMUP_SECONDS=10 MEDIA_DIR=/tmp/mv REPORT=/tmp/trocken.md ./run.sh
```

Weitere Variablen: `WALL_PLAYER` (Pfad zum Binary), `KEEP_RENDERS=1`, `FFMPEG`, `ENCODER`, `FORCE=1`.

## Sync-Video

Jedes Drittel zeigt seinen Monitor farbig: rot = WALL-1, grün = WALL-2, blau = WALL-3. Darin stehen jeweils die Frame-Nummer als 7-Segment-Anzeige und ein gelber Balken, der pro Sekunde 30 Positionen durchläuft. Auf einem Foto aller drei Monitore sollten alle Nummern und Balkenpositionen gleich sein. Die Differenz in Frames kommt in den Bericht.

## Bericht

`auswerten.sh <run-dir> [bericht.md]` erzeugt den Bericht. `run.sh` ruft das Skript am Ende selbst auf. Die Rohdaten liegen unter `runs/<zeitstempel>-messung/`.

Der Bericht enthält pro Phase:

- `sent`, `repeated` und den Anteil von `repeated` in %
- Schwarzbilder und übersprungene Dateien
- `maxSliceMs`
- CPU (Ø und Maximum) sowie RAM von wall-player
- CPU von ffmpeg
- die Render-Geschwindigkeit (`speed` aus `-progress`)

Akzeptanz:

- **Phase 1:** `repeated` < 0,1 % und keine sichtbaren Ruckler.
- **Phase 2:**
  - `repeated` < 0,5 % und keine sichtbaren Ruckler → „Sofort rendern“ darf neben der Wiedergabe laufen.
  - Sonst rendert der Worker nur im Nachtfenster. „Sofort rendern“ pausiert die Wiedergabe dann nicht, sondern rendert gedrosselt (Plan 3).

Die Sichtprüfung und die Sync-Abweichung trägt man von Hand in die Checkboxen ein. Danach den Bericht committen:
`chore(messversuch): scripts and results for Mac mini 2018`.

Hinweis zur Messung: `repeated` zählt jeden Tick, an dem kein neues Quellframe vorlag. Bei 30-fps-Material und Ticks mit 30 Hz sind das echte Aussetzer. Einzelne Treffer am Schleifenpunkt des Videos sind normal.
