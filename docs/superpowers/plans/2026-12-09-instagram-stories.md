# Instagram Stories Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatischer Abruf, konservativ gedrosseltes Sofort-Vorab-Rendering (mit erweiterbaren Kanal-Presets inkl. QR-Code), Playlist-Interleaving, Admin-Verwaltung und automatischer Ablauf (online + offline) aktiver Instagram-Stories der vier HSBI-Kanäle (`digital_hsbi`, `design_hsbi`, `fashion_hsbi`, `photography_hsbi`).

**Architecture:** Erweiterung des bestehenden pnpm-Monorepos und Swift-Players in fünf Bausteinen: `@videowand/shared` (Story-Typen, Preset-Registry, Loop-/Interleaving-Logik, DTOs), `WallPlayerCore/Playlist.swift` (positionsstabile Playlist-Updates bei ablaufenden/getauschten Story-IDs), `@videowand/server` (SQLite-Tabellen + Seed, AES-256-GCM Token-Crypto, `InstagramStoryProvider` / `MetaInstagramProvider` für `graph.instagram.com`, Sync- & Token-Refresh-Services, Interleaving in `/api/device/playlist`, prioritäre Device-Jobs, Admin-API & OAuth-Callback), `@videowand/worker` (gemeinsames Plan-3-Fundament auf dem Mac Mini: Device-Client, `playlist.json`-Sync, lokaler Offline-Ablauf via `.story-expiry.json`, QR-Karten-Generator mit `qrcode` + `sharp`, modulare `ffmpeg`/VideoToolbox-Preset-Renderer, nicht-unterbrechende gedrosselte Job-Schleife) und `@videowand/web` (Admin-Tab „Instagram Stories“ mit 3-Monitor-Mini-Vorschau sowie Story-Anzeige in „Jetzt läuft“). Vor dem Produktivbetrieb wird Endpunkt `GET /{ig-user-id}/stories` über Meilenstein 0 als hartes Go/No-Go-Gate verifiziert.

**Tech Stack:** Node.js 20 LTS (`PATH="/usr/local/bin:$PATH"` lokal wegen `better-sqlite3` ABI 115), pnpm Workspaces (`packages/*`, `apps/*`), TypeScript 5 (ESM), Vitest, Fastify 5, `better-sqlite3`, `qrcode`, `sharp`, `ffmpeg`/`ffprobe` (`h264_videotoolbox` / `libx264`), React 19, Testing Library, Swift (`swift test --package-path player --scratch-path /tmp/wall-player-build --filter WallPlayerCoreTests`).

**Spec:** `docs/superpowers/specs/2026-12-09-instagram-stories-design.md` (Erweiterung zu `docs/superpowers/specs/2026-12-08-videowall-design.md`)

## Global Constraints

- **Kein Video-Rendering auf `wall-server`:** Der Hochschulserver übernimmt nur API-Polling, Original-Download, `ffprobe`-Analyse, Token-Verwaltung und Playlist-Steuerung.
- **Ausschließlich Instagram API with Instagram Login (`graph.instagram.com`):** Keine Facebook-Seiten, kein zweiter Facebook-Login-OAuth-Flow. **Meilenstein 0 ist ein hartes Stop-Gate:** Lehnt Meta `GET /{ig-user-id}/stories` über reines Instagram Login ab, stoppt die Umsetzung zur gemeinsamen Neuentscheidung.
- **OAuth & Token-Sicherheit:** `PUBLIC_BASE_URL` mit gültigem HTTPS ist vorhanden → regulärer Callback `GET /api/admin/instagram/oauth/callback`; CSRF-`state` (einmalig, 10 Min TTL) wird an den SHA-256-Hash des Admin-Session-Cookies gebunden; Tokens werden per AES-256-GCM (`IG_TOKEN_ENCRYPTION_KEY`) verschlüsselt in SQLite gespeichert und erscheinen niemals im Klartext in Logs oder JSON-Responses.
- **Optionale Server-ENVs:** `IG_APP_ID`, `IG_APP_SECRET`, `IG_TOKEN_ENCRYPTION_KEY`, `PUBLIC_BASE_URL` sind beim Server-Start optional; fehlen sie, startet `wall-server` normal und meldet `configured: false` an das Admin-Panel.
- **4 vorkonfigurierte HSBI-Kanäle:** `digital_hsbi`, `design_hsbi`, `fashion_hsbi`, `photography_hsbi` werden idempotent mit `enabled = 0`, `preset_id = 'center_blur_qr'` (`showQr: true`, `qrPlacement: 'both'`, `showHandleLabel: true`, `blurStrength: 'strong'`, `zoomFactor: 2.2`, zulässig `1.5`–`3.5`) geseedet.
- **Rendering nur auf dem Mac mini (`wall-worker`):** Ausgabe `3240×1920` MP4 ohne Ton (`-an`), konstante `fps`, Keyframe-Intervall `1 s` (`-g <fps>`). Da der Messversuch noch aussteht, rendert der Worker konservativ gedrosselt (`taskpolicy -b`, `nice -n 15`, `-threads 2`, `h264_videotoolbox`, Blur auf 1/4-Auflösung, strikt 1 Job gleichzeitig, nicht-unterbrechend / non-preemptive); `storyRenderMode` (`'immediate_throttled'` Standard vs. `'window_only'`) ist konfigurierbar. Kein `ffmpeg`-`drawtext` voraussetzen (QR-Karten als PNG via `qrcode` + `sharp`).
- **Einheitlicher Mac-Mini-Dateivertrag (Plan 3 + Stories):** `wall-worker` ist einziger Server-Client auf dem Mac Mini, schreibt fertige MP4s atomar nach `<mediaDir>/<id>.mp4` und `<mediaDir>/playlist.json` atomar (`.tmp` → `rename`), wobei jede Server-ID `id` (Beiträge und `story_<storyId>_<hash8>`) zu `"<id>.mp4"` abgebildet wird.
- **Lokaler Offline-Ablauf auf dem Mac:** `wall-worker` persistiert `expiresAt` (`posted_at + 24h`) pro Story in `<mediaDir>/.story-expiry.json` und entfernt abgelaufene Stories im Minutentakt auch bei Server-Ausfall aus `playlist.json` (unter Beibehaltung der letzten Server-`revision` und mit `playNow: null`).
- **Defaults & Grenzen:** `poll_interval_minutes = 3` (`1`–`60`), `min_video_duration_sec = 20` (`5`–`120`, max. `10` Loops), `image_duration_sec = 12` (`5`–`60`), `insert_every_n_beitraege = 1` (`1`–`20`), `stories_per_slot = 1` (`0`–`10`, `0` = alle aktiven als Block), `music_fallback_as_image = 1`; Token-Refresh ab Alter `> 24 h` bei Restlaufzeit `< 20 Tage`, Warnung (`expiring`) bei `< 7 Tage`.
- **Sprache & Browser-Kompatibilität:** UI-Texte und Fehlermeldungen auf Deutsch; `packages/shared` bleibt frei von Node-only-APIs (`node:crypto` etc.); `PlaybackEngine`, `FrameSlicer` und `NDISink` im Swift-Player bleiben unverändert.

## Review Focus

1. **Fehlgeschlagener oder rate-limitierter Instagram-API-Poll (HTTP 429 / 5xx / Netzwerkfehler)** → darf aktive Stories niemals vorzeitig auf `expired` setzen (Ablauf greift nur bei erfolgreichem Poll ohne die ID oder bei `now > expires_at`); der Kanal protokolliert `last_sync_error` plus Backoff und die reguläre Playlist bleibt unberührt. *Test in Task 4.*
2. **Verspätete oder veraltete Render-Fertigmeldung nach Layout-Wechsel, Ausblenden oder Ablauf** → meldet der Worker `fertig` für einen veralteten `configHash` oder eine bereits `blocked`/`expired` Story, darf der Server weder einen neueren Zustand überschreiben noch die Story in die Playlist aufnehmen und lässt das Neu-Rendern für `target_config_hash` offen. *Test in Task 5.*
3. **OAuth-CSRF-Manipulation (`state` fehlt, abgelaufen, wiederverwendet oder aus anderer Admin-Session) und Token-Leakage** → `GET /api/admin/instagram/oauth/callback` weist ungültige Anfragen ab, ohne ein Token zu speichern; weder `/api/admin/instagram` noch Fehlerantworten oder Logs geben Klartext- oder verschlüsselte Tokens preis. *Test in Task 6.*
4. **Doppelte Einträge und verschwundene/getauschte Story-IDs bei `playlist.json`-Reload in `Playlist.swift`** → bei zyklisch verschränkter Playlist (`[B1, S1, B2, S2, B1, S3, B2, S1]`) setzt `Playlist.apply()` nach Ablauf/Tausch von `S3` beim nächsten verbleibenden Nachfolger (`B2`) fort statt auf Index `0` zurückzuspringen, und behält bei mehrfach vorkommendem `B1` die nächstgelegene Position bei. *Test in Task 2.*
5. **Server-Ausfall auf dem Mac Mini während Story-24h-Ablauf** → `wall-worker` entfernt abgelaufene `story_*.mp4` auch offline atomar aus `<mediaDir>/playlist.json` (letzte `revision` bleibt erhalten, `playNow: null`), übersteht fehlende oder korrupte `.story-expiry.json`/`playlist.json` ohne Absturz und löscht verwaiste Story-Dateien sicher. *Test in Task 7.*

---

## Dateistruktur

