# Webapp + Server Implementation Plan (Plan 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Vollständiger Hochschul-Server (`wall-server`) und React-Webapp (`apps/web`) samt gemeinsamem Typ- und Geometrie-Paket (`packages/shared`) sowie Docker-Deployment für Upload, Timeline-Editor, privaten Status-Link, Admin-Steuerung (Eingang, Warteschlange, Render-Status, Einstellungen) und Mac-Geräte-API.

**Architecture:** pnpm-Monorepo mit drei Workspaces: `@videowand/shared` (reine TypeScript-Typen, Wand-Geometrie mit Bezel-Rechnung, Timeline-Konflikt- und Validierungslogik), `@videowand/server` (Fastify 5 + SQLite via `better-sqlite3` + `@tus/server` für fortsetzbare Uploads bis 4 GB + `ffprobe`-Analyse + Cookie-Admin-Auth + Bearer-Geräte-API + Auslieferung der gebauten React-App) und `@videowand/web` (React + Vite + Canvas-Wandvorschau + 4-Spur-Timeline-Editor + Admin-Dashboard). Kein Video-Rendering auf dem Server; der Mac-Worker und -Player (Plan 3) docken über `/api/device/*` an.

**Tech Stack:** Node.js 20 LTS, pnpm Workspaces, TypeScript 5 (ESM), Vitest, Fastify 5, `better-sqlite3`, `@tus/server` + `@tus/file-store`, `tus-js-client`, React 19, Vite 6, React Router 7, Testing Library, Docker + `docker compose`.

**Spec:** `docs/superpowers/specs/2026-12-08-videowall-design.md` (Abschnitte 2, 3, 5, 6, 7, 8.1–8.3, 9, 10)

## Global Constraints

- **Kein Video-Rendering auf dem Server** (nur `ffprobe` für Metadaten-Analyse beim Upload).
- **Wand-Geometrie:** 3 Monitore à `1080×1920` (Hochformat); Bezel-Standard `b = 99` px (im Admin konfigurierbar); virtuelle Leinwand `(3·1080 + 2·b) × 1920` (= `3438×1920` bei `b = 99`); Ausgabedatei `3240×1920`.
- **Upload-Limit:** max. `4 GB` (`4 * 1024 * 1024 * 1024` Bytes) pro Datei; fortsetzbarer Upload per **tus-Protokoll**.
- **Uploader-Pflichtfelder:** Titel und `einreicherName` sind Pflicht (freie Textfelder, keine Prüfung); `kontakt` ist optional. `einreicherName` wird überall im Admin angezeigt (Eingang, Warteschlange, Jetzt läuft).
- **Timeline-Regeln:** `Timeline { version: 1, clips: Clip[] }`; zu jedem Zeitpunkt max. 1 Clip pro Bereich (`"alle" | 1 | 2 | 3`); `"alle"` belegt alle drei Monitore gleichzeitig; Beitragsdauer = Ende des letzten Clips; Lücken = schwarz; Standbild-Standarddauer `30` s; Videos: Quelllänge (kürzbar via `dauer` + `inPunkt`).
- **Status-Übergänge:** `entwurf` → `eingereicht` → `freigegeben` | `abgelehnt` | `archiviert`. Uploader dürfen über den privaten, nicht ratbaren Status-Link nur bis zur Freigabe (`entwurf` oder `eingereicht`) bearbeiten oder zurückziehen. Admin ändert Beiträge **nicht** (kein Bearbeiten/Mischen).
- **Wiedergabe-Logik:** Erst fertig gerenderte, freigegebene Beiträge kommen in die Queue (neu fertig gerenderte automatisch hinten an). Queue läuft in Schleife; „Jetzt abspielen" springt zu einem Queue-Beitrag.
- **Zugang:** Upload-Seite ohne Login; einzelnes Admin-Login (Cookie-Session, initiales Passwort aus `ADMIN_PASSWORD`); Mac-Endpunkte per Geräte-Token (`DEVICE_TOKEN`).
- **Sprache:** UI, Fehlermeldungen und Nutzertexte auf Deutsch; Code, Bezeichner (ausgenommen die in der Spec festgelegten Domänenfelder) und Kommentare auf Englisch/einheitlich.
- **Docker:** Ein Container `wall-server` + zwei Volumes (DB, Medien) + optionaler Bind-Mount für Archivziel (Vorbereitung für Plan 4).

## Review Focus

