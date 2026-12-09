# Videowand Hochschule – Instagram Stories (Design)

Stand: 2026-12-09 · Status: Entwurf zur Freigabe (Erweiterung zu `2026-12-08-videowall-design.md`)

## 1. Absicht und Warum

Auf der Hochschul-Videowand (3× Full-HD-Monitor im Hochformat nebeneinander, gesteuert über Mac mini + NDI) sollen neben manuell eingereichten Beiträgen automatisch aktuelle **Instagram-Stories** der vier öffentlichen HSBI-Kanäle erscheinen:

- `https://www.instagram.com/digital_hsbi/`
- `https://www.instagram.com/design_hsbi/`
- `https://www.instagram.com/fashion_hsbi/`
- `https://www.instagram.com/photography_hsbi/`

Im Alltag sollen neue Stories der im Admin-Panel aktivierten Kanäle **so schnell wie möglich** auf den Monitoren landen und **automatisch wieder verschwinden**, sobald sie auf Instagram nicht mehr sichtbar sind (nach 24 h oder bei manueller Löschung). Weil Stories oft kurz sind, werden kurze Clips geloopt; im Admin-Panel lässt sich pro Kanal aktivieren/deaktivieren, welche Darstellungsvariante genutzt wird (später um weitere Varianten erweiterbar) und wie häufig Stories auf der Wand laufen.

## 2. Ziele, Nicht-Ziele, Anti-Ziele

**Ziele**
- Im Admin-Panel lassen sich einzelne Instagram-Kanäle an- und abschalten (die 4 HSBI-Kanäle sind vorkonfiguriert; weitere Kanäle können ergänzt werden).
- **Darstellungsoptionen pro Kanal** auf Basis eines erweiterbaren Preset-Systems:
  1. **3× Synchron (`sync_3x`):** Dieselbe Story läuft auf allen drei Monitoren bildgenau synchron (1080×1920 passt 1:1 auf jeden Hochformat-Monitor).
  2. **Mitte + geblurrte Seiten (`center_blur_qr`):** Monitor 2 (Mitte) zeigt die Story scharf; Monitor 1 und 3 zeigen eine stark gezoomte und stark weichgezeichnete Variante desselben Videos/Bildes mit optional ein-/ausschaltbarem QR-Code zum jeweiligen Instagram-Kanal.
- Weitere Darstellungsvarianten lassen sich später additiv als neue Presets ergänzen, ohne den Swift-Player umzubauen.
- Neue Stories gehen schnellstmöglich live (sofortiges Rendering auf dem Mac Mini am Nachtfenster vorbei, ohne manuelle Freigabe-Schranke) – mit „Ausblenden“-Not-Aus pro Story im Admin.
- Abgelaufene oder auf Instagram gelöschte Stories verschwinden automatisch aus der Playlist und werden auf Server und Mac aufgeräumt.
- Kurze Stories werden nahtlos geloopt; die Wiedergabe-Häufigkeit zwischen den regulären Beiträgen ist im Admin konfigurierbar.

**Nicht-Ziele (v1)**
- Keine Feed-Posts, Reels, Highlights oder Live-Videos – nur aktive Instagram-Stories.
- Kein Scraping über inoffizielle Cookie-Sessions oder Drittanbieter-Scraper (der Abruf wird aber hinter einem Provider-Interface entkoppelt).
- Kein dauerhafter Archiv-Export von Stories in den Hochschul-Archivordner (`archivZiel`) – Stories sind bewusst flüchtig.
- Keine Bearbeitung von Stories im Timeline-Editor.
- Kein Ton (Videowand hat keine Lautsprecher).
- Keine Änderung an der Wiedergabe-Engine des Swift-Players (`PlaybackEngine`, `FrameSlicer`, `NDISink`, `3240×1920`-MP4s bleiben unverändert; lediglich ein kleiner, isolierter Fix in `Playlist.swift` sorgt für positionsstabile Playlist-Revisionen).

**Anti-Ziele**
- Die laufende Wiedergabe auf dem Mac mini 2018 ruckelt oder verliert Frames durch Story-Rendering oder Blur-Effekte.
- Abgelaufene oder gelöschte Stories laufen noch lange auf der Wand weiter.
- Ein Instagram-API-Fehler, Rate-Limit oder abgelaufenes Token unterbricht die reguläre Playlist oder macht die Wand schwarz.
- OAuth-Tokens liegen im Klartext in SQLite oder erscheinen in Logs / API-Antworten.

## 3. Rahmenbedingungen