```
tools/instagram/
  verify-stories-endpoint.mjs               Meilenstein-0-Prüfskript gegen graph.instagram.com
  README.md                                 Checkliste: Meta App, Creator-Umstellung, Stop-Gate

packages/shared/
  src/instagram.ts                          Story-/Kanal-/Preset-Typen, Registry, Loop- & Interleaving-Logik
  src/api.ts                                DTOs für Admin-Instagram, Device-Story-Jobs, Dashboard-Story
  src/index.ts                              Re-Export von instagram.ts
  test/instagram.test.ts                    Unit-Tests für Presets, Loop-Rechnung, Interleaving

player/
  Sources/WallPlayerCore/Playlist.swift     Positionsstabiles apply() mit lastSelectedIndex + Nachfolger-Suche
  Tests/WallPlayerCoreTests/PlaylistTests.swift  Zusatztests für Story-Ablauf, Hash-Tausch, Duplikate

apps/server/
  src/config.ts                             Optionale InstagramServerConfig aus IG_*-ENVs
  src/db/schema.ts                          Tabellen instagram_channels, instagram_stories, instagram_settings + Seed
  src/media/storage.ts                      instagramDir + sichere Pfadauflösung/Größenmessung
  src/instagram/tokenCrypto.ts              AES-256-GCM Verschlüsselung/Entschlüsselung + Config-Hash (SHA-256)
  src/db/instagramRepo.ts                   Channels, Stories, Settings, Render-Zustand, Playlist-Revisions-Bump
  src/instagram/provider.ts                 InstagramStoryProvider-Interface + MetaInstagramProvider (graph.instagram.com)
  src/instagram/tokenRefreshService.ts      Automatische Long-Lived-Token-Erneuerung
  src/instagram/syncService.ts              Kanal-Polling, Download, ffprobe, Musik-Fallback, Backoff, Ablauf
  src/app.ts                                AppContext-Erweiterung + Scheduler-Lifecycle
  src/index.ts                              Aktivierung der Sync-/Refresh-Timer im Produktivbetrieb
  src/routes/device.ts                      Interleaving in /playlist, priorisierte Story-Jobs, Story-Media & Status
  src/routes/adminBeitraege.ts              Dashboard „Jetzt läuft“ inkl. aktueller Story
  src/routes/adminEinstellungen.ts          Re-Render aktiver Stories bei Änderung von bezelPx / fps
  src/routes/adminInstagram.ts              Admin-API für Kanäle, OAuth-Start/Callback, Sync, Block/Unblock, Settings
  test/verifyStoriesScript.test.ts          CLI-Tests für Meilenstein-0-Skript
  test/tokenCrypto.test.ts                  Tests für AES-256-GCM + Fehlerfälle
  test/instagramRepo.test.ts                Repo-Tests (Seed, Hash-Invalidierung, Reihenfolge, Block/Expire)
  test/instagramSync.test.ts                Sync-Tests inkl. 429/5xx-Schutz (Review Focus 1) & Musik-Fallback
  test/instagramDevice.test.ts              Device-API-Tests inkl. Stale-Render-Schutz (Review Focus 2)
  test/adminInstagram.test.ts               Admin-API-, OAuth-CSRF- & Token-Leak-Tests (Review Focus 3)
  test/instagramE2E.test.ts                 Gesamtintegration Server ↔ Worker ↔ ffmpeg ↔ Playlist

apps/worker/
  package.json                              Workspace @videowand/worker (@videowand/shared, qrcode, sharp)
  tsconfig.json
  src/config.ts                             WorkerConfig (SERVER_URL, DEVICE_TOKEN, MEDIA_DIR, storyRenderMode, Drosselung)
  src/deviceClient.ts                       HTTP-Client für /api/device/* inkl. Story-Media-Download
  src/storyExpiryStore.ts                   Persistentes <mediaDir>/.story-expiry.json
  src/playlistSync.ts                       playlist.json-Sync (<id>.mp4), Offline-Ablauf (Review Focus 5), Aufräumen
  src/qrCard.ts                             QR-Karten-PNG via qrcode + sharp (ohne drawtext)
  src/presets/types.ts                      Preset-Renderer-Interface
  src/presets/sync3x.ts                     ffmpeg-Filtergraph für 3× Synchron
  src/presets/centerBlurQr.ts               ffmpeg-Filtergraph für Mitte + 1/4-Res-Blur + Abdunklung + QR-Overlay
  src/presets/index.ts                      Preset-Registry für Worker
  src/ffmpegRunner.ts                       Gedrosselter ffmpeg-Aufruf (taskpolicy/nice/-threads) + Vorschaubild
  src/storyRenderer.ts                      Download, Preset-Auswahl, Loop-Länge, Render & Status-Meldung
  src/workerLoop.ts                         Non-preemptive Job-Loop + Playlist-/Expiry-Timer
  src/index.ts                              CLI-Entrypoint + Signal-Handling
  test/playlistSync.test.ts                 Sync-, Offline-Expiry- & Aufräumtests
  test/presets.test.ts                      Echte ffmpeg/ffprobe-Tests für sync_3x und center_blur_qr
  test/workerLoop.test.ts                   Nicht-unterbrechende Job-Schleife & Fehlertoleranz

apps/web/
  src/api/client.ts                         Typisierte API-Aufrufe für /api/admin/instagram/*
  src/components/InstagramStoriesTab.tsx    Einrichtungs-Checkliste, Kanal-Karten, Mini-Vorschau, Stories, Settings
  src/pages/AdminDashboardPage.tsx          Tab „Instagram Stories“, ?tab=instagram&oauth=...-Banner, Jetzt läuft Story
  src/styles.css                            Styles für Kanal-Karten, 3-Monitor-Vorschau, Story-Liste
  test/InstagramStoriesTab.test.tsx         Komponententests für Kanal-Konfiguration, Presets, Block/Unblock, Sync
  test/AdminDashboardPage.test.tsx          Tests für neuen Tab, Jetzt läuft Story & OAuth-Query-Banner

deploy/server/
  .env.example                              Dokumentierte optionale IG_*- und PUBLIC_BASE_URL-Variablen
  Dockerfile                                COPY apps/worker/package.json für pnpm --frozen-lockfile im Monorepo
```

---

### Task 0: Meilenstein-0-Gate – Live-Prüfskript für `graph.instagram.com` `/stories`

**Files:**
- Create: `tools/instagram/verify-stories-endpoint.mjs`
- Create: `tools/instagram/README.md`
- Test: `apps/server/test/verifyStoriesScript.test.ts`

**Interfaces:**
- Consumes: Node 20 `fetch`, Umgebungsvariablen `IG_ACCESS_TOKEN`, optional `IG_API_BASE` (Standard `https://graph.instagram.com`), optional `IG_API_VERSION` (Standard `v22.0`).
- Produces: Eigenständiges CLI-Skript `tools/instagram/verify-stories-endpoint.mjs` mit Exit-Codes `0` (`GO`), `2` (`NO-GO` bei Ablehnung durch `/stories`), `1` (Fehlkonfiguration/Netzwerkfehler); gibt das Access-Token niemals aus.

- [ ] **Step 1: Write the failing test**

In `apps/server/test/verifyStoriesScript.test.ts` mit lokalem Node-`http`-Mockserver prüfen:
1. `exits 0 (GO) when /me returns CREATOR and /stories succeeds without leaking the token` → asseriert `code === 0`, `stdout` enthält `GO` und `@design_hsbi`, `stdout + stderr` enthält NICHT den geheimen Token-String.
2. `exits 2 (NO-GO) when /{id}/stories returns a Meta permission/capability error` → asseriert `code === 2` und `stdout + stderr` enthält `NO-GO`.
3. `exits 1 when IG_ACCESS_TOKEN is missing` → asseriert `code === 1`.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/verifyStoriesScript.test.ts`
Expected: FAIL wegen fehlender Datei `tools/instagram/verify-stories-endpoint.mjs`.

- [ ] **Step 3: Implement `tools/instagram/verify-stories-endpoint.mjs` und `tools/instagram/README.md`**

- `tools/instagram/verify-stories-endpoint.mjs`:
  - Prüft `process.env.IG_ACCESS_TOKEN` (fehlt → klare Meldung auf `stderr`, `process.exit(1)`).
  - Sendet `Authorization` bzw. `?access_token=` an `${base}/${version}/me?fields=id,username,account_type` (Token maskieren bei jeglicher Fehlerausgabe).
  - Sendet `${base}/${version}/${id}/stories?fields=id,media_type,media_url,thumbnail_url,timestamp`.
  - Bei HTTP >= 400 auf `/stories` (oder Meta-`error`-Payload): gibt Fehlercode/`message` ohne Token + Hinweis auf das **Stop-Gate** aus und beendet mit `process.exit(2)`.
  - Bei HTTP 200: gibt `GO`, `username`, `account_type` und Anzahl gefundener aktiver Stories (sowie Hinweis auf fehlende `media_url` bei Musik-Stories) aus und beendet mit `process.exit(0)`.
- `tools/instagram/README.md`: beschreibt Einrichtung der HSBI-Meta-App (Development Mode, *Instagram API with Instagram Login*, Redirect-URI `${PUBLIC_BASE_URL}/api/admin/instagram/oauth/callback`, Scopes `instagram_business_basic`, Umstellung der 4 HSBI-Accounts auf Creator/Business, Eintrag als *Instagram Testers*), Aufruf von `node tools/instagram/verify-stories-endpoint.mjs` und die Stop-Gate-Regel aus Spec Abschnitt 3.

- [ ] **Step 4: Run test to verify it passes**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/verifyStoriesScript.test.ts`
Expected: PASS (`3 passed`).

- [ ] **Step 5: Commit**

```bash
git add tools/instagram/verify-stories-endpoint.mjs tools/instagram/README.md apps/server/test/verifyStoriesScript.test.ts
git commit -m "chore(instagram): add Milestone 0 Graph API stories endpoint check"
```

---

### Task 1: Shared – Instagram-Typen, Preset-Registry, Loop- & Interleaving-Logik (`packages/shared`)

**Files:**
- Create: `packages/shared/src/instagram.ts`
- Modify: `packages/shared/src/api.ts:39-104`
- Modify: `packages/shared/src/index.ts:1-4`
- Test: `packages/shared/test/instagram.test.ts`