1. **Überlappende Clips oder Bereichskonflikt („Ganze Wand" + Monitor 1–3 zur selben Zeit)** → muss sowohl im Editor visuell blockiert als auch serverseitig bei `PATCH` / `einreichen` mit HTTP 400 abgelehnt werden. Test in Task 1 und Task 4.
2. **Bearbeitung oder Upload nach Freigabe über den privaten Status-Link** → `PATCH`, `einreichen`, `zurueckziehen`, Asset-Upload und Asset-Löschen müssen HTTP 409 liefern, sobald der Beitrag `freigegeben`, `abgelehnt` oder `archiviert` ist. Test in Task 4 und Task 5.
3. **Unbekannte, kaputte oder nicht-mediale Datei im tus-Upload (z. B. PDF/Text oder abgeschnittene MP4)** → `ffprobe` schlägt fehl, die hochgeladene Datei wird sofort gelöscht, kein Asset-Datensatz angelegt und ein klarer Fehler gemeldet. Test in Task 5.
4. **Admin versucht ungerenderten oder nicht freigegebenen Beitrag in die Queue zu setzen / „Jetzt abspielen" für Beitrag außerhalb der Queue** → Server lehnt mit HTTP 400 ab und lässt Queue & `playlistRevision` unverändert. Test in Task 6.
5. **Unautorisierter Zugriff auf `/api/admin/*` (ohne/mit abgelaufenem Cookie) oder `/api/device/*` (fehlendes/falsches Bearer-Token)** → strikt HTTP 401; Cookies tragen `HttpOnly` und `SameSite=Lax`. Test in Task 3 und Task 7.

---

## Dateistruktur

```
package.json                                    Root-Scripts (build, test, typecheck)
pnpm-workspace.yaml                             Workspaces: packages/*, apps/*
tsconfig.base.json                              Gemeinsame TypeScript-Konfiguration

packages/shared/
  package.json
  tsconfig.json
  src/
    index.ts                                    Re-Exports
    wallGeometry.ts                             Wandmaße, Bezel, Monitor-Rechtecke, Einpassung (cover/contain)
    types.ts                                    Domänentypen (Asset, Beitrag, Timeline, Clip, Queue, Einstellungen, PlayerStatus)
    timeline.ts                                 Konfliktprüfung, Dauer, Validierung, Schnellaktions-Helfer
    api.ts                                      DTOs für Public-, Admin- und Device-API
  test/
    wallGeometry.test.ts
    timeline.test.ts

apps/server/
  package.json
  tsconfig.json
  src/
    index.ts                                    CLI-Start, ENV lesen, Signal-Handling
    config.ts                                   ServerConfig aus ENV + Defaults
    app.ts                                      Fastify-App-Factory (testbar ohne echten Listen-Port)
    db/
      schema.ts                                 SQLite-Migrationen + Initialisierung
      beitraegeRepo.ts                          CRUD Beiträge + Assets
      queueRepo.ts                              Warteschlange, playNow, playlistRevision
      einstellungenRepo.ts                      Singleton-Einstellungen + Admin-Passwort-Hash
      playerStatusRepo.ts                       Heartbeat + Live-Vorschau
      sessionRepo.ts                            Admin-Sessions
    auth/
      password.ts                               scrypt-Hash + Vergleich (node:crypto)
      guards.ts                                 requireAdmin, requireDevice Hooks
    media/
      probe.ts                                  MediaProber-Interface + ffprobe-Implementierung
      storage.ts                                Pfade, sichere Löschung, Speicherplatzmessung
      tusPlugin.ts                              @tus/server-Integration (max 4 GB, ffprobe nach Abschluss)
    routes/
      publicBeitraege.ts                        /api/beitraege, /api/assets, /api/einstellungen/public
      adminAuth.ts                              /api/admin/login, logout, me
      adminBeitraege.ts                         /api/admin/dashboard, freigeben, ablehnen, sofort-rendern, archivieren, löschen
      adminQueue.ts                             /api/admin/queue, play-now, remove
      adminEinstellungen.ts                     /api/admin/einstellungen
      device.ts                                 /api/device/playlist, heartbeat, render-jobs, assets
  test/
    helpers.ts                                  Temp-Dir + App-Builder mit FakeProber
    auth.test.ts
    publicBeitraege.test.ts
    uploads.test.ts
    admin.test.ts
    device.test.ts

apps/web/
  package.json
  tsconfig.json
  vite.config.ts
  index.html
  src/
    main.tsx
    App.tsx                                     Router: /, /beitrag/:id, /admin
    styles.css                                  Klares, kontrastreiches UI-Design ohne UI-Framework-Ballast
    api/
      client.ts                                 Typisierte Fetch-Helfer + tus-Upload-Wrapper
    components/
      WallPreviewCanvas.tsx                     Maßstabsgetreue 3-Monitor-Vorschau mit Stegen + Play/Scrub
      TimelineEditor.tsx                        4-Spur-Editor (Ganze Wand, Monitor 1–3), Drag & Drop, Trim, Inspektor, Schnellaktionen
      MediaLibrary.tsx                          Upload-Dropzone (tus + Fortschritt) + Asset-Liste
    pages/
      UploadPage.tsx                            Neuer Beitrag: Metadaten + Mediathek + Timeline + Einreichen
      StatusPage.tsx                            Privater Status-Link: Statusanzeige + Bearbeiten/Zurückziehen bis Freigabe
      AdminLoginPage.tsx                        Einzelnes Admin-Passwort-Login
      AdminDashboardPage.tsx                    Jetzt läuft, Eingang (mit Nur-Lese-Vorschau), Warteschlange (DnD), Render-Status, Einstellungen
  test/
    TimelineEditor.test.tsx
    UploadPage.test.tsx
    AdminDashboardPage.test.tsx

deploy/server/
  Dockerfile                                    Multi-Stage-Build (Node 20 + ffmpeg für ffprobe)
  docker-compose.yml                            wall-server + Volumes (db, media)
  .env.example
  README.md
```

---

### Task 1: Monorepo-Gerüst + `@videowand/shared` (Wand-Geometrie, Typen, Timeline-Validierung)

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`
- Modify: `.gitignore` (um `node_modules/`, `dist/`, `.vite/`, `*.sqlite*` ergänzen)
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/wallGeometry.ts`, `packages/shared/src/types.ts`, `packages/shared/src/timeline.ts`, `packages/shared/src/api.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/test/wallGeometry.test.ts`, `packages/shared/test/timeline.test.ts`

**Interfaces:**
- Produces in `@videowand/shared`:
  - Konstanten: `MONITOR_WIDTH = 1080`, `MONITOR_HEIGHT = 1920`, `MONITOR_COUNT = 3`, `DEFAULT_BEZEL_PX = 99`, `DEFAULT_FPS = 30`, `DEFAULT_IMAGE_DURATION_SECONDS = 30`, `MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024`
  - `canvasSize(bezelPx: number): { width: number; height: number }` (`3 * 1080 + 2 * bezelPx` × `1920`)
  - `outputSize(): { width: number; height: number }` (`3240 × 1920`)
  - `monitorRects(bezelPx: number): Array<{ monitor: 1 | 2 | 3; x: number; y: number; width: number; height: number }>` (x = `0`, `1080 + bezelPx`, `2 * (1080 + bezelPx)`)
  - `computeFitRect(source: { width: number; height: number }, target: { x: number; y: number; width: number; height: number }, einpassung: ClipEinpassung, versatz?: { x: number; y: number }): { x: number; y: number; width: number; height: number }`
    - `einpassung === 'einpassen'`: größtmögliches Rechteck mit Original-Seitenverhältnis zentriert in `target`.
    - `einpassung === 'füllen'`: kleinstmögliches Rechteck das `target` voll abdeckt, verschoben per `versatz` (`x, y` in `[-1, 1]`, Standard `{ x: 0, y: 0 }`, auf Überhang geklemmt).
  - Typen: `AssetTyp = 'video' | 'bild'`, `BeitragStatus = 'entwurf' | 'eingereicht' | 'freigegeben' | 'abgelehnt' | 'archiviert'`, `RenderStatus = 'ausstehend' | 'geplant' | 'laeuft' | 'fertig' | 'fehler'`, `ClipBereich = 'alle' | 1 | 2 | 3`, `ClipEinpassung = 'füllen' | 'einpassen'`, `MonitorRotation = 'cw' | 'ccw'`, `Asset`, `Clip`, `Timeline`, `Beitrag`, `QueueEintrag`, `Einstellungen`, `PlayerStatus`
  - `clipsOverlap(a: Pick<Clip, 'bereich' | 'start' | 'dauer'>, b: Pick<Clip, 'bereich' | 'start' | 'dauer'>): boolean` (strictly overlapping in time `a.start < b.start + b.dauer && b.start < a.start + a.dauer` AND domains collide: same `bereich` or either is `'alle'`)
  - `computeTimelineDuration(timeline: Timeline): number` (`0` bei leerer Liste, sonst `max(clip.start + clip.dauer)`)
  - `validateTimeline(timeline: Timeline, assets: ReadonlyArray<Pick<Asset, 'id' | 'typ' | 'dauer'>>): { valid: boolean; errors: TimelineValidationError[] }`
    - Prüft `version === 1`, eindeutige Clip-IDs, `start >= 0`, `dauer > 0`, gültiger `bereich`, Asset existiert, `inPunkt >= 0` und bei Videos `inPunkt + dauer <= asset.dauer + 0.05` (kleine Rundungstoleranz), `versatz` in `[-1, 1]`, und keine Konflikte via `clipsOverlap`.
  - Schnellaktions-Helfer:
    - `createFullWallClip(asset: Pick<Asset, 'id' | 'typ' | 'dauer'>, start?: number): Clip` (`bereich: 'alle'`, `einpassung: 'füllen'`, Dauer = Video-Dauer oder `30`)
    - `createThreeMonitorClips(assets: [Pick<Asset, 'id' | 'typ' | 'dauer'>, Pick<Asset, 'id' | 'typ' | 'dauer'>, Pick<Asset, 'id' | 'typ' | 'dauer'>], start?: number): Clip[]` (drei Clips gleicher Dauer = Minimum der Einzeldauern auf Monitor 1, 2, 3)

- [ ] **Step 1: Monorepo-Dateien und Tests für `wallGeometry` und `timeline` anlegen**

Testfälle in `packages/shared/test/wallGeometry.test.ts`:
- `canvasSize(99)` → `{ width: 3438, height: 1920 }`; `canvasSize(0)` → `{ width: 3240, height: 1920 }`
- `monitorRects(99)` → x-Werte `0`, `1179`, `2358`, je `1080×1920`
- `computeFitRect` für 16:9-Quelle (`3840×2160`) auf `3438×1920` mit `'füllen'` (überragt minimal in X, `versatz.x = -1` / `1` klemmt sauber an Kanten) und `'einpassen'` (zentriert innerhalb Target).

Testfälle in `packages/shared/test/timeline.test.ts`:
- `clipsOverlap`: gleiche Spur zeitlich überlappend → `true`; nahtlos aneinander (`0..10` und `10..20`) → `false`; `'alle'` und Monitor `2` überlappend → `true`; Monitor `1` und Monitor `3` gleichzeitig → `false`.
- `validateTimeline`: gültige Timeline → `valid: true`; Konflikt `'alle'` vs Monitor `1` → `valid: false` mit Fehlercode `'overlap'`; fehlendes Asset → `'unknown_asset'`; Video-`inPunkt + dauer > asset.dauer` → `'exceeds_source_duration'`; `dauer <= 0` → `'invalid_duration'`.
- `createFullWallClip` für Bild setzt `dauer = 30`, für Video dessen Dauer.
- `createThreeMonitorClips` erzeugt drei Clips auf Monitor `1, 2, 3` mit gemeinsamer Dauer `min(d1, d2, d3)`.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm install && pnpm --filter @videowand/shared test`
Expected: FAIL (Module fehlen noch)

- [ ] **Step 3: Implementierung in `packages/shared/src/`**

Implementiere `wallGeometry.ts`, `types.ts`, `timeline.ts`, `api.ts`, `index.ts`.

- [ ] **Step 4: Tests & Typecheck ausführen (GREEN)**

Run: `pnpm --filter @videowand/shared test && pnpm --filter @videowand/shared typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add .gitignore package.json pnpm-workspace.yaml tsconfig.base.json packages/shared pnpm-lock.yaml
git commit -m "feat(shared): workspace setup, wall geometry and timeline validation"
```

---

### Task 2: SQLite-Datenbank, Repositories & Passwort-Hashing (`apps/server`)

**Files:**
- Create: `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/server/src/config.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/db/beitraegeRepo.ts`, `apps/server/src/db/queueRepo.ts`, `apps/server/src/db/einstellungenRepo.ts`, `apps/server/src/db/playerStatusRepo.ts`, `apps/server/src/db/sessionRepo.ts`, `apps/server/src/auth/password.ts`
- Test: `apps/server/test/db.test.ts`

**Interfaces:**
- Consumes: `@videowand/shared` Typen und Konstanten (`DEFAULT_BEZEL_PX`, `DEFAULT_FPS`)
- Produces:
  - `openDatabase(dbPath: string, initialAdminPassword: string): Database.Database` (aktiviert `WAL`, `foreign_keys = ON`, legt alle Tabellen idempotent an, initialisiert Singleton-`einstellungen` mit `bezelPx = 99`, `fps = 30`, `renderFensterStart = '01:00'`, `renderFensterEnde = '06:00'`, `drehungProMonitor = ['cw','cw','cw']` und `adminPasswortHash` aus `initialAdminPassword` nur falls noch nicht gesetzt)
  - `hashPassword(password: string): string` / `verifyPassword(password: string, stored: string): boolean` (`scryptSync` + 16-Byte-Salt + `timingSafeEqual`)
  - `BeitraegeRepo`: `createDraft`, `findById`, `listAll`, `listByStatus`, `updateDraft`, `setStatus`, `setRenderState`, `markSofortRendern`, `deleteById`, `addAsset`, `listAssets`, `findAssetById`, `deleteAsset`
  - `QueueRepo`: `list()`, `replaceOrder(beitragIds: string[])`, `appendIfAbsent(beitragId: string)`, `remove(beitragId: string)`, `setPlayNow(beitragId: string | null)`, `getPlaylistState(): { items: string[]; playNow: string | null; revision: number }`
  - `EinstellungenRepo`: `get()`, `update(patch)`, `getPasswordHash()`, `setPasswordHash(hash)`
  - `PlayerStatusRepo`: `saveHeartbeat(input)`, `get(): PlayerStatus | null`
  - `SessionRepo`: `create(ttlMs): string`, `isValid(token): boolean`, `delete(token): void`

- [ ] **Step 1: Failing tests in `apps/server/test/db.test.ts`**

Prüft:
- `hashPassword` / `verifyPassword` (richtig → `true`, falsch → `false`, gleicher Input ergibt unterschiedliche Salts).
- `openDatabase(':memory:', 'secret')` legt Defaults an (`bezelPx: 99`, `fps: 30`, `drehungProMonitor: ['cw','cw','cw']`).
- `BeitraegeRepo`: Entwurf erzeugen → ID hat mind. 20 Zeichen (unratbar), Asset hinzufügen, `findById` liefert Beitrag inkl. Assets, `deleteById` löscht Assets per Cascade.
- `QueueRepo`: `appendIfAbsent` fügt nur einmal hinzu und erhöht `revision`, `replaceOrder` sortiert neu und erhöht `revision`, `setPlayNow` erhöht `revision`, `remove` löscht auch `playNow` falls es derselbe Beitrag war.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm install && pnpm --filter @videowand/server test`
Expected: FAIL

- [ ] **Step 3: Implementierung in `apps/server/src/db/` und `auth/password.ts`**

Tabellen: `beitraege`, `assets`, `queue_eintraege`, `einstellungen`, `playlist_meta` (singleton mit `revision`, `play_now_beitrag_id`), `player_status` (singleton), `admin_sessions`.

- [ ] **Step 4: Tests ausführen (GREEN)**

Run: `pnpm --filter @videowand/server test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server pnpm-lock.yaml
git commit -m "feat(server): SQLite schema, repositories and scrypt password auth"
```

---

### Task 3: Fastify-App-Gerüst, Admin-Auth-Routen & Auth-Guards

**Files:**
- Create: `apps/server/src/app.ts`, `apps/server/src/auth/guards.ts`, `apps/server/src/routes/adminAuth.ts`, `apps/server/src/media/storage.ts`, `apps/server/src/index.ts`
- Test: `apps/server/test/helpers.ts`, `apps/server/test/auth.test.ts`

**Interfaces:**
- Consumes: Task 2 (`openDatabase`, Repos, `verifyPassword`)
- Produces:
  - `buildApp(options: BuildAppOptions): Promise<FastifyInstance>` (injizierbare `mediaProber`, `dataDir`, `dbPath`, `adminPassword`, `deviceToken`, `staticDir?`)
  - `requireAdmin(sessions: SessionRepo)` Fastify preHandler → prüft Cookie `wall_admin_session`, sonst `401`
  - `requireDevice(deviceToken: string)` Fastify preHandler → prüft `Authorization: Bearer <token>` mit `timingSafeEqual`, sonst `401`
  - Routen:
    - `POST /api/admin/login` (`{ password }`) → setzt Cookie `wall_admin_session` (`httpOnly: true`, `sameSite: 'lax'`, `path: '/'`), `200 { ok: true }` oder `401`
    - `POST /api/admin/logout` → löscht Session & Cookie
    - `GET /api/admin/me` → `{ authenticated: boolean }`
    - `GET /api/health` → `{ ok: true }`

- [ ] **Step 1: Failing tests in `apps/server/test/auth.test.ts`**

Prüft:
- `POST /api/admin/login` mit falschem Passwort → `401`.
- `POST /api/admin/login` mit richtigem Passwort → `200`, `Set-Cookie` enthält `wall_admin_session`, `HttpOnly`, `SameSite=Lax`.
- `GET /api/admin/me` ohne Cookie → `{ authenticated: false }`; mit Cookie → `{ authenticated: true }`.
- `POST /api/admin/logout` invalidiert Session → nächstes `GET /api/admin/me` liefert `{ authenticated: false }`.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm --filter @videowand/server test test/auth.test.ts`
Expected: FAIL

- [ ] **Step 3: Implementierung**

Schreibe `app.ts`, `guards.ts`, `adminAuth.ts`, `storage.ts`, `index.ts` und `test/helpers.ts`.

- [ ] **Step 4: Tests ausführen (GREEN)**

Run: `pnpm --filter @videowand/server test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): Fastify app factory, admin session auth and guards"
```

---

### Task 4: Öffentliche Beitrags-API (Entwurf, Bearbeiten, Einreichen, Zurückziehen, Public-Einstellungen)

**Files:**
- Create: `apps/server/src/routes/publicBeitraege.ts`
- Modify: `apps/server/src/app.ts` (Route registrieren)
- Test: `apps/server/test/publicBeitraege.test.ts`

**Interfaces:**
- Consumes: `@videowand/shared` (`validateTimeline`, `computeTimelineDuration`), `BeitraegeRepo`, `EinstellungenRepo`, `MediaStorage`
- Produces:
  - `GET /api/einstellungen/public` → `{ bezelPx, fps }`
  - `POST /api/beitraege` → legt leeren Entwurf an (optional `titel`, `einreicherName`, `kontakt`), `201 { beitrag }`
  - `GET /api/beitraege/:id` → `200 { beitrag, assets }` oder `404`
  - `PATCH /api/beitraege/:id` → ändert `titel`, `einreicherName`, `kontakt`, `timeline`; prüft Bearbeitbarkeit (`entwurf` | `eingereicht`, sonst `409`); validiert `timeline` gegen eigene Assets (`400` bei Konflikt/Fehler), aktualisiert `dauer` automatisch
  - `POST /api/beitraege/:id/einreichen` → nur bei `entwurf` | `eingereicht` (sonst `409`); prüft `titel.trim().length > 0`, `einreicherName.trim().length > 0`, `timeline.clips.length > 0` und `validateTimeline` (`400` bei Verletzung); setzt Status `eingereicht`
  - `POST /api/beitraege/:id/zurueckziehen` → nur bei `entwurf` | `eingereicht` (sonst `409`); löscht Beitrag + Dateien von Platte, `200 { ok: true }`
  - `DELETE /api/beitraege/:id/assets/:assetId` → nur bei `entwurf` | `eingereicht` (sonst `409`); lehnt ab (`409`) wenn Asset in der aktuellen Timeline referenziert wird; löscht sonst Datei + Datensatz
  - `GET /api/assets/:assetId/file` → liefert Datei mit `Content-Type` und HTTP `Range`-Unterstützung (`206 Partial Content`)

- [ ] **Step 1: Failing tests in `apps/server/test/publicBeitraege.test.ts`**

Prüft:
- Entwurf erstellen → abrufen → bearbeiten → Einreichen ohne Titel/Einreicher/Clips scheitert mit `400`.
- Überlappende Timeline (`alle` + Monitor `1` gleichzeitig) in `PATCH` liefert `400`.
- Gültige Timeline einreichen setzt `status = 'eingereicht'` und berechnet `dauer`.
- Bearbeiten oder Zurückziehen nach Status `freigegeben` liefert `409` (Review Focus #2).
- `zurueckziehen` im Status `eingereicht` entfernt Beitrag (`GET` danach `404`).

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm --filter @videowand/server test test/publicBeitraege.test.ts`
Expected: FAIL