- **Instagram-Account-Typ, Meta App & HTTPS (Nutzerbestätigung):** Offizielle Meta-APIs unterstützen keine reinen Personal Accounts mehr (die alte Basic Display API wurde Ende 2024 abgeschaltet). Die vier HSBI-Kanäle werden einmalig kostenlos in der Instagram-App auf **Creator** (oder Business) umgestellt. Mit **Instagram API with Instagram Login** ist dafür **keine Facebook-Seite** nötig. Eine HSBI-interne Meta App im **Development Mode** mit den vier Kanälen als *Instagram Testers* benötigt kein öffentliches Meta App Review. Eine echte HTTPS-Domain (`PUBLIC_BASE_URL` mit gültigem Zertifikat) ist vorhanden, sodass der reguläre OAuth-Callback (`GET /api/admin/instagram/oauth/callback`) direkt genutzt wird (kein manueller Token-Paste-Workaround nötig). Meta-App-Anlage und Creator-Umstellung stehen noch aus; Entwicklung und automatisierte Tests laufen über das `InstagramStoryProvider`-Interface inklusive Mock-Provider.
- **Bekannte Meta-API-Grenzen & Meilenstein-0-Stop-Gate (Nutzerentscheidung):**
  - *Lizenzierte Instagram-Musik:* Bei Story-Videos mit Musik aus der Instagram-Bibliothek lässt Meta das Feld `media_url` weg. Standardmäßig nutzt das System dann `thumbnail_url` als Standbild-Story (mit Status-Hinweis im Admin; per Schalter deaktivierbar).
  - *Reshares fremder Stories* und *Live-Videos* liefert der `/stories`-Endpunkt von Meta nicht aus.
  - *Meilenstein 0 als hartes Go/No-Go-Gate:* Es wird ausschließlich **Instagram API with Instagram Login** (`graph.instagram.com`, ohne Facebook-Seiten) implementiert – kein zweiter Facebook-Login-OAuth-Flow. Als erster praktischer Prüfpunkt wird `GET /{ig-user-id}/stories` live gegen ein umgestelltes HSBI-Creator-Konto verifiziert. **Stop-Gate (Nutzerentscheidung):** Lehnt Meta `/stories` über reines Instagram Login ab, **stoppt die Umsetzung an diesem Punkt** zur gemeinsamen Neuentscheidung (kein eigenmächtiger Wechsel auf Facebook Login mit Facebook-Seiten und kein stiller Fallback auf Scraping).
- **Bestehende Systemgrenzen & Messversuch Mac mini 2018 (Nutzerbestätigung):**
  - **Kein Video-Rendering auf dem Hochschulserver (`wall-server`):** Der Server ist stark ausgelastet und übernimmt nur API-Polling, Original-Download (typisch 1–15 MB pro Story), leichtgewichtige `ffprobe`-Analyse, Token-Verwaltung und Playlist-Steuerung.
  - **Rendering nur auf dem Mac mini 2018 (`wall-worker`):** Intel Core i7 6-Core + Intel UHD 630. Der Messversuch (`tools/messversuch`) lief noch nicht. Daher wird das sofortige Story-Rendering neben der laufenden Wiedergabe von vornherein **konservativ gedrosselt** umgesetzt (`taskpolicy -b`, `nice -n 15`, begrenzte `ffmpeg`-Threads, Hardware-Encoding via `h264_videotoolbox`, Blur auf 1/4-Auflösung, strikt immer nur 1 Render-Job gleichzeitig). Ein konfigurierbarer Worker-Modus (`storyRenderMode`: `'immediate_throttled'` als Standard vs. `'window_only'`) erlaubt es, nach Durchführung von `tools/messversuch/run.sh` die Drosselung ohne Code-Änderung zu lockern oder auf das Nachtfenster zu beschränken. Der Messversuch (inklusive einer echten Story-Render-Probe parallel zu 3× NDI) bleibt Abnahmekriterium vor dem unbeaufsichtigten Produktivbetrieb.
  - **Bezug zur Roadmap (`2026-12-08-videowand-roadmap.md`):** Plan 1 (`player/`) und Plan 2 (`packages/shared`, `apps/server`, `apps/web`) sind umgesetzt; Plan 3 (`apps/worker` + Player↔Server-Playlist-Anbindung) ist noch offen. Das Story-Rendering nutzt dasselbe `apps/worker`- und `/api/device/*`-Fundament und legt den Mac-Mini-Dateivertrag (Abschnitt 5) kompatibel zu Plan 3 fest.

## 4. Approaches (betrachtet und entschieden)

### 4.1 Instagram-Abruf

| Option | Kurzbeschreibung | Trade-offs | Entscheidung |
|---|---|---|---|
| **A1 (gewählt)** | **Offizielle Instagram API mit Instagram Login** (`graph.instagram.com`, Long-Lived-Tokens mit automatischer Verlängerung) | Stabil, rechtlich sauber für die Hochschule, keine Facebook-Seite, kein App Review im Development Mode. Erfordert Umstellung der 4 Accounts auf Creator/Business; Musik-Stories ohne `media_url` fallen auf Standbild zurück. | **Gewählt** |
| A2 | Inoffizieller Scraper mit Service-Account-Session (`instaloader` / `yt-dlp`) | Funktioniert auch mit Personal Accounts inkl. Musik-Videos und Reshares, verstößt aber gegen Meta-ToS, bricht bei Instagram-Änderungen und riskiert 2FA-Checkpoints/Sperren. | Verworfen |

Der Abruf wird serverseitig hinter einem schmalen `InstagramStoryProvider`-Interface gekapselt, damit die restliche Pipeline von der Abrufquelle unabhängig bleibt.

### 4.2 Rendering & Wiedergabe