**Interfaces:**
- Consumes: `MonitorRotation`, `RenderStatus` aus `packages/shared/src/types.ts`, `AdminDashboardResponse` & `DeviceRenderJobResponse` aus `packages/shared/src/api.ts`.
- Produces (alle aus `@videowand/shared` exportiert):
  - Typen: `InstagramConnectionStatus` (`'disconnected' | 'connected' | 'expiring' | 'error'`), `InstagramMediaType` (`'VIDEO' | 'IMAGE'`), `InstagramSourceKind` (`'video' | 'image' | 'music_thumbnail_fallback'`), `InstagramStoryStatus` (`'active' | 'blocked' | 'expired'`), `StoryPresetId` (`'sync_3x' | 'center_blur_qr'`), `Sync3xConfig` (`Record<string, never>`), `QrPlacement` (`'both' | 'left' | 'right'`), `BlurStrength` (`'medium' | 'strong'`), `CenterBlurQrConfig`, `StoryPresetConfig`, `StoryPresetDefinition`, `InstagramChannel`, `InstagramStory`, `InstagramSettings`.
  - Konstanten & Funktionen in `instagram.ts`:
    - `DEFAULT_HSBI_CHANNELS`: `digital_hsbi`, `design_hsbi`, `fashion_hsbi`, `photography_hsbi`
    - `DEFAULT_CENTER_BLUR_QR_CONFIG`: `{ showQr: true, qrPlacement: 'both', showHandleLabel: true, blurStrength: 'strong', zoomFactor: 2.2 }`
    - `DEFAULT_INSTAGRAM_SETTINGS`: `{ pollIntervalMinutes: 3, minVideoDurationSec: 20, imageDurationSec: 12, insertEveryNBeitraege: 1, storiesPerSlot: 1, musicFallbackAsImage: true }`
    - `STORY_PRESETS: readonly StoryPresetDefinition[]`
    - `getStoryPreset(id: string): StoryPresetDefinition | undefined`
    - `validateStoryPresetConfig(presetId: StoryPresetId, raw: unknown): { ok: true; value: StoryPresetConfig } | { ok: false; error: string }`
    - `normalizeInstagramHandle(raw: string): string | null`
    - `serializeStoryConfigForHash(input: { presetId: StoryPresetId; presetConfig: StoryPresetConfig; minVideoDurationSec: number; imageDurationSec: number; bezelPx: number; fps: number }): string`
    - `buildStoryRenderId(storyId: string, configHash: string): string` → ``story_${storyId}_${configHash.slice(0, 8)}``
    - `isStoryRenderId(id: string): boolean` → `/^story_[A-Za-z0-9-]+_[0-9a-f]{8}$/.test(id)`
    - `computeStoryLoopCount(sourceDurationSec: number, minVideoDurationSec: number, maxLoops = 10): number`
    - `buildInterleavedPlaylist(regularItems: string[], storyItems: string[], insertEveryNBeitraege: number, storiesPerSlot: number, maxItems = 200): string[]`
  - DTOs in `api.ts`:
    - `AdminDashboardNowPlayingStory`: `{ storyId: string; renderId: string; channelHandle: string; dauer: number }`
    - `AdminDashboardResponse['jetztLaeuft']` erhält optional `aktuelleStory?: AdminDashboardNowPlayingStory | null` (optional hält bestehende Plan-2-Codepfade während Task 1–4 grün)
    - `AdminInstagramOverviewResponse`: `{ configured: boolean; presets: StoryPresetDefinition[]; channels: InstagramChannel[]; settings: InstagramSettings; stories: InstagramStory[] }`
    - `CreateInstagramChannelRequest`, `UpdateInstagramChannelRequest`, `UpdateInstagramSettingsRequest`
    - `DeviceBeitragRenderJob` (`jobType?: 'beitrag'` + bestehende `job`-Felder) & `DeviceInstagramStoryRenderJob` (`jobType: 'instagram_story'`, `storyId`, `outputId`, `channelHandle`, `profileUrl`, `mediaType`, `sourceKind`, `presetId`, `presetConfig`, `targetConfigHash`, `minVideoDurationSec`, `imageDurationSec`, `bezelPx`, `fps`, `expiresAt`)
    - `DeviceRenderJobResponse`: `{ job: DeviceBeitragRenderJob | DeviceInstagramStoryRenderJob }`
    - `DeviceInstagramRenderStatusRequest`: `{ status: 'laeuft' | 'fertig' | 'fehler'; fortschritt?: number; fehler?: string; outputId?: string; configHash?: string; dauer?: number; vorschauBildBase64?: string }`

- [ ] **Step 1: Write the failing test**

In `packages/shared/test/instagram.test.ts` testen:
1. `validateStoryPresetConfig`: akzeptiert `sync_3x` (`{}`), füllt/validiert `center_blur_qr` Defaults und lehnt `zoomFactor < 1.5` oder `> 3.5`, ungültiges `qrPlacement` und ungültiges `blurStrength` mit `{ ok: false }` ab.
2. `normalizeInstagramHandle`: verwandelt `'@Design_HSBI'`, `'https://www.instagram.com/design_hsbi/'` in `'design_hsbi'` und lehnt leere/ungültige Eingaben (`'foo/bar'`, `'bad handle!'`) als `null` ab.
3. `computeStoryLoopCount`: `4s` bei `minVideoDurationSec=20` → `5`; `12s` bei `20` → `2`; `35s` bei `20` → `1`; `0.5s` bei `20` → gedeckelt bei `10`.
4. `buildInterleavedPlaylist`:
   - keine Stories → gibt `regularItems` zurück;
   - leere reguläre Queue mit Stories `[S1, S2]` → gibt `[S1, S2]` zurück;
   - `[B1, B2]`, `[S1, S2, S3]`, `insertEveryNBeitraege = 1`, `storiesPerSlot = 1` → zyklisch ausgebaut auf `['B1','S1','B2','S2','B1','S3','B2','S1','B1','S2','B2','S3']` (KGV-Zyklus, jede Story gleich oft);
   - `[B1, B2, B3]`, `[S1, S2]`, `insertEveryNBeitraege = 2`, `storiesPerSlot = 0` → `['B1', 'B2', 'S1', 'S2', 'B3']`.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/shared test`
Expected: FAIL wegen fehlender Datei/Exports `./instagram.js`.

- [ ] **Step 3: Implement `packages/shared/src/instagram.ts`, update `api.ts` and `index.ts`**

- Implementiere `packages/shared/src/instagram.ts` strikt ohne Node-Abhängigkeiten (browser-tauglich). `serializeStoryConfigForHash` sortiert Objekt-Keys deterministisch per `JSON.stringify`, sodass identische Konfigurationen stets denselben String erzeugen.
- Implementiere `buildInterleavedPlaylist`:
  - `storiesPerSlot === 0`: nach jedem `insertEveryNBeitraege`-ten regulären Item den kompletten `storyItems`-Block einfügen (bei nur `< insertEveryNBeitraege` Items einmal am Ende anhängen, falls ein voller Block nötig ist? Nein: exakt nach jedem *N*-ten regulären Beitrag; falls `regularItems.length < insertEveryNBeitraege` und `storyItems.length > 0`, am Ende des Durchlaufs einmal `storyItems` anhängen, damit Stories nie vollständig verhungern).
  - `storiesPerSlot > 0`: wiederhole den regulären Durchlauf `repeats` Male bis das nächste Vielfache beider Zyklen erreicht ist (`lcm(slotsPerPass, storyItems.length)` bzw. gekürzt auf `maxItems`, mindestens 1 Durchlauf).
- Erweitere `packages/shared/src/api.ts` und re-exportiere `./instagram.js` in `packages/shared/src/index.ts`.

- [ ] **Step 4: Run tests, build and typecheck**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/shared build && PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/shared test && PATH="/usr/local/bin:$PATH" pnpm typecheck`
Expected: PASS across all workspace packages (`packages/shared` tests green, `pnpm typecheck` exit 0).

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/instagram.ts packages/shared/src/api.ts packages/shared/src/index.ts packages/shared/test/instagram.test.ts
git commit -m "feat(shared): add Instagram story types, preset registry and interleaving logic"
```

---

### Task 2: Swift Player – Positionsstabile Playlist-Revisionen (`Playlist.swift`)

**Files:**
- Modify: `player/Sources/WallPlayerCore/Playlist.swift:18-125`
- Test: `player/Tests/WallPlayerCoreTests/PlaylistTests.swift:143-200`

**Interfaces:**
- Consumes: bestehendes `Playlist`-JSON-Format (`items: [String]`, `playNow: String?`, `revision: Int`).
- Produces: unveränderte öffentliche API von `Playlist` (`init`, `reload()`, `next() -> URL?`, `current: URL?`), mit positionsstabilem `apply(_:)`.

- [ ] **Step 1: Write the failing tests (inkl. Review Focus #4)**

In `player/Tests/WallPlayerCoreTests/PlaylistTests.swift` ergänzen:
1. `testReloadContinuesAfterDisappearedStoryInsteadOfResettingToZero`:
   Playlist `["b1.mp4", "s1.mp4", "b2.mp4", "s2.mp4", "b1.mp4", "s3.mp4", "b2.mp4", "s1.mp4"]`; 6× `next()` bis `"s3.mp4"` (Index 5). Neue Revision entfernt `"s3.mp4"` (`["b1.mp4", "s1.mp4", "b2.mp4", "s2.mp4", "b1.mp4", "b2.mp4", "s1.mp4"]`). `reload()` → nächstes `next()` liefert `"b2.mp4"`, gefolgt von `"s1.mp4"` und `"b1.mp4"` (nicht Rücksprung auf Index 0 / `s2.mp4`).
2. `testReloadSwapsStoryHashAndContinuesForward`:
   Playlist `["b1.mp4", "s1_aaaa1111.mp4", "b2.mp4"]`, nach `"s1_aaaa1111.mp4"` kommt neue Revision `["b1.mp4", "s1_bbbb2222.mp4", "b2.mp4"]` → nächstes `next()` liefert `"b2.mp4"`, nächste Runde spielt `"s1_bbbb2222.mp4"`.
3. `testReloadWithDuplicateItemsKeepsNearestOccurrence`:
   Playlist `["b1.mp4", "s1.mp4", "b1.mp4", "s2.mp4"]`; 3× `next()` → landet auf dem zweiten `"b1.mp4"` (Index 2). Neue Revision hängt `"s3.mp4"` an → nächstes `next()` liefert `"s2.mp4"` (nicht `"s1.mp4"`!).
4. `testDoubleReloadBeforeNextDoesNotSkipSuccessor`:
   Nach `"s1.mp4"` (Index 1 in `["b1.mp4", "s1.mp4", "b2.mp4", "b3.mp4"]`) zwei `reload()`-Zyklen vor `next()` (erst fällt `"s1.mp4"` weg, dann fällt `"b2.mp4"` weg) → nächstes `next()` liefert `"b3.mp4"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --package-path player --scratch-path /tmp/wall-player-build --filter PlaylistTests`
Expected: FAIL bei den neuen Tests (bestehender Code setzt `nextIndex = 0` bzw. `firstIndex`).

- [ ] **Step 3: Implement position-stable `apply(_:)` in `player/Sources/WallPlayerCore/Playlist.swift`**

Ergänze `private var lastSelectedIndex: Int?` (gesetzt in `select(itemAt:)`) und aktualisiere `apply(_ playlist: LoadedPlaylist)`:
```swift
let oldItems = items
let currentName = current?.lastPathComponent
items = playlist.items