- [ ] **Step 3: Implementierung in `apps/server/src/routes/publicBeitraege.ts`**

- [ ] **Step 4: Tests ausführen (GREEN)**

Run: `pnpm --filter @videowand/server test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): public contribution lifecycle and asset streaming routes"
```

---

### Task 5: Fortsetzbarer Upload (tus) + `ffprobe`-Analyse

**Files:**
- Create: `apps/server/src/media/probe.ts`, `apps/server/src/media/tusPlugin.ts`
- Modify: `apps/server/src/app.ts` (tus-Routen `/api/uploads` + `/api/uploads/*` einbinden)
- Test: `apps/server/test/uploads.test.ts`

**Interfaces:**
- Consumes: `BeitraegeRepo`, `MediaStorage`, `MAX_UPLOAD_BYTES`
- Produces:
  - `interface MediaProber { probe(filePath: string): Promise<ProbeResult> }`
    - `ProbeResult = { typ: 'video' | 'bild'; breite: number; hoehe: number; dauer?: number; mimeType: string }`
  - `createFfprobeProber(ffprobeBin?: string): MediaProber` — ruft `ffprobe -v error -print_format json -show_format -show_streams <path>` ohne Shell auf (`execFile`), unterscheidet Standbild (`image2`/`png_pipe`/`jpeg_pipe`/`webp_pipe`/Einzelframe ohne Dauer) von Video (Dauer > 0), wirft `UnsupportedMediaError` bei fehlendem Videostream oder ungültiger Datei.
  - tus-Endpunkt unter `/api/uploads`:
    - `maxSize: MAX_UPLOAD_BYTES` (4 GB)
    - `onUploadCreate`: liest `metadata.beitragId` und `metadata.filename`; prüft, ob Beitrag existiert und bearbeitbar (`entwurf` | `eingereicht`) ist — sonst `404` / `409`!
    - `onUploadFinish`: ruft `mediaProber.probe(...)` auf; bei Erfolg verschiebt Datei in den dauerhaften Medienordner und legt `Asset` an, setzt Antwort-Header `X-Asset-Id` (und der Client kann auch `GET /api/beitraege/:id` neu laden); bei Fehler löscht hochgeladene Datei + `.json`-Sidecar sofort und bricht mit `422` ab.