| Option | Kurzbeschreibung | Trade-offs | Entscheidung |
|---|---|---|---|
| **B1 (gewählt)** | **Sofort-Vorab-Rendering im `wall-worker` (Mac Mini) mit modularen Layout-Presets** zu fertigen `3240×1920`-MP4s | Null zusätzliche Echtzeit-GPU-Last beim Abspielen auf der Intel UHD 630; `wall-player` bleibt unangetastet simpel & garantiert synchron; künftige Darstellungsvarianten sind reine Preset-Module in TypeScript/`ffmpeg` statt Swift/Metal. Wenige Sekunden Renderzeit pro Story; nutzt `apps/worker` (Plan 3). | **Gewählt** |
| B2 | Echtzeit-Compositing (Zoom, Blur, QR-Overlay) live im Swift-Player (CoreImage/Metal) | Sofort ohne Render-Schritt abspielbar; Layout-Wechsel wirken sofort. Hohes GPU-Ruckelrisiko bei 2× Full-HD-Live-Blur neben 3× NDI auf dem 2018er Mac mini; braucht Still-Image-Playback und Swift/Metal-Änderungen für jede neue Darstellungsvariante. | Verworfen |

## 5. Architektur und Datenfluss

```
 [Instagram Graph API]
          ▲  OAuth (einmalig pro Kanal) + Polling (alle 3 Min) + Token-Refresh
          │
 ┌────────┴──────────────── Hochschulserver (wall-server, Docker) ────────────────┐
 │  InstagramSyncService: pollt aktive Kanäle, lädt neue Medien herunter,         │
 │    prüft Ablauf/Löschung, löscht verfallene Originaldateien                    │
 │  TokenRefreshService: verlängert Long-Lived-Tokens (60 Tage) automatisch       │
 │  PlaylistBuilder: mischt reguläre Queue + fertige aktive Stories nach          │
 │    Häufigkeit → /api/device/playlist                                           │
 │  SQLite: instagram_channels, instagram_stories, instagram_settings             │
 └───────────────────────────┬──────────────────────────┬─────────────────────────┘
                             │ Render-Jobs (Sofort-Prio)│ Playlist + Heartbeat
                             ▼                          ▼
 ┌─────────────────────────────── Mac Mini ───────────────────────────────────────┐
 │  wall-worker (Node + ffmpeg/VideoToolbox):                                     │
 │    Preset-Renderer (sync_3x, center_blur_qr, …) + QR-PNG-Generator             │
 │    rendert 3240×1920-MP4 (inkl. Loop, gedrosselt) → <mediaDir>/<id>.mp4,       │
 │    Playlist-Sync (playlist.json) + lokaler Ablauf-Check, räumt Waisen auf      │
 │  wall-player (Swift, unveränderte Wiedergabe-Engine; kleiner Playlist-Fix):    │
 │    liest lokale playlist.json → spielt 3240×1920-MP4s → 3× NDI (WALL-1..3)     │
 └────────────────────────────────────────────────────────────────────────────────┘
```

### Lebenszyklus einer Story
1. **Entdeckung:** `InstagramSyncService` fragt periodisch (Standard: alle 3 Minuten) sowie bei manuellem „Jetzt synchronisieren“-Klick alle Kanäle mit `enabled = 1` und `connection_status = 'connected'` ab.
2. **Download & Analyse:** Für jede bisher unbekannte `ig_media_id` lädt der Server die Mediendatei sofort herunter (da Meta-CDN-URLs zeitlich signiert sind) nach `DATA_DIR/instagram/<channelId>/<igMediaId>.<ext>` und liest Abmessungen/Dauer per vorhandenem `ffprobe`-Prober.
   - Fehlt bei `media_type = VIDEO` die `media_url` (lizenzierte Instagram-Musik): Falls `music_fallback_as_image = 1` und `thumbnail_url` vorhanden ist, wird das Thumbnail als Standbild (`source_kind = 'music_thumbnail_fallback'`) heruntergeladen; andernfalls wird die Story als übersprungen protokolliert.
