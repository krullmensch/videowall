# Videowand – Roadmap der Teilpläne

**Spec:** `docs/superpowers/specs/2026-12-08-videowall-design.md`

Das Design umfasst vier unabhängig testbare Teilsysteme. Jedes bekommt einen eigenen Plan; jeder Plan liefert für sich lauffähige Software.

| # | Plan | Liefert | Hängt ab von |
|---|------|---------|--------------|
| 1 | `2026-12-08-player-und-messversuch.md` | Swift-Player auf dem Mac: spielt lokale Playlist in Schleife, schneidet 3240×1920 in drei gedrehte 1920×1080-Bilder, sendet 3× NDI; Messversuch „Wiedergabe + paralleles Rendern" auf dem Mac mini 2018 | – |
| 2 | Webapp + Server (`packages/shared`, `apps/server`, `apps/web`) | Upload-Seite mit Timeline-Editor, Admin-Seite, API, SQLite, Docker | – (Timeline-Typ wird hier definiert) |
| 3 | Render-Worker (`apps/worker`) + Anbindung Player ↔ Server | Nachtfenster-Rendering mit ffmpeg/VideoToolbox, Playlist-/Heartbeat-API im Player | 1, 2 |
| 4 | Archiv-Export, Aufräumregeln, Kalibrierseite, Installationsskripte | Export in den Archivordner, Löschregeln, Bezel-/Drehungs-Kalibrierung | 2, 3 |

Plan 1 zuerst, weil das Ergebnis des Messversuchs entscheidet, ob der Worker in Plan 3 neben der Wiedergabe rendern darf („Sofort rendern") oder gedrosselt werden muss. Pläne 2–4 werden geschrieben, wenn Plan 1 abgeschlossen ist.

## Repository-Layout (gilt für alle Pläne)

```
videowand/
  player/                 Swift Package (Plan 1)
  tools/messversuch/      Skripte für den Messversuch (Plan 1)
  packages/shared/        TypeScript: Timeline-Typen, Wand-Geometrie (Plan 2)
  apps/server/            Node/Fastify + SQLite (Plan 2)
  apps/web/               React (Upload, Editor, Admin) (Plan 2)
  apps/worker/            Node Render-Worker (Plan 3)
  deploy/                 docker-compose, launchd-Plists, Install-Skripte (Plan 2–4)
  docs/superpowers/       Spec und Pläne
```