- [ ] **Step 1: Failing tests in `apps/server/test/uploads.test.ts`**

Prüft (über echte tus-HTTP-Sequenz `POST /api/uploads` + `PATCH /api/uploads/:id` in zwei Chunks — beweist Fortsetzbarkeit!):
- 2-Chunk-Upload einer echten per `ffmpeg` generierten Kurz-MP4 mit echtem `ffprobe` → Asset erscheint am Beitrag mit korrekter `breite`, `hoehe`, `dauer`, `typ: 'video'` und ist über `GET /api/assets/:assetId/file` (inkl. `Range: bytes=0-15` → `206`) abrufbar.
- Upload einer Textdatei („kein Video“) → `422`, Datei wird auf Platte entfernt, kein Asset angelegt (Review Focus #3).
- Upload für bereits freigegebenen Beitrag → `409` bereits bei `POST /api/uploads` (Review Focus #2).

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm --filter @videowand/server test test/uploads.test.ts`
Expected: FAIL

- [ ] **Step 3: Implementierung in `probe.ts` und `tusPlugin.ts`**

- [ ] **Step 4: Tests ausführen (GREEN)**

Run: `pnpm --filter @videowand/server test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): resumable tus uploads up to 4GB with ffprobe analysis"
```

---

### Task 6: Admin-API (Dashboard, Freigabe/Ablehnung, Queue, Render-Steuerung, Einstellungen)

**Files:**
- Create: `apps/server/src/routes/adminBeitraege.ts`, `apps/server/src/routes/adminQueue.ts`, `apps/server/src/routes/adminEinstellungen.ts`
- Modify: `apps/server/src/app.ts`
- Test: `apps/server/test/admin.test.ts`

**Interfaces:**
- Consumes: `requireAdmin`, `BeitraegeRepo`, `QueueRepo`, `EinstellungenRepo`, `PlayerStatusRepo`, `MediaStorage`
- Produces (alle hinter `requireAdmin`):
  - `GET /api/admin/dashboard` → `{ jetztLaeuft, eingang, queue, renderListe, archivierte, abgelehnte, einstellungen, speicher: { serverBytes, macUsedBytes, macFreeBytes } }`
  - `POST /api/admin/beitraege/:id/freigeben` → nur aus `eingereicht` (`409` sonst); setzt `status = 'freigegeben'`, `renderStatus = 'geplant'`
  - `POST /api/admin/beitraege/:id/ablehnen` → setzt `status = 'abgelehnt'`, entfernt aus Queue falls drin
  - `POST /api/admin/beitraege/:id/sofort-rendern` → nur für `freigegeben` (`409` sonst); setzt `sofortRendern = true`, `renderStatus = 'geplant'`, `renderFehler = null` (dient auch als „Erneut versuchen" nach Fehler)
  - `POST /api/admin/beitraege/:id/archivieren` → setzt `status = 'archiviert'`, entfernt aus Queue
  - `DELETE /api/admin/beitraege/:id` → löscht aus Queue, DB und Medienordner
  - `PUT /api/admin/queue` (`{ beitragIds: string[] }`) → prüft, dass jeder Eintrag existiert, `status === 'freigegeben'` und `renderStatus === 'fertig'` ist (sonst `400`, keine Änderung); ersetzt Reihenfolge, erhöht `playlistRevision`
  - `POST /api/admin/queue/play-now` (`{ beitragId: string }`) → prüft, dass `beitragId` in der Queue liegt (sonst `400`); setzt `playNow`, erhöht `playlistRevision`
  - `DELETE /api/admin/queue/:beitragId` → entfernt aus Queue, erhöht `playlistRevision`
  - `GET /api/admin/einstellungen`, `PATCH /api/admin/einstellungen` → validiert `bezelPx` (`0..500`), `fps` (`15..60`), `drehungProMonitor` (3 Einträge `'cw'|'ccw'`), `renderFensterStart`/`Ende` (`HH:MM`), `notfallBeitragId` (`null` oder existierender fertig gerenderter Beitrag), `archivZiel`

- [ ] **Step 1: Failing tests in `apps/server/test/admin.test.ts`**

Prüft:
- Alle Admin-Endpunkte ohne Cookie → `401` (Review Focus #5).
- Eingereichten Beitrag freigeben → landet in `renderListe` mit `renderStatus: 'geplant'`, noch NICHT in der Queue.
- Versuch, ungerenderten Beitrag per `PUT /api/admin/queue` einzureihen → `400`, `playlistRevision` unverändert (Review Focus #4).
- `POST /api/admin/queue/play-now` für Beitrag außerhalb der Queue → `400` (Review Focus #4).
- Nach fertigem Render: `PUT /api/admin/queue` sortiert, `play-now` setzt `playNow` und erhöht Revision, `DELETE /api/admin/queue/:id` entfernt.
- `PATCH /api/admin/einstellungen` ändert `bezelPx` und `drehungProMonitor` und schlägt bei ungültigen Werten (`bezelPx: -5`) mit `400` fehl.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm --filter @videowand/server test test/admin.test.ts`
Expected: FAIL

- [ ] **Step 3: Implementierung in `adminBeitraege.ts`, `adminQueue.ts`, `adminEinstellungen.ts`**

- [ ] **Step 4: Tests ausführen (GREEN)**

Run: `pnpm --filter @videowand/server test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): admin dashboard, approval, queue and settings routes"
```

---

### Task 7: Mac-Geräte-API (`/api/device/*`) für Worker und Player

**Files:**
- Create: `apps/server/src/routes/device.ts`
- Modify: `apps/server/src/app.ts`
- Test: `apps/server/test/device.test.ts`

**Interfaces:**
- Consumes: `requireDevice`, `BeitraegeRepo`, `QueueRepo`, `EinstellungenRepo`, `PlayerStatusRepo`, `MediaStorage`
- Produces (alle hinter `requireDevice` mit `Authorization: Bearer <DEVICE_TOKEN>`):
  - `GET /api/device/playlist` → `{ items: string[], fallbackId: string | null, playNow: string | null, revision: number, rotations: [MonitorRotation, MonitorRotation, MonitorRotation], fps: number }`
  - `POST /api/device/heartbeat` → speichert `currentBeitragId`, `positionSeconds`, `ndiActive`, `diskUsedBytes`, `diskFreeBytes`, optionales Vorschaubild (`previewImageBase64`, JPEG/PNG, max 2 MB, auf Platte gespeichert und unter `GET /api/admin/player/preview` für Admin abrufbar)
  - `GET /api/device/render-jobs/next` → wählt nächsten Auftrag mit `status = 'freigegeben' AND renderStatus = 'geplant'`:
    - Priorität 1: `sofortRendern = 1` (immer, unabhängig von Uhrzeit)
    - Priorität 2: innerhalb `[renderFensterStart, renderFensterEnde]` (lokale Serverzeit, unterstützt Über-Mitternacht-Fenster wie `23:00–05:00` ebenso wie `01:00–06:00`)
    - Liefert `204 No Content` wenn nichts fällig ist, sonst `200 { job: { beitragId, titel, einreicherName, timeline, assets, bezelPx, fps } }`
  - `POST /api/device/render-jobs/:beitragId/status` → `{ status: 'laeuft' | 'fertig' | 'fehler', fortschritt?: number, fehler?: string, dauer?: number, vorschauBildBase64?: string }`:
    - Bei `'fertig'`: setzt `renderStatus = 'fertig'`, `sofortRendern = false`, speichert optionales Vorschaubild (abrufbar unter `GET /api/beitraege/:id/preview`), hängt Beitrag automatisch hinten an die Queue an (`appendIfAbsent`) und erhöht `playlistRevision`.
  - `GET /api/device/assets/:assetId` → liefert Originaldatei (Range-fähig) für den Worker.

- [ ] **Step 1: Failing tests in `apps/server/test/device.test.ts`**

Prüft:
- Fehlendes / falsches Bearer-Token → `401` (Review Focus #5).
- `GET /api/device/render-jobs/next`: liefert `sofortRendern`-Auftrag auch außerhalb des Nachtfensters; normalen Auftrag nur innerhalb des Nachtfensters (über injizierbare `now: () => Date` getestet!).
- `POST /api/device/render-jobs/:id/status` mit `'fertig'` hängt den Beitrag automatisch an die Queue und erhöht `playlist.revision` → `GET /api/device/playlist` zeigt ihn.
- `POST /api/device/heartbeat` aktualisiert `jetztLaeuft` und Mac-Speicherwerte im Admin-Dashboard.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm --filter @videowand/server test test/device.test.ts`
Expected: FAIL

- [ ] **Step 3: Implementierung in `apps/server/src/routes/device.ts`**

- [ ] **Step 4: Tests ausführen (GREEN)**

Run: `pnpm --filter @videowand/server test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): Mac device API for playlist, heartbeat and render jobs"
```

---

### Task 8: React-Webapp-Gerüst, API-Client, Wand-Vorschau & Timeline-Editor (`apps/web`)

**Files:**
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `apps/web/src/api/client.ts`, `apps/web/src/components/WallPreviewCanvas.tsx`, `apps/web/src/components/MediaLibrary.tsx`, `apps/web/src/components/TimelineEditor.tsx`
- Test: `apps/web/test/TimelineEditor.test.tsx`

**Interfaces:**
- Consumes: `@videowand/shared` (`monitorRects`, `canvasSize`, `computeFitRect`, `clipsOverlap`, `validateTimeline`, `computeTimelineDuration`, `createFullWallClip`, `createThreeMonitorClips`, Typen)
- Produces:
  - `WallPreviewCanvas({ bezelPx, timeline, assets, currentTime, playing, onTimeChange, onTogglePlay })`: zeichnet die 3 Monitore maßstabsgetreu mit grauen Bezel-Stegen und spielt Bilder/Videos in Echtzeit auf `<canvas>` ab (inkl. Play/Pause und Zeitregler).
  - `MediaLibrary({ beitragId, assets, onUploaded, onDeleteAsset, readOnly })`: Drag & Drop + Dateiauswahl, fortsetzbarer Upload per `tus-js-client` gegen `/api/uploads` mit Fortschrittsanzeige, zeigt Vorschaudaten (Typ, Auflösung, Dauer).
  - `TimelineEditor({ timeline, assets, bezelPx, readOnly, onChange })`:
    - Oben `WallPreviewCanvas`.
    - Schnellaktionen (wenn nicht `readOnly`): „Querformat über alle drei verteilen“ (nutzt ausgewähltes Asset) und „Drei Hochformate nebeneinander“ (nutzt drei gewählte/erste Assets).
    - Vier Spuren: **Ganze Wand**, **Monitor 1**, **Monitor 2**, **Monitor 3**.
    - Drag & Drop von Assets aus Mediathek auf Spuren, Clips horizontal verschieben + zwischen Spuren wechseln, rechter Rand zum Kürzen/Verlängern ziehen, Klick wählt Clip aus → Inspektor (`einpassung: füllen | einpassen`, `versatz.x / y`, `inPunkt`, `dauer`, Löschen).
    - Überlappungen werden beim Ablegen/Verschieben verhindert und Konflikte visuell markiert.

- [ ] **Step 1: Paket-Gerüst + Failing Tests in `apps/web/test/TimelineEditor.test.tsx`**

Prüft mit Vitest + jsdom + Testing Library:
- Rendert die vier Spuren („Ganze Wand“, „Monitor 1“, „Monitor 2“, „Monitor 3“).
- Schnellaktion „Querformat über alle drei verteilen“ fügt Clip mit `bereich: 'alle'` und `einpassung: 'füllen'` hinzu (`dauer = 30` bei Bild).
- Schnellaktion „Drei Hochformate nebeneinander“ erzeugt drei Clips auf Monitor 1, 2, 3 gleicher Dauer.
- Konfliktprüfung verhindert kollidierende Ablage und zeigt Hinweis an.
- `readOnly={true}` blendet Bearbeitungs-Steuerelemente (Schnellaktionen, Löschen, Inspektor-Bearbeitung) aus.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm install && pnpm --filter @videowand/web test`
Expected: FAIL

- [ ] **Step 3: Implementierung**

Schreibe `client.ts`, `WallPreviewCanvas.tsx`, `MediaLibrary.tsx`, `TimelineEditor.tsx`, `styles.css`.

- [ ] **Step 4: Tests & Build ausführen (GREEN)**

Run: `pnpm --filter @videowand/web test && pnpm --filter @videowand/web typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web pnpm-lock.yaml
git commit -m "feat(web): React workspace, wall preview canvas and 4-track timeline editor"
```

---

### Task 9: Upload-Seite, Privater Status-Link & Admin-Dashboard (`apps/web`)

**Files:**
- Create: `apps/web/src/pages/UploadPage.tsx`, `apps/web/src/pages/StatusPage.tsx`, `apps/web/src/pages/AdminLoginPage.tsx`, `apps/web/src/pages/AdminDashboardPage.tsx`
- Modify: `apps/web/src/App.tsx` (vollständige Routen)
- Test: `apps/web/test/UploadPage.test.tsx`, `apps/web/test/AdminDashboardPage.test.tsx`

**Interfaces:**
- Consumes: `api/client.ts`, `MediaLibrary`, `TimelineEditor`
- Produces:
  - `/` (`UploadPage`): Pflichtfelder Titel + Name der einreichenden Person, optional Kontakt, legt bei erster Datei/Speicherung automatisch Entwurf an, zeigt Mediathek + `TimelineEditor`, Knopf „Beitrag einreichen“ → navigiert zum privaten Status-Link `/beitrag/:id` und zeigt den Link zum Kopieren.
  - `/beitrag/:id` (`StatusPage`): zeigt Status-Badge (`Entwurf`, `Eingereicht`, `Freigegeben`, `Abgelehnt`, `Archiviert`) + Render-Status + Link kopieren; solange `entwurf` oder `eingereicht`, darf der Uploader Titel/Einreicher/Timeline weiter bearbeiten, neu speichern oder „Zurückziehen“; ab `freigegeben` nur noch Nur-Lese-Vorschau.
  - `/admin` (`AdminLoginPage` / `AdminDashboardPage`):
    - Login-Formular wenn nicht authentifiziert.
    - Dashboard mit den 5 Bereichen aus der Spec:
      1. **Jetzt läuft:** laufender Beitrag (inkl. Einreichername), Fortschritt, Live-Vorschaubild, Player-Status (online/offline, letzte Meldung, NDI-Sender aktiv), Speicheranzeige (Server & Mac).
      2. **Eingang:** eingereichte Beiträge mit Einreichername, Nur-Lese-Vorschau im `TimelineEditor`, Knöpfe „Freigeben“ / „Ablehnen“.
      3. **Warteschlange:** fertig gerenderte Beiträge, Drag & Drop-Reihenfolge (plus Hoch/Runter-Knöpfe für Tastatur/Barrierefreiheit), „Jetzt abspielen“, „Aus Queue nehmen“, „Archivieren“, „Löschen“.
      4. **Render-Status:** alle freigegebenen Beiträge mit Status (`geplant` / `läuft` + Fortschrittsbalken / `fertig` / `Fehler` + Fehlermeldung), Knopf „Sofort rendern“ bzw. „Erneut versuchen“.
      5. **Einstellungen:** Bezel-Breite (`bezelPx`), fps, Notfall-Beitrag, Render-Nachtfenster (`renderFensterStart`–`Ende`), Drehrichtung pro Monitor (`cw`/`ccw`), Archiv-Zielordner.

- [ ] **Step 1: Failing tests in `apps/web/test/UploadPage.test.tsx` und `AdminDashboardPage.test.tsx`**

Prüft:
- `UploadPage`: Einreichen ohne Titel oder Einreicher zeigt deutsche Validierungsmeldung; nach erfolgreichem Einreichen wird der private Status-Link angezeigt.
- `AdminDashboardPage`: zeigt Einreichername im Eingang, in der Warteschlange und bei „Jetzt läuft“; Klick auf „Freigeben“ ruft `/api/admin/beitraege/:id/freigeben` auf; Klick auf „Jetzt abspielen“ ruft `/api/admin/queue/play-now` auf; Einstellungen speichern ruft `PATCH /api/admin/einstellungen` auf.

- [ ] **Step 2: Tests ausführen (RED)**

Run: `pnpm --filter @videowand/web test`
Expected: FAIL

- [ ] **Step 3: Implementierung der vier Seiten und Routen in `App.tsx`**

- [ ] **Step 4: Tests, Typecheck & Production-Build (GREEN)**

Run: `pnpm --filter @videowand/web test && pnpm --filter @videowand/web build`
Expected: PASS, `apps/web/dist/index.html` erzeugt

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): upload page, private status link and admin dashboard"
```

---

### Task 10: Static-Auslieferung, End-to-End-Integrationstest & Docker-Deployment

**Files:**
- Modify: `apps/server/src/app.ts` (`@fastify/static` für `apps/web/dist` + SPA-Fallback auf `index.html` für nicht-`/api/*`-Routen)
- Create: `apps/server/test/e2e.test.ts`
- Create: `deploy/server/Dockerfile`, `deploy/server/docker-compose.yml`, `deploy/server/.env.example`, `deploy/server/README.md`

**Interfaces:**
- Consumes: Gebautes `apps/web/dist`, vollständiger `apps/server`
- Produces:
  - Ein-Container-Deployment (`docker compose up`) mit `wall-server`, zwei Volumes (`wall-db`, `wall-media`), dokumentierter ENV-Konfiguration (`ADMIN_PASSWORD`, `DEVICE_TOKEN`, `PORT`, `DATA_DIR`) und `ffprobe` im Image.

- [ ] **Step 1: E2E-Integrationstest schreiben (`apps/server/test/e2e.test.ts`)**

Durchläuft den gesamten Ablauf gegen den echten Fastify-Server + echtes `ffprobe` + gebaute `apps/web/dist`:
1. `GET /` und `GET /admin` liefern `index.html` (`200`).
2. Uploader legt Entwurf an, lädt kurzes MP4 per tus hoch, legt Clip auf „Ganze Wand“, reicht ein.
3. Admin loggt sich ein, sieht Beitrag im Eingang, gibt frei.
4. Uploader versucht nachträglich zu ändern → `409`.
5. Admin klickt „Sofort rendern“ → Worker-API liefert den Render-Auftrag, lädt Original-Asset, meldet `'fertig'`.
6. Beitrag erscheint automatisch in der Queue und in `GET /api/device/playlist`.
7. Admin klickt „Jetzt abspielen“ → `playlist.playNow` und `revision` aktualisieren sich.
8. Player sendet Heartbeat → Admin-Dashboard zeigt „Jetzt läuft“.

- [ ] **Step 2: Static-Auslieferung & Docker-Dateien erstellen**

Implementiere `@fastify/static` + SPA-Fallback in `app.ts` sowie `deploy/server/{Dockerfile,docker-compose.yml,.env.example,README.md}`.

- [ ] **Step 3: Vollständige Verifikation (Workspace-Tests, Build, Docker-Build)**

Run:
```bash
pnpm build
pnpm test
docker build -f deploy/server/Dockerfile -t wall-server:test .
```
Expected: Alle Tests grün, Typecheck sauber, Docker-Image baut ohne Fehler und `docker run --rm wall-server:test ffprobe -version` zeigt ffprobe.

- [ ] **Step 4: Commit**

```bash
git add apps/server deploy/server
git commit -m "feat(deploy): serve SPA from wall-server, E2E test and Docker setup"
```