3. **Sofort-Rendering:** Die Story erhält `status = 'active'`, `render_status = 'geplant'` und einen `target_config_hash` (Hash aus `preset_id`, `preset_config`, Loop-/Standbild-Einstellungen, `bezelPx`, `fps`). `GET /api/device/render-jobs/next` liefert offene Story-Jobs (inklusive `expiresAt = posted_at + 24h`) **vorrangig und unabhängig vom Nacht-Renderfenster** aus. Das Rendering startet konservativ gedrosselt und ist **nicht-unterbrechend (non-preemptive)**: Ein bereits laufender Render-Job wird sauber beendet, bevor der nächste (dann bevorzugt der Story-Job) startet.
4. **Live-Schaltung:** Nach Fertigstellung auf dem Mac meldet der Worker `fertig` inkl. `outputId` (`story_<storyId>_<hash8>`), gerenderter Dauer und Vorschaubild. Der Server setzt `active_render_id = outputId`, `rendered_config_hash = target_config_hash` und erhöht die Playlist-`revision`. Beim nächsten Playlist-Poll übernimmt der Worker die neue Playlist in `<mediaDir>/playlist.json`, und der Player nimmt die Story auf.
5. **Layout-Wechsel im laufenden Betrieb:** Ändert der Admin für einen Kanal das Preset, den QR-Schalter oder globale Loop-Parameter, ändert sich `target_config_hash`. Alle aktiven Stories dieses Kanals erhalten neue Sofort-Renderjobs. **Die bisherige `active_render_id` bleibt nahtlos in der Playlist**, bis der neue Render fertig ist – dann tauscht der Server auf die neue `outputId` und erhöht `revision`.
6. **Ablauf / Löschung / Ausblenden:**
   - Ein **erfolgreicher** Poll meldet eine bisher aktive `ig_media_id` nicht mehr zurück (abgelaufen oder auf Instagram gelöscht) **oder** `now > expires_at` (`posted_at + 24h`) → Server setzt `status = 'expired'`, erhöht `revision` (Story fliegt sofort aus `/api/device/playlist`) und löscht Original- und Vorschaudatei auf dem Server.
   - Bei einem **fehlgeschlagenen** Poll (Netzwerkfehler, 5xx, Rate-Limit) werden aktive Stories **nicht** vorzeitig entfernt (erst bei Überschreiten von `expires_at`).
   - Klickt der Admin auf **Ausblenden** → `status = 'blocked'`, sofort aus der Playlist entfernt; solange `now <= expires_at`, kann der Admin sie wieder einblenden.
   - Auf dem Mac erzwingt der Worker `expires_at` auch bei Server-Ausfall lokal (siehe Abschnitt *Mac-Mini-Vertrag*) und löscht veraltete Story-Renderdateien, sobald sie nicht mehr in der aktuellen Playlist stehen und nicht mehr aktiv abgespielt werden.

### Mac-Mini-Vertrag (`wall-worker` ↔ `wall-player`)

1. **Einziger Server-Client & Dateivertrag (Plan-3-Schnittstelle, Call):** `wall-worker` ist der einzige Prozess auf dem Mac Mini, der mit `wall-server` kommuniziert. Er pollt regelmäßig `/api/device/render-jobs/next` sowie alle ~10–15 s `/api/device/playlist`. Jedes fertige Render-Ergebnis – einheitlich für reguläre Beiträge (`<beitragId>`) wie für Stories (`story_<storyId>_<hash8>`) – schreibt der Worker atomar (`<id>.mp4.tmp` → `rename`) als `<mediaDir>/<id>.mp4`. Beim Schreiben von `<mediaDir>/playlist.json` (ebenfalls atomar via `.tmp` → `rename`) überträgt der Worker jede Server-ID `id` deterministisch auf `"<id>.mp4"` (in `items` und `playNow`). `wall-player` liest unverändert ausschließlich die lokale `<mediaDir>/playlist.json`. Dieser Vertrag gilt 1:1 gemeinsam für Plan 3 und das Story-Feature.
2. **Kein Abbruch laufender Render-Jobs (non-preemptive, Call):** Auf dem Mac Mini läuft strikt nur ein Render-Job gleichzeitig und immer bis zum Abschluss. Ist der Worker frei, wählt `GET /api/device/render-jobs/next` offene Story-Jobs vor regulären Beiträgen (auch vor „Sofort rendern“) und unabhängig vom Nacht-Renderfenster. Da reguläre Beiträge standardmäßig nur nachts (01:00–06:00) rendern, ist der Worker tagsüber frei und startet neue Stories ohne Wartezeit.
3. **Lokale Offline-Ablauf-Durchsetzung (Call):** Jeder Story-Render-Job enthält `expiresAt` (`posted_at + 24h`). `wall-worker` persistiert `<outputId>.mp4 → expiresAt` lokal in `<mediaDir>/.story-expiry.json` und prüft im Minutentakt gegen die Systemuhr des Mac – auch wenn `wall-server` nicht erreichbar ist. Abgelaufene Story-Einträge entfernt der Worker sofort atomar aus `<mediaDir>/playlist.json` (unter Beibehaltung der letzten Server-`revision` und mit `playNow: null`, damit es beim Reconnect keine Revisionskollision gibt) und löscht die zugehörige `.mp4`-Datei, sobald der Player sie nicht mehr aktiv abspielt.
4. **Positionsstabile Playlist-Updates in `Playlist.swift` (Call):** Kleiner, per Unit-Tests abgesicherter Fix in `player/Sources/WallPlayerCore/Playlist.swift`: `Playlist` merkt sich `lastSelectedIndex` und die vorherige `items`-Liste. Bei einer neuen Revision gilt in `Playlist.apply()`:
   - Ist das aktuell laufende Item weiterhin in `newItems` enthalten, wird das Vorkommen gewählt, das `lastSelectedIndex` am nächsten liegt (wichtig, da zyklisch verschränkte Story-Playlists reguläre Beiträge mehrfach enthalten können), und `nextIndex = (index + 1) % count` gesetzt.
   - Ist das aktuell laufende Item aus `newItems` verschwunden (abgelaufen, ausgeblendet oder gegen eine neue `outputId` getauscht), sucht `Playlist` zyklisch ab `lastSelectedIndex + 1` in `oldItems` vorwärts das erste Element, das noch in `newItems` existiert, und setzt dort fort. Erst wenn gar kein vorheriges Element mehr vorkommt, startet die Rotation wieder bei `0`.
   `PlaybackEngine`, `FrameSlicer` und `NDISink` bleiben vollständig unangetastet.