if items.isEmpty {
    nextIndex = 0
    lastSelectedIndex = nil
} else if let currentName,
          let matchIndex = nearestIndex(of: currentName, in: items, near: lastSelectedIndex) {
    lastSelectedIndex = matchIndex
    nextIndex = (matchIndex + 1) % items.count
} else {
    let scanStart = lastSelectedIndex.map { $0 + 1 } ?? nextIndex
    nextIndex = successorIndex(oldItems: oldItems, scanStart: scanStart, newItems: items)
    lastSelectedIndex = nil
}
```
Hilfsmethoden:
- `nearestIndex(of name: String, in list: [String], near target: Int?) -> Int?`: liefert bei mehreren Treffern den Index mit minimalem `abs(idx - (target ?? 0))` (Tie-Break: kleinerer Index).
- `successorIndex(oldItems: [String], scanStart: Int, newItems: [String]) -> Int`: durchläuft `oldItems` zyklisch `offset in 0..<oldItems.count` ab `scanStart % oldItems.count`; beim ersten `candidate`, der in `newItems` vorkommt, wählt `nearestIndex(of: candidate, in: newItems, near: min(oldIdx, newItems.count - 1))`; sonst `0`.

- [ ] **Step 4: Run all Swift core tests**

Run: `swift test --package-path player --scratch-path /tmp/wall-player-build --filter WallPlayerCoreTests`
Expected: PASS (alle 37 bisherigen + 4 neuen = 41 Tests bestanden).

- [ ] **Step 5: Commit**

```bash
git add player/Sources/WallPlayerCore/Playlist.swift player/Tests/WallPlayerCoreTests/PlaylistTests.swift
git commit -m "fix(player): keep playlist rotation position across story updates"
```

---

### Task 3: Server – SQLite Schema, Token-Crypto (AES-256-GCM), `MediaStorage`, `ServerConfig` & `InstagramRepo`

**Files:**
- Create: `apps/server/src/instagram/tokenCrypto.ts`
- Create: `apps/server/src/db/instagramRepo.ts`
- Modify: `apps/server/src/db/schema.ts:79-96`
- Modify: `apps/server/src/media/storage.ts:4-89`
- Modify: `apps/server/src/config.ts:1-34`
- Test: `apps/server/test/tokenCrypto.test.ts`
- Test: `apps/server/test/instagramRepo.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_HSBI_CHANNELS`, `DEFAULT_INSTAGRAM_SETTINGS`, `DEFAULT_CENTER_BLUR_QR_CONFIG`, `serializeStoryConfigForHash` aus `@videowand/shared`.
- Produces:
  - `TokenCrypto` (`encrypt(plaintext: string): string`, `decrypt(payload: string): string`) + `parseEncryptionKey(raw: string): Buffer`
  - `computeStoryConfigHash(input: Parameters<typeof serializeStoryConfigForHash>[0]): string` (SHA-256 hex)
  - `InstagramServerConfig`: `{ appId: string; appSecret: string; encryptionKey: string; publicBaseUrl: string }`
  - `ServerConfig['instagram']: InstagramServerConfig | null`
  - `MediaStorage.instagramDir`, `instagramMediaPath(channelId, fileName)`, `resolveInstagramPath(path)`
  - `InstagramRepo` Methoden:
    - Channels: `listChannels()`, `findChannelById(id)`, `findChannelByHandle(handle)`, `createChannel(input)`, `updateChannel(id, patch)`, `deleteChannel(id)`, `setChannelToken(id, { igUserId, accessTokenEnc, tokenExpiresAt, tokenRefreshedAt })`, `getEncryptedToken(id)`, `disconnectChannel(id)`, `recordSyncSuccess(id, syncedAt)`, `recordSyncFailure(id, syncedAt, errorMessage)`
    - Settings: `getSettings()`, `updateSettings(patch)`
    - Stories: `upsertDiscoveredStory(input)`, `getStoryById(id)`, `findStoryByIgMediaId(igMediaId)`, `findByActiveRenderId(renderId)`, `listStories(includeExpired?: boolean)`, `listActiveStoriesForChannel(channelId)`, `listPendingStoryRenderJobs()`, `listPlayableStoryRenderIds(nowIso)`, `markMissingStoriesExpired(channelId, seenIgMediaIds, nowIso)`, `expireElapsedStories(nowIso)`, `setStoryRenderState(id, patch)`, `promoteRenderedStory(id, { outputId, configHash, dauer, vorschauBild })`, `blockStory(id)`, `unblockStory(id)`, `refreshTargetHashesForChannel(channelId, settings, bezelPx, fps)`, `refreshTargetHashesForAllActive(bezelPx, fps)`, `bumpPlaylistRevision()`

- [ ] **Step 1: Write the failing tests**

1. `apps/server/test/tokenCrypto.test.ts`:
   - Rundlauf `encrypt` / `decrypt` mit 64-Hex-Key und 32-Byte-Base64-Key; Output beginnt mit `v1:`, zwei Verschlüsselungen desselben Tokens ergeben verschiedene Ciphertexte (zufälliger 12-Byte-IV).
   - Manipulation am Auth-Tag oder Ciphertext oder falscher Key wirft Fehler beim `decrypt`.
   - `parseEncryptionKey` lehnt zu kurze/ungültige Keys ab.
2. `apps/server/test/instagramRepo.test.ts`:
   - `openDatabase()` seedet die 4 HSBI-Kanäle idempotent (`enabled: false`, `presetId: 'center_blur_qr'`, `showQr: true`) und `instagram_settings` (`pollIntervalMinutes: 3`, etc.).
   - `listChannels()` liefert niemals `accessTokenEnc` im Rückgabeobjekt.
   - `refreshTargetHashesForChannel()` ändert `targetConfigHash` + setzt `renderStatus = 'geplant'` für aktive Stories, **behält** aber `activeRenderId` und `renderedConfigHash` unverändert bei, bis der neue Render fertig ist.
   - `listPlayableStoryRenderIds()` filtert `blocked`/`expired`/`enabled=0`/`expiresAt <= now` heraus und sortiert strikt nach `channel.sort_order ASC, channel.created_at ASC, story.posted_at ASC`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/tokenCrypto.test.ts test/instagramRepo.test.ts`
Expected: FAIL wegen fehlender Module.

- [ ] **Step 3: Implement Crypto, Schema, Storage, Config & Repo**