## 6. Erweiterbares Darstellungs-Preset-System (Pro Kanal)

Jeder Kanal speichert `presetId` und `presetConfig` (validiertes JSON). Eine gemeinsame **Preset-Registry** in `packages/shared` definiert ID, Anzeigename, Kurzbeschreibung, Standard-Config und Validierung.

### Preset 1: `sync_3x` („3× Synchron“)
- **Config:** `{}` (keine Zusatzparameter in v1).
- **Wiedergabe:** Monitor 1, 2 und 3 zeigen exakt dieselbe Story in `1080×1920` (zentriert, `cover` – Stories sind bereits 9:16), bildgenau synchron nebeneinander (`3240×1920` ohne Bezel-Versatz, da jeder Monitor das vollständige Bild zeigt).

### Preset 2: `center_blur_qr` („Mitte + geblurrte Seiten“)
- **Config:**
  - `showQr: boolean` (Standard: `true`)
  - `qrPlacement: 'both' | 'left' | 'right'` (Standard: `'both'`) – *Call: Standardmäßig auf beiden Seitenmonitoren, damit Passanten aus beiden Richtungen scannen können; pro Kanal umschaltbar.*
  - `showHandleLabel: boolean` (Standard: `true`) – zeigt `@<handle>` unter dem QR-Code.
  - `blurStrength: 'medium' | 'strong'` (Standard: `'strong'`)
  - `zoomFactor: number` (Standard: `2.2`, zulässig `1.5`–`3.5`)
- **Wiedergabe:**
  - **Monitor 2 (Mitte):** Scharfe Original-Story in `1080×1920` (`cover`, zentriert).
  - **Monitor 1 & 3 (Links & Rechts):** Dieselbe Story stark gezoomt und stark weichgezeichnet (auf der virtuellen Wandfläche inkl. Bezel-Ausschnitt berechnet, sodass Bewegung stimmig über beide Seiten fließt) und leicht abgedunkelt (~25–30 %), damit die Mitte visuell führt und ein QR-Code hohen Kontrast behält. Performance-Hinweis für den Intel Mac mini: Blur auf herunterskalierten Zwischenframes (z. B. 1/4-Auflösung) anwenden und anschließend hochskalieren – optisch weich und ein Vielfaches schneller.
  - **QR-Code-Overlay (wenn `showQr = true`):** Hochkontrastige weiße Karte mit sicherer Quiet Zone (QR-Code zeigt direkt auf `https://www.instagram.com/<handle>/`) plus optionalem `@<handle>`-Text darunter, vertikal zentriert auf den gewählten Seitenmonitoren.

### Erweiterbarkeit für künftige Varianten
Neue Darstellungsvarianten (z. B. Kanal-Branding-Rahmen, Split-Screen, Info-Tafel) werden additiv an drei Stellen ergänzt, ohne Player oder Sync-Logik anzufassen:
1. Definition + Validator in `packages/shared` (Preset-Registry)
2. `ffmpeg`-Filtergraph-Builder im `apps/worker`-Preset-Modul
3. Optionale Konfigurationsfelder in der Kanal-Karte in `apps/web`

## 7. Looping, Standbild-Dauer und Playlist-Häufigkeit

### Looping & Dauer (im Worker ins MP4 gerendert → nahtlos ohne Übergangsruckler)
- **Mindestdauer Video-Stories (`minVideoDurationSec`):** Standard **20 s** (einstellbar `5`–`120` s). Der Worker wiederholt kurze Videos ganzzahlig (`loops = Math.max(1, Math.ceil(minVideoDurationSec / sourceDauer))`, gedeckelt bei maximal `10` Wiederholungen für extrem kurze Clips). Ein 4-s-Clip läuft damit 5× (= 20 s), ein 12-s-Clip 2× (= 24 s), eine bereits 35-s-Story genau 1× (= 35 s). *(Call: Mindestdauer statt starrer Loop-Anzahl, damit lange 50-s-Stories nicht zu 2–3-Minuten-Blöcken aufblähen.)*
- **Anzeigedauer Foto-Stories (`imageDurationSec`):** Standard **12 s** (einstellbar `5`–`60` s). Gilt auch für Standbild-Fallbacks bei Musik-Stories.

### Häufigkeit zwischen regulären Beiträgen (`PlaylistBuilder`)
- **Einschub-Rhythmus (`insertEveryNBeitraege`):** Standard **1** (einstellbar `1`–`20`) → nach jedem *N*-ten regulären Beitrag aus der Warteschlange wird ein Story-Slot eingefügt.
- **Umfang pro Story-Slot (`storiesPerSlot`):** Standard **1** (einstellbar `1`–`10` oder `0` = „Alle aktiven Stories als Block“). Bei festem Wert `< Anzahl aktiver Stories` rotiert die Playlist deterministisch über alle aktiven Stories (z. B. wird die resultierende Playlist auf das kleinste gemeinsame Vielfache bzw. ausreichend lange zyklische Folge ausgebaut, sodass jede aktive Story gleich oft vorkommt).
- **Reihenfolge der Stories (Call):** Innerhalb eines Kanals chronologisch aufsteigend (`posted_at ASC`, wie auf Instagram, damit mehrteilige Stories in Erzählreihenfolge laufen); zwischen Kanälen nach stabiler Kanalreihenfolge.
- **Leere Warteschlange:** Gibt es keine regulären Beiträge, aber aktive fertige Stories, laufen die Stories in Schleife (kein Notfall-Beitrag). Gibt es weder Beiträge noch aktive Stories, greift wie bisher der Notfall-Beitrag.

## 8. Datenmodell (SQLite-Erweiterungen)

Bestehende Tabellen (`beitraege`, `assets`, `queue_eintraege`, `einstellungen`, `playlist_meta`, `player_status`, `admin_sessions`) bleiben unverändert. Drei neue Tabellen in `apps/server/src/db/schema.ts`:

```sql
instagram_channels (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,           -- lowercase ohne '@', z. B. 'design_hsbi'
  profile_url TEXT NOT NULL,             -- 'https://www.instagram.com/design_hsbi/'
  sort_order INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 0,    -- 0/1: Admin-Schalter
  preset_id TEXT NOT NULL,               -- z. B. 'sync_3x' | 'center_blur_qr'
  preset_config_json TEXT NOT NULL,
  ig_user_id TEXT,
  access_token_enc TEXT,                 -- AES-256-GCM verschlüsselt
  token_expires_at TEXT,
  token_refreshed_at TEXT,
  connection_status TEXT NOT NULL DEFAULT 'disconnected',
    -- 'disconnected' | 'connected' | 'expiring' | 'error'
  last_sync_at TEXT,
  last_sync_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)

instagram_stories (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES instagram_channels(id) ON DELETE CASCADE,
  ig_media_id TEXT NOT NULL UNIQUE,
  media_type TEXT NOT NULL,              -- 'VIDEO' | 'IMAGE'
  source_kind TEXT NOT NULL,             -- 'video' | 'image' | 'music_thumbnail_fallback'
  posted_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,              -- posted_at + 24h
  last_seen_at TEXT NOT NULL,
  local_media_path TEXT,
  mime_type TEXT,
  breite INTEGER,
  hoehe INTEGER,
  source_dauer REAL,
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'blocked' | 'expired'
  render_status TEXT NOT NULL DEFAULT 'geplant',
    -- 'geplant' | 'laeuft' | 'fertig' | 'fehler'
  render_fortschritt REAL,
  render_fehler TEXT,
  target_config_hash TEXT NOT NULL,
  rendered_config_hash TEXT,
  active_render_id TEXT,                 -- z. B. 'story_<id>_<hash8>' für Player-Playlist
  rendered_dauer REAL,
  vorschau_bild TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)

instagram_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  poll_interval_minutes INTEGER NOT NULL DEFAULT 3,
  min_video_duration_sec INTEGER NOT NULL DEFAULT 20,
  image_duration_sec INTEGER NOT NULL DEFAULT 12,
  insert_every_n_beitraege INTEGER NOT NULL DEFAULT 1,
  stories_per_slot INTEGER NOT NULL DEFAULT 1, -- 0 = alle aktiven als Block
  music_fallback_as_image INTEGER NOT NULL DEFAULT 1
)
```

**Seed beim ersten Start:** Die 4 HSBI-Kanäle (`digital_hsbi`, `design_hsbi`, `fashion_hsbi`, `photography_hsbi`) werden idempotent mit `enabled = 0`, `preset_id = 'center_blur_qr'` und Standard-QR-Config angelegt.

## 9. Schnittstellen (API & Admin-UI)

### Admin-API (Cookie-Session wie bisher)
- `GET /api/admin/instagram` – Übersicht: OAuth-Konfigurationsstatus (`configured`), Preset-Katalog, alle Kanäle (ohne Tokens, inkl. Restlaufzeit in Tagen), globale `instagram_settings`, aktive & kürzlich blockierte Stories.
- `POST /api/admin/instagram/channels` · `PATCH /api/admin/instagram/channels/:id` · `DELETE /api/admin/instagram/channels/:id` – Kanäle verwalten, `enabled` umschalten, `presetId` & `presetConfig` ändern (triggert bei Bedarf Re-Render aktiver Stories).
- `GET /api/admin/instagram/channels/:id/oauth/start` – startet Instagram-Login-OAuth mit kurzlebigem CSRF-`state` gebunden an die Admin-Session.
- `GET /api/admin/instagram/oauth/callback` – tauscht Code → Short-Lived → Long-Lived Token, prüft zugehörigen Instagram-Account, speichert Token verschlüsselt, leitet zurück ins Admin-Panel.
- `POST /api/admin/instagram/channels/:id/disconnect` – löscht Token und setzt `enabled = 0`.
- `POST /api/admin/instagram/sync` – sofortiger Sync aller aktiven & verbundenen Kanäle.
- `PATCH /api/admin/instagram/settings` – aktualisiert globale Story-Einstellungen (Änderung von Loop-/Bilddauer löst Re-Render aktiver Stories aus; Änderung von Häufigkeit erhöht Playlist-`revision`).
- `POST /api/admin/instagram/stories/:id/block` · `POST /api/admin/instagram/stories/:id/unblock` – einzelne Story sofort aus-/einblenden.
- `GET /api/admin/instagram/stories/:id/preview` – liefert Vorschaubild einer Story.