- `apps/server/src/instagram/tokenCrypto.ts`: AES-256-GCM (`aes-256-gcm`, 12-Byte IV via `randomBytes`, Format `v1:<iv>:<tag>:<ct>` in Base64url) + `computeStoryConfigHash` (SHA-256 via `createHash`).
- `apps/server/src/db/schema.ts`: Ergänze `instagram_channels`, `instagram_stories`, `instagram_settings` inkl. Indizes (`instagram_stories_channel_idx`, `instagram_stories_active_render_idx`) und idempotentem Seed der 4 HSBI-Kanäle (`digital_hsbi`, `design_hsbi`, `fashion_hsbi`, `photography_hsbi`) sowie `instagram_settings (singleton = 1)`.
- `apps/server/src/media/storage.ts`: Ergänze `instagramDir` (`DATA_DIR/instagram`), `instagramMediaPath(channelId, fileName)` (prüft `safeName` für beides), `resolveInstagramPath(path)`, beziehe `instagramDir` in `deleteFile()` und `measureUsedBytes()` ein und ergänze `removeChannelInstagramDir(channelId)`.
- `apps/server/src/config.ts`: Lese optionale `IG_APP_ID`, `IG_APP_SECRET`, `IG_TOKEN_ENCRYPTION_KEY`, `PUBLIC_BASE_URL`. Sind alle 4 gesetzt, validiere `parseEncryptionKey(encryptionKey)` und `new URL(publicBaseUrl).protocol === 'https:'` (in Tests auch explizites Override über `BuildAppOptions` möglich); ist ein Teil gesetzt und ein Teil leer, wirf beim Konfigurations-Start einen klaren Fehler; ist nichts gesetzt, liefere `instagram: null`.
- `apps/server/src/db/instagramRepo.ts`: Implementiere alle Repo-Methoden sauber typisiert; `bumpPlaylistRevision()` inkrementiert `playlist_meta.revision = revision + 1`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/tokenCrypto.test.ts test/instagramRepo.test.ts test/db.test.ts test/storage.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/instagram/tokenCrypto.ts apps/server/src/db/instagramRepo.ts apps/server/src/db/schema.ts apps/server/src/media/storage.ts apps/server/src/config.ts apps/server/test/tokenCrypto.test.ts apps/server/test/instagramRepo.test.ts
git commit -m "feat(server): add Instagram schema, AES-GCM token crypto and repository"
```

---

### Task 4: Server – `InstagramStoryProvider`, `MetaInstagramProvider`, `TokenRefreshService` & `InstagramSyncService`

**Files:**
- Create: `apps/server/src/instagram/provider.ts`
- Create: `apps/server/src/instagram/tokenRefreshService.ts`
- Create: `apps/server/src/instagram/syncService.ts`
- Test: `apps/server/test/instagramSync.test.ts`

**Interfaces:**
- Consumes: `InstagramRepo`, `TokenCrypto`, `computeStoryConfigHash`, `MediaStorage`, `MediaProber`, `EinstellungenRepo`, `InstagramServerConfig`.
- Produces:
  - `InstagramStoryProvider`:
    - `buildAuthorizeUrl(args: { clientId: string; redirectUri: string; state: string }): string`
    - `exchangeCodeForLongLivedToken(args: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<InstagramTokenExchangeResult>`
    - `refreshLongLivedToken(accessToken: string): Promise<{ accessToken: string; expiresInSec: number }>`
    - `fetchActiveStories(igUserId: string, accessToken: string): Promise<RemoteInstagramStory[]>`
    - `downloadMedia(url: string, targetPath: string): Promise<void>`
  - `InstagramApiError` (`status: number`, `retryable: boolean`, `code?: number`)
  - `MetaInstagramProvider` (nutzt `api.instagram.com` für Authorize/Short-Lived-Code-Tausch und `graph.instagram.com/v22.0` für Long-Lived-Token, Refresh & `/{igUserId}/stories`, mit injizierbarem `fetchImpl` für Tests)
  - `TokenRefreshService` (`refreshDueTokens(): Promise<{ refreshed: number; errors: number }>`)
  - `InstagramSyncService` (`syncAll(options?: { force?: boolean }): Promise<SyncSummary>`, `syncChannel(channelId: string, options?: { force?: boolean }): Promise<ChannelSyncResult>`)

- [ ] **Step 1: Write the failing tests (inkl. Review Focus #1)**

In `apps/server/test/instagramSync.test.ts` (mit `FakeProvider` + `FakeProber` + steuerbarem `now`):
1. `syncChannel downloads new video & image stories, computes targetConfigHash, and bumps revision when expired stories vanish on successful poll`:
   - Erster Poll liefert Video (`1080×1920`, `5.0s`) + Image → lädt in `DATA_DIR/instagram/<channelId>/`, legt `instagram_stories` (`status: 'active'`, `renderStatus: 'geplant'`, `expiresAt = postedAt + 24h`) an.
   - Zweiter erfolgreicher Poll liefert nur noch das Video → Image wird `expired`, lokale Datei auf Disk wird gelöscht, `playlist_meta.revision` wird erhöht (wenn `active_render_id` vorhanden war).
2. `Review Focus #1: keeps active stories intact on HTTP 429 / 5xx / network failure and applies exponential backoff`:
   - Aktive Story `expiresAt = now + 10h`. Provider wirft `InstagramApiError(429, retryable=true)`.
   - Story bleibt `status: 'active'`, Datei bleibt erhalten, `lastSyncError` gesetzt, nächster `syncAll()` ohne `force` überspringt Kanal während Backoff, `force: true` erzwingt erneuten Versuch; erst wenn `now > expiresAt`, wird die Story abgeräumt.
3. `handles licensed music video without media_url via thumbnail fallback when enabled, skips when disabled`:
   - `VIDEO` ohne `media_url`, mit `thumbnail_url`: bei `musicFallbackAsImage = true` → `sourceKind: 'music_thumbnail_fallback'`, `mediaType: 'VIDEO'`; bei `false` → nicht als Story eingereiht.
4. `MetaInstagramProvider rejects non-200 HTTP responses with retryable flag on 429/5xx and never leaks access_token in thrown errors`.
5. `TokenRefreshService`: erneuert Token ab Alter `> 24h` und Restlaufzeit `< 20 Tage`, markiert `< 7 Tage` als `expiring`, und lässt gültiges Token bei transientem Refresh-Fehler intakt.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/instagramSync.test.ts`
Expected: FAIL wegen fehlender Module.

- [ ] **Step 3: Implement `provider.ts`, `tokenRefreshService.ts` und `syncService.ts`**

- `provider.ts`:
  - `MetaInstagramProvider`:
    - `buildAuthorizeUrl`: `https://api.instagram.com/oauth/authorize` mit `client_id`, `redirect_uri`, `response_type=code`, `scope=instagram_business_basic`, `state`.
    - `exchangeCodeForLongLivedToken`: `POST https://api.instagram.com/oauth/access_token` (Form-Encoded) → `GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=...&access_token=...` → `GET https://graph.instagram.com/v22.0/me?fields=id,username,account_type&access_token=...`.
    - `refreshLongLivedToken`: `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=...`.
    - `fetchActiveStories`: `GET https://graph.instagram.com/v22.0/${igUserId}/stories?fields=id,media_type,media_url,thumbnail_url,timestamp` (paginiert falls `paging.next` vorhanden). Fehler-Texte enthalten niemals das Token.
    - `downloadMedia`: Stream/Buffer mit Größenlimit (100 MB Sicherheitsdeckel) atomar (`.tmp` → `rename`) schreiben.
- `syncService.ts`:
  - Schützt per pro-Kanal-In-Flight-Lock vor parallelen Doppel-Syncs; exponentieller Backoff bei Fehlern (`1m, 2m, 4m, ...` max `30m`), umgangen bei `force: true`.
  - Nach Download ruft `mediaProber.probe()` auf; bei Fehler löscht heruntergeladene Datei und protokolliert ohne Crash.

- [ ] **Step 4: Run test to verify it passes**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/instagramSync.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/instagram/provider.ts apps/server/src/instagram/tokenRefreshService.ts apps/server/src/instagram/syncService.ts apps/server/test/instagramSync.test.ts
git commit -m "feat(server): add Meta Instagram provider, sync service and token refresh"
```

---

### Task 5: Server – Playlist-Interleaving, Device-API & Dashboard „Jetzt läuft“

**Files:**
- Modify: `apps/server/src/app.ts:1-85`
- Modify: `apps/server/src/routes/device.ts:1-94`
- Modify: `apps/server/src/routes/adminBeitraege.ts:22-46`
- Modify: `apps/server/src/routes/adminEinstellungen.ts:14-54`
- Test: `apps/server/test/instagramDevice.test.ts`

**Interfaces:**
- Consumes: `InstagramRepo`, `InstagramSyncService`, `TokenRefreshService`, `TokenCrypto`, `buildInterleavedPlaylist` (`@videowand/shared`), `decodePreview`, `parseRange`.
- Produces:
  - `AppContext`: `instagram: InstagramRepo`, `instagramSync: InstagramSyncService`, `instagramTokenRefresh: TokenRefreshService`, `instagramConfig: InstagramServerConfig | null`, `instagramProvider: InstagramStoryProvider`, `instagramTokenCrypto: TokenCrypto | null`, `instagramOAuthStates: Map<string, { channelId: string; sessionHash: string; expiresAt: number }>`
  - `BuildAppOptions`: optional `instagram?: InstagramServerConfig | null`, `instagramProvider?: InstagramStoryProvider`, `enableInstagramSchedulers?: boolean` (Standard `false`, damit Tests deterministisch bleiben)
  - Device-Routen in `device.ts`:
    - `GET /api/device/playlist`: mischt reguläre Queue + `instagram.listPlayableStoryRenderIds()` via `buildInterleavedPlaylist`
    - `GET /api/device/render-jobs/next`: priorisiert offene Story-Jobs (`jobType: 'instagram_story'`, inklusive `outputId` = `buildStoryRenderId(story.id, story.targetConfigHash)`, `expiresAt`) vor regulären Beiträgen (`jobType: 'beitrag'`) und unabhängig vom Nacht-Renderfenster
    - `GET /api/device/instagram/stories/:storyId/media`: Bearer-geschützt (`requireDevice`), Range-fähig via `storage.resolveInstagramPath()`
    - `POST /api/device/instagram/render-jobs/:storyId/status`: Bearer-geschützt; verarbeitet `laeuft` / `fehler` / `fertig` inkl. `vorschauBildBase64` (`storage.writePreview('story_' + storyId, ...)`, URL `/api/admin/instagram/stories/${storyId}/preview`) und Stale-Hash-/Block-Schutz
  - `GET /api/admin/dashboard`: löst `aktuelleStory` über `ctx.instagram.findByActiveRenderId(currentBeitragId)` auf
  - `PATCH /api/admin/einstellungen`: ruft bei Änderung von `bezelPx` oder `fps` `ctx.instagram.refreshTargetHashesForAllActive(next.bezelPx, next.fps)` auf

- [ ] **Step 1: Write the failing tests (inkl. Review Focus #2)**

In `apps/server/test/instagramDevice.test.ts`:
1. `rejects unauthenticated requests (401) on new device story endpoints`.
2. `interleaves ready active stories into /api/device/playlist and ignores unrendered or blocked stories`.
3. `prioritizes story render jobs over regular sofortRendern and night-window jobs`.
4. `streams story media with Range 206 support`.
5. `Review Focus #2: ignores stale fertig completion when configHash mismatches targetConfigHash or story is blocked/expired`:
   - Story startet Render mit `hashA`; während Render läuft, ändert Admin Kanal-Preset (`targetConfigHash = hashB`).
   - Worker meldet `fertig` mit `{ outputId: 'story_s1_hashA', configHash: hashA }` → Server setzt **nicht** `activeRenderId`, hält `renderStatus = 'geplant'` für `hashB` offen und erhöht `revision` nicht.
   - Ebenso bei `status = 'blocked'` oder `'expired'` wird ein späteres `fertig` ignoriert und die Story taucht nicht in `/api/device/playlist` auf.
6. `resolves active story render id in /api/admin/dashboard jetztLaeuft.aktuelleStory and triggers re-render when bezelPx changes`.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/instagramDevice.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement wiring in `app.ts`, `device.ts`, `adminBeitraege.ts`, `adminEinstellungen.ts`**

- In `app.ts`: Instanziiere `InstagramRepo`, `TokenCrypto` (falls `instagramConfig` vorhanden), `MetaInstagramProvider` (oder übergebenen `options.instagramProvider`), `InstagramSyncService` und `TokenRefreshService`. Registriere Hintergrund-Timer (`setInterval` für `syncAll()` anhand `settings.pollIntervalMinutes` bzw. 60-s-Check + `refreshDueTokens()` alle 6 h) nur wenn `options.enableInstagramSchedulers === true`; räume alle Timer sauber im bestehenden `onClose`-Hook auf.
- In `device.ts`:
  - In `GET /api/device/playlist`: erst `ctx.instagram.expireElapsedStories(ctx.now().toISOString())` (falls abgelaufen, Bump + Cleanup falls nötig), dann `buildInterleavedPlaylist(p.items, ctx.instagram.listPlayableStoryRenderIds(nowIso), igSettings.insertEveryNBeitraege, igSettings.storiesPerSlot)`.
  - In `GET /api/device/render-jobs/next`: prüfe zuerst `ctx.instagram.listPendingStoryRenderJobs()`, ansonsten reguläre Beitrags-Logik (inklusive `jobType: 'beitrag'`).
  - In `POST /api/device/instagram/render-jobs/:storyId/status`: prüfe alle Felder, speichere optional Preview unter `story_${storyId}`, implementiere explizite Guards für `story.status !== 'active'` und `body.configHash !== story.targetConfigHash`.
- In `adminBeitraege.ts`: erweitere `jetztLaeuft` um `aktuelleStory` (bei `isStoryRenderId(id)` über `ctx.instagram.findByActiveRenderId(id)`, sonst `null`).
- In `adminEinstellungen.ts`: vergleiche vor/nach `update` `bezelPx` und `fps`; bei Änderung `ctx.instagram.refreshTargetHashesForAllActive(updated.bezelPx, updated.fps)`.

- [ ] **Step 4: Run all server tests**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test`
Expected: PASS across all existing + new server test files.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/app.ts apps/server/src/routes/device.ts apps/server/src/routes/adminBeitraege.ts apps/server/src/routes/adminEinstellungen.ts apps/server/test/instagramDevice.test.ts
git commit -m "feat(server): integrate Instagram stories into device API, playlist and dashboard"
```

---

### Task 6: Server – Admin Instagram Routes, OAuth CSRF Flow & Deploy Config

**Files:**
- Create: `apps/server/src/routes/adminInstagram.ts`
- Modify: `apps/server/src/app.ts:68-76`
- Modify: `apps/server/src/index.ts:14-18`
- Modify: `deploy/server/.env.example`
- Test: `apps/server/test/adminInstagram.test.ts`

**Interfaces:**
- Consumes: `AppContext` (`instagram`, `instagramSync`, `instagramProvider`, `instagramConfig`, `instagramTokenCrypto`, `instagramOAuthStates`, `sessions`), `requireAdmin`, `ADMIN_COOKIE_NAME`, `validateStoryPresetConfig`, `normalizeInstagramHandle`.
- Produces:
  - Alle 12 Endpunkte gemäß Spec Abschnitt 9 in `registerAdminInstagram(app, ctx)`:
    - `GET /api/admin/instagram`
    - `POST /api/admin/instagram/channels`
    - `PATCH /api/admin/instagram/channels/:id`
    - `DELETE /api/admin/instagram/channels/:id`
    - `GET /api/admin/instagram/channels/:id/oauth/start`
    - `GET /api/admin/instagram/oauth/callback`
    - `POST /api/admin/instagram/channels/:id/disconnect`
    - `POST /api/admin/instagram/sync`
    - `PATCH /api/admin/instagram/settings`
    - `POST /api/admin/instagram/stories/:id/block`
    - `POST /api/admin/instagram/stories/:id/unblock`
    - `GET /api/admin/instagram/stories/:id/preview`
  - `apps/server/src/index.ts`: reicht `instagram` über `...options` aus `readConfig()` durch und setzt `enableInstagramSchedulers: true` bei `buildApp()`.
  - `deploy/server/.env.example`: dokumentiert optionale `PUBLIC_BASE_URL`, `IG_APP_ID`, `IG_APP_SECRET`, `IG_TOKEN_ENCRYPTION_KEY` (Hinweis: `docker-compose.yml` reicht Werte aus `.env` über `env_file: .env` bereits automatisch durch und persistiert `/data/media/instagram` in `wall-media`).

- [ ] **Step 1: Write the failing tests (inkl. Review Focus #3)**

In `apps/server/test/adminInstagram.test.ts`:
1. `requires admin cookie on all admin instagram routes (401 without session)`.
2. `lists seeded 4 HSBI channels, allows creating/updating/deleting channels, validates presetConfig and triggers re-render hash update on preset/QR change`.
3. `blocks/unblocks stories and bumps playlist revision immediately; updates global settings and refreshes active story hashes on duration changes`.
4. `Review Focus #3: enforces single-use session-bound OAuth state and never leaks tokens in API responses`:
   - `GET /oauth/start` setzt `state` in Redirect-URL an `api.instagram.com/oauth/authorize`.
   - Callback mit fehlendem `state`, abgelaufenem `state`, fremdem Admin-Cookie, abweichendem Instagram-Username (`@anderer_account` für Kanal `design_hsbi`) oder zweitem Replay desselben `state` lehnt ab, speichert **kein** Token und leitet kontrolliert mit `?tab=instagram&oauth=error` (bzw. 401 ohne Session) weiter.
   - Gültiger Callback speichert Token verschlüsselt (`accessTokenEnc` gesetzt, `connectionStatus: 'connected'`), leitet nach `/admin?tab=instagram&oauth=ok` weiter; `GET /api/admin/instagram` enthält weder das Klartext- noch das verschlüsselte Token.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/adminInstagram.test.ts`
Expected: FAIL wegen fehlender Routen.

- [ ] **Step 3: Implement `adminInstagram.ts`, update `app.ts`, `index.ts`, `.env.example`**

- In `adminInstagram.ts`:
  - `GET /api/admin/instagram/channels/:id/oauth/start`: prüft `ctx.instagramConfig`, erzeugt `state = randomBytes(32).toString('base64url')`, speichert `{ channelId, sessionHash: sha256(cookie), expiresAt: now + 10*60_000 }` in `ctx.instagramOAuthStates` (begrenze Map auf max. 100 Einträge / bereinige abgelaufene), redirect 302 zur Authorize-URL (`redirectUri = ${publicBaseUrl}/api/admin/instagram/oauth/callback`).
  - `GET /api/admin/instagram/oauth/callback`: prüft Admin-Session + `state` (löscht `state` sofort nach Entnahme → single-use!), prüft `sessionHash === sha256(cookie)` und `expiresAt > now`, prüft Instagram-Handle-Abgleich (`normalizeInstagramHandle(res.username) === channel.handle`), verschlüsselt Token per `instagramTokenCrypto.encrypt(...)`, speichert in DB, triggert bei `channel.enabled` direkt asynchron `syncChannel(channel.id)` und leitet auf `/admin?tab=instagram&oauth=ok` um.
  - Alle `POST/PATCH`-Validierungen geben klare deutsche Fehlermeldungen mit HTTP 400/404/409/503 zurück.
  - `GET /api/admin/instagram/stories/:id/preview`: liest `storage.readPreview('story_' + id)` und liefert das Bild mit passendem `Content-Type` aus.
- Registriere `registerAdminInstagram(app, ctx)` in `apps/server/src/app.ts`.
- Aktualisiere `apps/server/src/index.ts` (`enableInstagramSchedulers: true`) und `deploy/server/.env.example`.

- [ ] **Step 4: Run all server tests and typecheck**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test && PATH="/usr/local/bin:$PATH" pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/routes/adminInstagram.ts apps/server/src/app.ts apps/server/src/index.ts deploy/server/.env.example apps/server/test/adminInstagram.test.ts
git commit -m "feat(server): add admin Instagram API, CSRF-safe OAuth callback and deploy env config"
```

---

### Task 7: Mac Mini Worker Fundament – `@videowand/worker`, `DeviceClient`, `StoryExpiryStore` & `PlaylistSyncManager`

**Files:**
- Create: `apps/worker/package.json`
- Create: `apps/worker/tsconfig.json`
- Create: `apps/worker/src/config.ts`
- Create: `apps/worker/src/deviceClient.ts`
- Create: `apps/worker/src/storyExpiryStore.ts`
- Create: `apps/worker/src/playlistSync.ts`
- Modify: `deploy/server/Dockerfile:7-12`
- Test: `apps/worker/test/playlistSync.test.ts`

**Interfaces:**
- Consumes: `DevicePlaylistResponse`, `DeviceRenderJobResponse`, `DeviceInstagramRenderStatusRequest`, `DeviceRenderStatusRequest`, `isStoryRenderId` aus `@videowand/shared`.
- Produces (`apps/worker`):
  - `WorkerConfig`: `{ serverUrl: string; deviceToken: string; mediaDir: string; playlistPollMs: number; jobPollMs: number; expiryCheckMs: number; storyRenderMode: 'immediate_throttled' | 'window_only'; renderFensterStart: string; renderFensterEnde: string; ffmpegBin: string; ffprobeBin: string; encoder: 'h264_videotoolbox' | 'libx264'; ffmpegThreads: number; useTaskPolicy: boolean }`
  - `readWorkerConfig(env?: NodeJS.ProcessEnv): WorkerConfig`
  - `DeviceClient`: `getPlaylist()`, `getNextRenderJob()`, `downloadStoryMedia(storyId, targetPath)`, `reportStoryStatus(storyId, body)`
  - `StoryExpiryStore` (`record(fileName, expiresAtIso)`, `listExpired(now)`, `remove(fileName)`, `pruneToSet(validFileNames)` – atomar in `<mediaDir>/.story-expiry.json`)
  - `PlaylistSyncManager`:
    - `syncFromServer(playlist: DevicePlaylistResponse, now?: Date): void` (bildet `id` → `"<id>.mp4"` in `items` und `playNow`, filtert bereits abgelaufene Stories heraus, schreibt `<mediaDir>/playlist.json` atomar, räumt verwaiste `story_*.mp4` außerhalb der Playlist auf)
    - `enforceLocalExpiry(now?: Date): number` (Review Focus #5: entfernt abgelaufene `story_*.mp4` aus `<mediaDir>/playlist.json` unter Erhalt der letzten `revision` mit `playNow: null`, löscht deren `.mp4`-Datei falls nicht geschützt/aktiv, aktualisiert `.story-expiry.json`)
    - `markActivePlayback(fileName: string | null): void` (optionaler Schutz gegen Löschen der gerade dekodierten Datei)

- [ ] **Step 1: Scaffold `@videowand/worker` config & write the failing test**

Erstelle `apps/worker/package.json` (mit `@videowand/shared`, `qrcode`, `sharp`, DevDeps `@types/node`, `@types/qrcode`) und `apps/worker/tsconfig.json` (extends `../../tsconfig.base.json`), installiere Abhängigkeiten via `PATH="/usr/local/bin:$PATH" pnpm install --no-frozen-lockfile`.

In `apps/worker/test/playlistSync.test.ts` testen:
1. `maps server item IDs and playNow deterministically to <id>.mp4 and writes playlist.json atomically`.
2. `Review Focus #5: removes expired stories locally from playlist.json while server is unreachable, keeping server revision and setting playNow to null`:
   - `syncFromServer` schreibt `items: ["b1.mp4", "story_s1_abcd1234.mp4"]`, `playNow: "story_s1_abcd1234.mp4"`, `revision: 42`.
   - `expiryStore.record("story_s1_abcd1234.mp4", "2026-12-09T12:00:00.000Z")`.
   - Nach `now = 2026-12-09T12:01:00.000Z` läuft `enforceLocalExpiry(now)` → `playlist.json` enthält nur `["b1.mp4"]`, `revision: 42`, `playNow: null`; die `.mp4`-Datei von `story_s1_abcd1234.mp4` wird gelöscht (nicht-Story-Dateien wie `b1.mp4` bleiben unberührt!).
3. `survives missing or corrupt .story-expiry.json and playlist.json without throwing and cleans up orphaned story_*.mp4 files`.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/worker test`
Expected: FAIL wegen fehlender Quellmodule.

- [ ] **Step 3: Implement `config.ts`, `deviceClient.ts`, `storyExpiryStore.ts` & `playlistSync.ts`**

- Atomares Schreiben überall über `<pfad>.tmp.${process.pid}` + `renameSync`.
- `PlaylistSyncManager`: erkennt Story-Renderdateien über `fileName.startsWith('story_') && fileName.endsWith('.mp4')`, löscht niemals reguläre Beitragsdateien oder Dateien, die aktuell in `items` stehen oder aktiv abgespielt werden (außer nach Ablauf + Entfernen aus `items`).
- `DeviceClient`: setzt `Authorization: Bearer ${deviceToken}` bei jedem Request, parst `204` auf `/render-jobs/next` als `null`.
- `deploy/server/Dockerfile`: ergänze `COPY apps/worker/package.json apps/worker/` vor `RUN pnpm install --frozen-lockfile`, damit der Docker-Build des Monorepos mit dem aktualisierten `pnpm-lock.yaml` weiterhin funktioniert.

- [ ] **Step 4: Run test to verify it passes**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/worker test && PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/worker typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pnpm-lock.yaml apps/worker/package.json apps/worker/tsconfig.json apps/worker/src/config.ts apps/worker/src/deviceClient.ts apps/worker/src/storyExpiryStore.ts apps/worker/src/playlistSync.ts apps/worker/test/playlistSync.test.ts deploy/server/Dockerfile
git commit -m "feat(worker): add Mac worker foundation, device client and offline story expiry sync"
```

---

### Task 8: Mac Mini Worker – QR-Karte, modulare Preset-Renderer, gedrosselter `ffmpeg`-Runner & Worker-Loop

**Files:**
- Create: `apps/worker/src/qrCard.ts`
- Create: `apps/worker/src/presets/types.ts`
- Create: `apps/worker/src/presets/sync3x.ts`
- Create: `apps/worker/src/presets/centerBlurQr.ts`
- Create: `apps/worker/src/presets/index.ts`
- Create: `apps/worker/src/ffmpegRunner.ts`
- Create: `apps/worker/src/storyRenderer.ts`
- Create: `apps/worker/src/workerLoop.ts`
- Create: `apps/worker/src/index.ts`
- Test: `apps/worker/test/presets.test.ts`
- Test: `apps/worker/test/workerLoop.test.ts`

**Interfaces:**
- Consumes: `DeviceInstagramStoryRenderJob`, `CenterBlurQrConfig`, `computeStoryLoopCount`, `canvasSize`, `outputSize`, `monitorRects` (`@videowand/shared`), `WorkerConfig`, `DeviceClient`, `StoryExpiryStore`, `PlaylistSyncManager`.
- Produces:
  - `generateQrCardPng(args: { url: string; handle: string; showHandleLabel: boolean }): Promise<{ buffer: Buffer; width: number; height: number }>` (nutzt `qrcode` + `sharp`, mit weißer Kontrastkarte + Quiet Zone + optionalem SVG-Text `@<handle>`, ohne `ffmpeg` `drawtext`)
  - `StoryRenderPreset`: `{ id: StoryPresetId; buildFilterComplex(ctx: PresetBuildContext): Promise<PresetFilterPlan> }`
  - `STORY_RENDER_PRESETS` Map/Registry in `apps/worker/src/presets/index.ts`
  - `runFfmpegRender(args)` in `ffmpegRunner.ts`: startet `ffmpeg` (optional über `taskpolicy -b` + `nice -n 15` auf macOS, mit `-threads`, `-c:v`, `-g <fps>`, `-r <fps>`, `-an`, `-pix_fmt yuv420p`, `-movflags +faststart`), schreibt atomar `<outputId>.mp4.tmp` → `rename`, extrahiert ein JPEG-Vorschaubild (max `640` breit) als Base64
  - `StoryRenderer.renderJob(job)` & `WorkerLoop` (`tickJob()`, `tickPlaylist()`, `tickExpiry()`, `start()`, `stop()`)

- [ ] **Step 1: Write the failing tests**

1. `apps/worker/test/presets.test.ts`:
   - `generateQrCardPng` erzeugt gültiges PNG (`width >= 260`, mit und ohne `showHandleLabel`).
   - Echter `ffmpeg` + `ffprobe`-Test (mit `encoder: 'libx264'` in CI/Testumgebung):
     - Rendert eine `1080×1920` Test-Video-Story (`2 s`, `sync_3x`, `minVideoDurationSec=6`) → Ausgabedatei existiert unter `<mediaDir>/<outputId>.mp4`, `ffprobe` bestätigt `3240×1920`, kein Audiostream, Dauer ~`6.0 s` (`3` Loops!).
     - Rendert eine `1080×1920` Foto-Story (`center_blur_qr`, `showQr: true`, `qrPlacement: 'both'`, `imageDurationSec=2`) → `ffprobe` bestätigt `3240×1920`, Dauer ~`2.0 s`, gültiges JPEG-Vorschaubild, Mitte scharf + linke/rechte Seiten sichtbar (nicht schwarz).
2. `apps/worker/test/workerLoop.test.ts`:
   - Non-preemptive Einzeljob-Ausführung: während `renderJob` läuft, startet ein weiterer `tickJob()` keinen zweiten parallelen Render-Job.
   - `storyRenderMode: 'window_only'` überspringt Story-Job außerhalb des Render-Fensters; `'immediate_throttled'` (Standard) rendert sofort.
   - Render-Fehler meldet `status: 'fehler'` an Server, ohne Worker-Prozess abbrechen zu lassen.

- [ ] **Step 2: Run tests to verify they fail**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/worker test -- test/presets.test.ts test/workerLoop.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement QR card, presets, throttled ffmpeg runner, renderer & loop**

- **`sync3x.ts`:** Skaliert/Croppt Quelle auf `1080×1920` (`scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1`) und legt drei Kopien via `split=3` + `hstack=inputs=3` zu `3240×1920` nebeneinander (mit `-stream_loop <loops - 1>` bei kurzen Videos bzw. `-loop 1 -t <imageDurationSec>` bei Bildern/Musik-Thumbnails).
- **`centerBlurQr.ts`:**
  - Virtuelle Leinwand `W = 3 * 1080 + 2 * bezelPx`, Höhe `H = 1920`.
  - Hintergrund-Branch auf `1/4` Auflösung herunterskaliert, gemäß `zoomFactor` (`1.5..3.5`) vergrößert und mittig auf `Math.round(W / 4) × Math.round(H / 4)` gecroppt, dann `gblur=sigma=<medium:12 | strong:24>`, Abdunklung (`colorchannelmixer=rr=0.72:gg=0.72:bb=0.72`), zurückskaliert auf `W × H`; daraus Monitor 1 (`x=0, w=1080`) und Monitor 3 (`x=2*(1080+bezelPx), w=1080`) ausschneiden.
  - Monitor 2 (Mitte): scharfe Quelle `1080×1920` (`cover`).
  - `hstack=inputs=3` → `3240×1920`.
  - Falls `showQr === true`: einmalig erzeugte QR-PNG-Datei (`qrCard.ts`, zeigt auf `job.profileUrl`) je nach `qrPlacement` (`left` bei `x=(1080-cardW)/2`, `right` bei `x=2160+(1080-cardW)/2`, `both` auf beide) vertikal zentriert (`y=(1920-cardH)/2`) per `overlay` einblenden.
- **`ffmpegRunner.ts`:** Baut Kommando-Wrapper: wenn `useTaskPolicy` und `process.platform === 'darwin'`, starte `taskpolicy -b nice -n 15 ffmpeg ...` (mit sauberem Fallback falls `taskpolicy` nicht vorhanden, z. B. im Test); beim Timeout/Abort (`SIGINT`/`SIGTERM`) laufenden Prozess sauber beenden und `.tmp`-Dateien wegräumen.
- **`storyRenderer.ts` & `workerLoop.ts`:** Meldet `laeuft`, lädt Original-Story herunter, bestimmt `sourceDauer` per `ffprobe` (für Loop-Anzahl), rendert via passendem Preset aus `STORY_RENDER_PRESETS`, trägt `expiresAt` in `StoryExpiryStore` ein, synchronisiert nach Erfolg sofort `playlistSync` und meldet `fertig` (`outputId`, `configHash: job.targetConfigHash`, `dauer`, `vorschauBildBase64`); bei Fehler `fehler` melden und temporäre Dateien löschen.

- [ ] **Step 4: Run all worker tests and build**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/worker build && PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/worker test`
Expected: PASS (inkl. echter `ffmpeg`-Render-Tests!).

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/qrCard.ts apps/worker/src/presets/ apps/worker/src/ffmpegRunner.ts apps/worker/src/storyRenderer.ts apps/worker/src/workerLoop.ts apps/worker/src/index.ts apps/worker/test/presets.test.ts apps/worker/test/workerLoop.test.ts
git commit -m "feat(worker): add modular story preset renderers, QR card generator and throttled loop"
```

---

### Task 9: Admin Webapp – Tab „Instagram Stories“, 3-Monitor-Mini-Vorschau & „Jetzt läuft“-Story-Anzeige

**Files:**
- Modify: `apps/web/src/api/client.ts:1-125`
- Create: `apps/web/src/components/InstagramStoriesTab.tsx`
- Modify: `apps/web/src/pages/AdminDashboardPage.tsx:25-310`
- Modify: `apps/web/src/styles.css`
- Test: `apps/web/test/InstagramStoriesTab.test.tsx`
- Modify: `apps/web/test/AdminDashboardPage.test.tsx`

**Interfaces:**
- Consumes: `AdminInstagramOverviewResponse`, `CreateInstagramChannelRequest`, `UpdateInstagramChannelRequest`, `UpdateInstagramSettingsRequest`, `AdminDashboardResponse` (`jetztLaeuft.aktuelleStory`), `STORY_PRESETS` (`@videowand/shared`).
- Produces:
  - API-Helfer in `apps/web/src/api/client.ts`: `getInstagramOverview()`, `createInstagramChannel(body)`, `updateInstagramChannel(id, body)`, `deleteInstagramChannel(id)`, `instagramOAuthStartUrl(id)`, `disconnectInstagramChannel(id)`, `syncInstagramNow()`, `updateInstagramSettings(body)`, `blockInstagramStory(id)`, `unblockInstagramStory(id)`, `instagramStoryPreviewUrl(id)`
  - Komponente `InstagramStoriesTab` (Props: `busy`, `onBusy`, `onError`, `onNotice`)
  - Tab-Button **„Instagram Stories“** in `AdminDashboardPage.tsx`, Verarbeitung von `?tab=instagram&oauth=ok|error`, Story-Anzeige in „Jetzt läuft“ („Instagram Story · `@<handle>`“)

- [ ] **Step 1: Write the failing tests**

1. `apps/web/test/InstagramStoriesTab.test.tsx`:
   - Zeigt Einrichtungs-Checkliste (Meta App, Creator-Umstellung, Tester-Rolle), wenn `configured === false`.
   - Rendert Kanal-Karten (`digital_hsbi`, `design_hsbi`, …), schaltet Kanal ein/aus (`updateInstagramChannel`), wechselt Preset von `center_blur_qr` auf `sync_3x` und versteckt dabei die QR-/Blur-Steuerung, zeigt 3-Monitor-Mini-Vorschau passend zu den Optionen an.
   - Zeigt aktive/blockierte Stories inkl. Musik-Standbild-Badge (`sourceKind === 'music_thumbnail_fallback'`), Restlaufzeit und löst „Ausblenden“ / „Wieder einblenden“ / „Jetzt synchronisieren“ aus.
   - Speichert globale Story-Einstellungen (`updateInstagramSettings`).
2. `apps/web/test/AdminDashboardPage.test.tsx`:
   - Ergänze `SAMPLE_DASHBOARD` (plus Testfall mit `aktuelleStory` im „Jetzt läuft“-Tab → zeigt `Instagram Story · @design_hsbi`).
   - Tab-Wechsel zu „Instagram Stories“ rendert `InstagramStoriesTab`.
   - Initiales Query `?tab=instagram&oauth=ok` öffnet direkt den Tab „Instagram Stories“ und zeigt Erfolgsmeldung.

- [ ] **Step 2: Run tests to verify they fail**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/web test`
Expected: FAIL.

- [ ] **Step 3: Implement API client, `InstagramStoriesTab.tsx`, `AdminDashboardPage.tsx` & `styles.css`**

- Alle UI-Texte und Fehlermeldungen auf Deutsch im Stil von `AdminDashboardPage.tsx`.
- In `InstagramStoriesTab.tsx`:
  - Kanal-Karten: Aktiv-Switch, Verbindungsstatus-Badge (`Verbunden` / `Läuft bald ab (X Tage)` / `Nicht verbunden` / `Fehler`), OAuth-Button (`<a href={instagramOAuthStartUrl(ch.id)}>`) bzw. „Verbindung trennen“, Preset-Auswahl aus `STORY_PRESETS`, dynamische `center_blur_qr`-Felder (`showQr`, `qrPlacement`, `showHandleLabel`, `blurStrength`, `zoomFactor`), schematische 3-Monitor-Mini-Vorschau (CSS-Box mit 3 Hochformat-Rechtecken + QR-Platzhalter), „Kanal hinzufügen“-Formular, `lastSyncAt`/`lastSyncError`.
  - Story-Liste: Vorschaubild (`/api/admin/instagram/stories/:id/preview`), `@handle`-Badge, Medientyp inkl. Hinweis „Musik-Standbild-Fallback“, Restzeit bis `expiresAt`, Render-Status-Badge (`geplant`/`laeuft`/`fertig`/`fehler`), Knopf „Ausblenden“ / „Wieder einblenden“, Knopf „Jetzt synchronisieren“.
  - Globale Einstellungen: `minVideoDurationSec`, `imageDurationSec`, `insertEveryNBeitraege`, `storiesPerSlot`, `pollIntervalMinutes`, `musicFallbackAsImage`.

- [ ] **Step 4: Run web tests, build & typecheck**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/web build && PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/web test && PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/api/client.ts apps/web/src/components/InstagramStoriesTab.tsx apps/web/src/pages/AdminDashboardPage.tsx apps/web/src/styles.css apps/web/test/InstagramStoriesTab.test.tsx apps/web/test/AdminDashboardPage.test.tsx
git commit -m "feat(web): add Instagram Stories admin tab, preset controls and now-playing view"
```

---

### Task 10: End-to-End-Integrationstest & Gesamtabnahme

**Files:**
- Create: `apps/server/test/instagramE2E.test.ts`

**Interfaces:**
- Consumes: `buildApp` (`apps/server`), Worker-Klassen über relative Imports `../../worker/src/...` (`DeviceClient`, `StoryExpiryStore`, `PlaylistSyncManager`, `StoryRenderer`), echte `ffmpeg`/`ffprobe`-Binaries, `createTestApp`.

- [ ] **Step 1: Write the failing end-to-end integration test**

In `apps/server/test/instagramE2E.test.ts` testen:
1. Starte `wall-server` auf lokalem Port (`listen({ port: 0 })`) mit gemocktem `InstagramStoryProvider` (liefert 1 echtes kurzes `1080×1920`-MP4-Testvideo erzeugt per `ffmpeg`).
2. Admin aktiviert Kanal `design_hsbi` (mit `center_blur_qr`), verbindet Token im Repo, löst `POST /api/admin/instagram/sync` aus.
3. Worker (`DeviceClient` + `StoryRenderer` mit `libx264` + `PlaylistSyncManager`) holt Story-Job über `GET /api/device/render-jobs/next`, lädt Medium via `GET /api/device/instagram/stories/:id/media`, rendert `3240×1920`-MP4 inkl. QR-Code, meldet `fertig` an Server und synchronisiert `<mediaDir>/playlist.json`.
4. Verifiziere: `<mediaDir>/<outputId>.mp4` hat `3240×1920` via `ffprobe`, `<mediaDir>/playlist.json` enthält `"<outputId>.mp4"`.
5. Admin wechselt Kanal-Preset auf `sync_3x`: alter Render bleibt während des Re-Renders aktiv; Worker rendert neue `outputId`, meldet `fertig` → `playlist.json` tauscht nahtlos auf neue `.mp4`.
6. Simuliere Ablauf (`expiresAt` überschritten) → sowohl `PlaylistSyncManager.enforceLocalExpiry()` offline als auch Server-Sync räumen die Story aus `playlist.json` auf.

- [ ] **Step 2: Run E2E test to verify it fails / passes as built**

Run: `PATH="/usr/local/bin:$PATH" pnpm --filter @videowand/server test -- test/instagramE2E.test.ts`
Expected: PASS after wiring any missing details.

- [ ] **Step 3: Run full repository verification suite**

Run:
```bash
PATH="/usr/local/bin:$PATH" pnpm typecheck && PATH="/usr/local/bin:$PATH" pnpm build && PATH="/usr/local/bin:$PATH" pnpm test && swift test --package-path player --scratch-path /tmp/wall-player-build --filter WallPlayerCoreTests
```
Expected: Alle Typechecks, Builds, Vitest-Suites (`shared`, `server`, `web`, `worker`, `e2e`) und Swift-Player-Core-Tests (`WallPlayerCoreTests`) laufen ohne Fehler durch.

- [ ] **Step 4: Commit**

```bash
git add apps/server/test/instagramE2E.test.ts
git commit -m "test(e2e): verify full Instagram Stories pipeline from sync to Mac playlist"
```