### Device-API (`requireDevice`-Token wie bisher)
- `GET /api/device/playlist` – **unveränderte Antwortstruktur** (`items`, `fallbackId`, `playNow`, `revision`, `rotations`, `fps`). `items` enthält die gemischte Folge aus regulären Beitrags-IDs und `active_render_id`s fertiger Stories (`story_<id>_<hash8>`). `wall-worker` überträgt jede ID in `items` und `playNow` als `"<id>.mp4"` in die lokale `<mediaDir>/playlist.json`.
- `POST /api/device/heartbeat` – unverändert; der Server löst `currentBeitragId` im Admin-Tab „Jetzt läuft“ sowohl für reguläre Beiträge als auch für Story-Render-IDs auf („Instagram Story · @design_hsbi“).
- `GET /api/device/render-jobs/next` – liefert priorisiert offene Story-Jobs (`jobType: 'instagram_story'`, sofort unabhängig vom Nachtfenster) vor regulären Beiträgen (`jobType: 'beitrag'`, bisheriges Format bleibt kompatibel erhalten). Ein Story-Job enthält neben `storyId`, `channelHandle`, `profileUrl`, `mediaType`, `sourceKind`, `presetId`, `presetConfig`, `targetConfigHash`, `minVideoDurationSec`, `imageDurationSec`, `bezelPx` und `fps` auch `expiresAt` (ISO-8601) für die lokale Ablaufkontrolle auf dem Mac.
- `GET /api/device/instagram/stories/:storyId/media` – streamt Original-Story (Range-fähig) an den Worker.
- `POST /api/device/instagram/render-jobs/:storyId/status` – Worker meldet `laeuft` / `fertig` (inkl. `outputId`, `configHash`, `dauer`, `vorschauBildBase64`) / `fehler`.

### Admin-UI (`apps/web`)
Neuer Tab **„Instagram Stories“** in `AdminDashboardPage.tsx`:
- **Einrichtungs-Hinweis** (nur wenn `IG_APP_ID`/`IG_APP_SECRET` noch nicht gesetzt): kurze Checkliste für Meta App, Creator-Umstellung und Tester-Rolle.
- **Kanal-Karten** (4 HSBI-Kanäle + „Kanal hinzufügen“): Aktiv-Schalter, Verbindungsstatus inkl. Token-Restlaufzeit & OAuth-Buttons, Darstellungsvariante-Dropdown, dynamische Preset-Optionen (bei `center_blur_qr`: QR-Code an/aus, Position Links/Rechts/Beide, `@handle`-Text, Blur-Stärke) mit schematischer 3-Monitor-Mini-Vorschau, letzter Sync & Fehleranzeige.
- **Aktive Stories:** Liste mit Vorschaubild, Kanal-Badge, Medientyp (inkl. Kennzeichnung bei Musik-Standbild-Fallback), Restzeit bis Ablauf, Render-Status und Knopf „Ausblenden“ / „Wieder einblenden“; darüber Knopf „Jetzt synchronisieren“.
- **Einstellungen:** Mindestdauer Video-Stories, Dauer Foto-Stories, Häufigkeit (nach jedem *N*-ten Beitrag + Stories pro Einschub), Abruf-Intervall, Musik-Fallback-Schalter.

## 10. Sicherheit und Betrieb

- **Umgebungsvariablen (`wall-server`):** `IG_APP_ID`, `IG_APP_SECRET`, `IG_TOKEN_ENCRYPTION_KEY`, `PUBLIC_BASE_URL` – alle optional beim Start, damit `wall-server` ohne Instagram-Konfiguration normal weiterläuft und im Instagram-Tab den Hinweis anzeigt.
- **Verschlüsselung:** Tokens werden per AES-256-GCM mit `IG_TOKEN_ENCRYPTION_KEY` in SQLite abgelegt; niemals im Klartext in Logs oder JSON-Responses.
- **Token-Verlängerung:** Täglicher Hintergrundjob erneuert Long-Lived-Tokens automatisch ab Alter > 24 h, sobald die Restlaufzeit < 20 Tage beträgt. Bei < 7 Tagen Restlaufzeit oder Refresh-Fehler zeigt das Admin-Panel eine Warnung.
- **Speicher & Bereinigung:** Original-Stories liegen in einem eigenen Unterordner von `MediaStorage` (`instagram/`), zählen in die bestehende Server-Speicheranzeige mit hinein und werden beim Ablauf (`expired`) automatisch gelöscht.
- **Fehlertoleranz:** Backoff bei HTTP 429 / 5xx pro Kanal; Instagram-Störungen berühren weder die reguläre Warteschlange noch die laufende Wiedergabe.
- **Worker-Betrieb & Drosselung (`wall-worker`):** Konfigurierbarer `storyRenderMode` (`immediate_throttled` als Standard | `window_only`); konservative Drosselung (`taskpolicy -b`, `nice -n 15`, begrenzte `ffmpeg`-Threads, immer nur 1 Job); lokale Ablaufkontrolle über `<mediaDir>/.story-expiry.json`; der Messversuch auf dem Mac mini 2018 (`tools/messversuch`) ist Voraussetzung vor dem unbeaufsichtigten Produktivbetrieb.

## 11. Annahmen / Calls (vom Assistenten gesetzt, bitte prüfen)

*Hinweis zur Einordnung:* Deine explizit getroffenen Entscheidungen stehen fest im Dokument (Wahl von **A1 + B1**, Darstellungsoptionen **pro Kanal**, **HTTPS vorhanden** für direkten OAuth-Callback, **Meilenstein-0-Stop-Gate** bei Ablehnung von `/stories` durch Instagram Login sowie **konservativ gedrosseltes Sofort-Rendering** wegen des noch offenen Messversuchs). Die folgenden 12 Punkte sind unsere eigenen technischen Festlegungen (Calls) zur Prüfung:

1. **Keine manuelle Freigabe-Schranke:** Neue Stories aktivierter Kanäle gehen direkt live; Not-Aus per „Ausblenden“ pro Story im Admin.
2. **Looping per Mindestdauer statt starrer Wiederholungszahl:** Kurze Video-Stories loopen bis mind. 20 s (konfigurierbar, max. 10×), lange Stories laufen 1× durch; Foto-Stories stehen standardmäßig 12 s.
3. **Häufigkeit als Playlist-Interleaving:** Standardmäßig nach jedem regulären Beitrag 1 aktive Story im Round-Robin-Wechsel (im Admin einstellbar: *N* Beiträge + 1..10 oder alle Stories als Block); bei leerer regulärer Queue laufen die aktiven Stories in Schleife.
4. **QR-Code standardmäßig auf beiden Seitenmonitoren:** In `center_blur_qr` auf Monitor 1 und 3 mit `@handle`-Label auf weißer Kontrastkarte (pro Kanal auf links/rechts/beide oder aus umstellbar).
5. **Musik-Stories als Standbild-Fallback:** Fehlt `media_url` wegen lizenzierter Instagram-Musik, wird standardmäßig `thumbnail_url` als Foto-Story ausgespielt (im Admin abschaltbar).
6. **Abruf-Intervall 3 Minuten + Sofort-Sync-Knopf:** Schnell genug für den Alltag, weit unter Metas Rate-Limits.
7. **Story-Reihenfolge:** Pro Kanal chronologisch aufsteigend (`posted_at ASC`, wie auf Instagram), über Kanäle hinweg nach stabiler Kanalreihenfolge.
8. **Kein Archiv-Export:** Stories sind flüchtig und werden nach Ablauf automatisch gelöscht.
9. **Minimaler Fix in `Playlist.swift` statt Server-Workaround:** Nur `Playlist.apply()` (+ Unit-Tests) wird positionsstabil angepasst, damit Story-Revisionen die Rotation nicht auf Index 0 zurückwerfen; `PlaybackEngine`, `FrameSlicer` und `NDISink` bleiben komplett unverändert.
10. **Plan-3-Dateivertrag auf dem Mac (`wall-worker` ↔ `wall-player`):** `wall-worker` ist einziger Server-Client, pollt `/api/device/playlist` und schreibt `<mediaDir>/<id>.mp4` sowie `<mediaDir>/playlist.json` atomar (`id` → `"<id>.mp4"` einheitlich für Beiträge und Stories).
11. **Kein Abbruch laufender Render-Jobs (non-preemptive):** Story-Jobs haben höchste Priorität beim nächsten Job-Pick, brechen aber keinen laufenden Render-Job ab.
12. **Lokale Offline-Ablauf-Durchsetzung auf dem Mac:** `wall-worker` speichert `expiresAt` pro Story lokal in `<mediaDir>/.story-expiry.json` und entfernt abgelaufene Stories auch bei Serverausfall innerhalb einer Minute aus `playlist.json`.

## 12. Dem Builder überlassen

- Konkrete QR-Code- und Bild-Bibliothek im Worker (`qrcode`, `sharp` oder `ffmpeg`-Overlay) sowie exakte Typografie/Abstände der QR-Karte, solange sie aus typischem Flur-Abstand zuverlässig scanbar ist.
- Exakte `ffmpeg`-Filter- und Drosselungs-Parameter (`-threads`, `taskpolicy`/`nice`-Feintuning, Downscale-Faktor, Blur-Sigma, Abdunklung, Bitrate) innerhalb der konservativen Drosselung als Standard, solange die Renderzeit auf dem Mac mini 2018 kurz bleibt und die laufende Wiedergabe nicht gestört wird.
- Konkrete HTTP-Client-, Retry- und Backoff-Implementierung im `InstagramStoryProvider`.
- Konkrete Gestaltung der UI-Komponenten im Stil von `apps/web/src/styles.css`.
- Aufteilung in Umsetzungspläne (insbesondere ob das `apps/worker`-Grundgerüst aus Plan 3 als vorgeschalteter Teilplan oder gemeinsam mit den Instagram-Story-Modulen geschnitten wird – der `wall-worker` ↔ `wall-player`-Dateivertrag ist in Abschnitt 5 verbindlich festgelegt; den Planschnitt klärt `writing-plans`).
