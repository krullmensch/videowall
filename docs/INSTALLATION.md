# Installations- und Betriebshandbuch Videowand

Dieses Handbuch beschreibt Schritt für Schritt, wie die Videowand eingerichtet und betrieben wird: vom Server über den Mac mini bis zur Kalibrierung und zur Fehlersuche. Einen Überblick über das Projekt gibt die [README im Projektwurzelverzeichnis](../README.md).

## Inhalt

1. [Systemübersicht & Voraussetzungen](#1-systemübersicht--voraussetzungen)
2. [Server einrichten (`wall-server`)](#2-server-einrichten-wall-server)
3. [Mac mini einrichten (`wall-player`, `wall-worker` & `Videowand.app`)](#3-mac-mini-einrichten-wall-player-wall-worker--videowandapp)
4. [NDI SDK, Kiosk-Dauerbetrieb & Kalibrierung](#4-ndi-sdk-kiosk-dauerbetrieb--kalibrierung)
5. [Pfade, LaunchAgents & Logs (Referenz)](#5-pfade-launchagents--logs-referenz)
6. [Go-Live-Checkliste](#6-go-live-checkliste)
7. [Fehlerbehebung](#7-fehlerbehebung)

---

## 1. Systemübersicht & Voraussetzungen

Die Videowand besteht aus zwei Rechnern, die über HTTPS miteinander sprechen:

| Rolle | Software | Aufgabe |
|---|---|---|
| **Server** (Docker-Host) | Container `wall-server` | Web-App (Einreichung, Status-Link, `/admin`), API, tus-Uploads, SQLite-Datenbank, Archiv-Export, optional Instagram-Anbindung |
| **Mac mini** (an der Wand) | `wall-worker`, `wall-player`, `Videowand.app` | Der Worker holt Playlist und Render-Jobs vom Server und rendert mit `ffmpeg`. Der Player gibt das Bild als drei NDI-Streams `WALL-1..3` aus. Die App installiert, überwacht und konfiguriert beides. |
| **Netzwerk / Monitore** | NDI-Empfänger (z. B. BirdDog) | Empfangen `WALL-1..3` und geben sie auf den drei Hochformat-Monitoren aus |

Der Mac mini authentifiziert sich beim Server mit einem gemeinsamen Geheimnis, dem **`DEVICE_TOKEN`**. Der Wert in der Server-`.env` und das „Geräte-Token“ auf dem Mac müssen übereinstimmen.

### Voraussetzungen Server

- Linux-Host (oder anderer Docker-Host) mit **Docker** und **Docker Compose**
- Ein Reverse Proxy mit TLS (z. B. Caddy oder nginx), wenn der Server aus dem Internet oder Hochschulnetz erreichbar sein soll
- Für Instagram Stories zwingend eine öffentliche **HTTPS**-Adresse

Das Image basiert auf `node:20-bookworm-slim` und bringt `ffmpeg`/`ffprobe` bereits mit. Auf dem Host selbst muss weder Node noch ffmpeg installiert sein.

### Voraussetzungen Mac mini

- **Mac mini 2018 (Intel)** oder **Apple Silicon**, **macOS 14 oder neuer**
- **Xcode Command Line Tools** (ein vollständiges Xcode ist nicht nötig)
- **Node.js (≥ 20), `pnpm`, `ffmpeg`, `ffprobe`**: Auf Apple Silicon installiert bzw. aktualisiert der Installer diese über **Homebrew** (Homebrew selbst installiert die App nicht, sie zeigt bei Fehlen den Befehl an). Auf **Intel-Macs** lässt sich Homebrew nicht mehr installieren: die vier Werkzeuge vorher von Hand installieren (Node.js als `.pkg` von nodejs.org, `sudo npm install -g pnpm`, statisches Intel-`ffmpeg` und `ffprobe` nach `/usr/local/bin`). Sind sie vorhanden, verlangt der Installer kein Homebrew.
- Optional, aber für den Echtbetrieb nötig: **NDI SDK for Apple** (siehe [Abschnitt 4](#4-ndi-sdk-kiosk-dauerbetrieb--kalibrierung))
- Ein Benutzerkonto mit **automatischer Anmeldung**, denn Player und Worker laufen als LaunchAgents in der Benutzersitzung

### Voraussetzungen Netzwerk

- Der Mac mini muss den Server per HTTP(S) erreichen (Server-URL).
- Mac mini und NDI-Empfänger (z. B. BirdDog) müssen sich im selben NDI-fähigen Netz sehen, damit `WALL-1..3` gefunden werden.

---

## 2. Server einrichten (`wall-server`)

### 2.1 Repository holen und `.env` anlegen

```bash
git clone https://github.com/krullmensch/videowall.git
cd videowall/deploy/server
cp .env.example .env
```

Danach `.env` bearbeiten. Die wichtigsten Variablen:

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `ADMIN_PASSWORD` | ja | Passwort für `/admin`. **Wird nur beim allerersten Start übernommen** (siehe Hinweis unten). |
| `DEVICE_TOKEN` | ja | Geheimes Token für den Mac mini (`/api/device/*`). Erzeugen mit `openssl rand -hex 32`. |
| `HOST_PORT` | nein | Host-Port, der auf Container-Port 3000 zeigt (Standard `3000`) |
| `HOST` | nein | Bind-Adresse des Servers im Container (Standard `0.0.0.0`). Muss in der Regel nicht geändert werden. |
| `TZ` | nein | Zeitzone, Standard `Europe/Berlin`; bestimmt den Tageswechsel der Abspielzeiträume (Mitternacht in dieser Zeitzone) und wirkt auf Renderfenster und Logs |
| `TRUST_PROXY` | hinter Proxy | Adresse des Reverse Proxys (IP, CIDR oder eines der Schlüsselwörter `loopback`, `linklocal`, `uniquelocal`), dessen `X-Forwarded-For` der Server für die Anmeldesperre im Admin-Bereich glaubt. Standard: aus. `true` vermeiden, Hop-Anzahlen wie `1` brechen den Serverstart ab (siehe 2.3) |
| `ARCHIVE_HOST_DIR` | nein | Host-Ordner (lokal oder NAS-Mount), der im Container unter `/archive` liegt; Standard `./archive` |
| `FILEBROWSER_INDEX_URL`, `FILEBROWSER_INDEX_TOKEN` | nein | Optionaler Webhook, der nach einem Archiv-Export ein Reindexieren anstößt |
| `PUBLIC_BASE_URL`, `IG_APP_ID`, `IG_APP_SECRET`, `IG_TOKEN_ENCRYPTION_KEY` | nur Instagram | Für die Meta API **gemeinsam** setzen; eine Teilkonfiguration bricht den Serverstart ab. Nur `IG_TOKEN_ENCRYPTION_KEY` allein ist erlaubt und schaltet den Dummy-Account-Modus frei (siehe 2.4) |
| `IG_CONFIG_ID` | nein | Schaltet die Instagram-Anbindung auf Meta **Unified Login** um (siehe 2.4) |

Ein Token erzeugen:

```bash
openssl rand -hex 32
```

> **Wichtig – `ADMIN_PASSWORD` gilt nur beim Erststart.** Der Server legt das Passwort beim ersten Start gehasht in der Datenbank an (`INSERT OR IGNORE`). Bleibt `ADMIN_PASSWORD=change-me` aus `.env.example` unverändert, wird genau `change-me` beim ersten Start übernommen. Wird `ADMIN_PASSWORD` später in der `.env` geändert, hat das bei einer bestehenden Datenbank **keine Wirkung**; eine Oberfläche oder API zum Ändern des Passworts gibt es derzeit nicht. Das Passwort also vor dem ersten Start sorgfältig wählen.
>
> Der `DEVICE_TOKEN` wird dagegen nicht gespeichert, sondern bei jeder Anfrage mit dem aktuellen Wert aus der Umgebung verglichen. Ein neuer Token wirkt, sobald der Container mit `docker compose up -d` neu erzeugt wurde (ein bloßes `docker compose restart` liest die `.env` nicht neu ein); danach muss er auch auf dem Mac mini eingetragen werden.

### 2.2 Archivordner vorbereiten und starten

Der Container läuft als Benutzer `node` (UID/GID 1000). Der Archivordner muss für diesen Benutzer beschreibbar sein, sonst schlägt der Archiv-Export fehl:

```bash
mkdir -p archive && sudo chown 1000:1000 archive   # ohne sudo, falls bereits root oder UID 1000
docker compose up -d --build
curl http://localhost:3000/api/health   # erwartet: {"ok":true}
```

Die Web-App ist danach unter `http://<server>:3000/` erreichbar, der Admin-Bereich unter `/admin`. Der Container hat einen eingebauten Healthcheck auf `/api/health`.

### 2.3 Reverse Proxy (TLS)

Für den Betrieb im Netz gehört ein Reverse Proxy mit TLS vor den Container. Dabei sind vier Punkte wichtig:

- **Upload-Größe:** Eine einzelne Datei darf bis zu **4 GB** groß sein. Das Request-Body-Limit des Proxys für den Upload-Pfad `/api/uploads` muss also mindestens 4 GB betragen oder abgeschaltet sein. tus überträgt in Teilstücken, große Limits schaden trotzdem nicht.
- **Weitergeleitete Header:** Der tus-Upload-Server wertet `X-Forwarded-Proto` und `X-Forwarded-Host` aus, um korrekte Upload-URLs zu erzeugen. Der Proxy muss diese Header setzen; `X-Forwarded-For` sollte wie üblich ebenfalls weitergegeben werden.
- **Client-IP für die Anmeldesperre:** Nach 10 Fehlversuchen innerhalb von 15 Minuten sperrt der Server die IP-Adresse für den Admin-Login (HTTP 429). Ohne `TRUST_PROXY` teilen sich hinter dem Proxy alle Personen eine IP, und die Fehlversuche einer Person sperren alle aus. Welche Adresse einzutragen ist, steht in [deploy/server/README.md](../deploy/server/README.md#trust_proxy). Ohne festes Subnetz in der `docker-compose.yml` kann sich das Gateway der Docker-Bridge nach `docker compose down`/`up` ändern; dann `TRUST_PROXY` erneut prüfen oder das Subnetz festlegen (siehe dort).
- **HTTPS für Instagram:** `PUBLIC_BASE_URL` muss eine öffentliche `https://`-Adresse sein, unter der der Proxy erreichbar ist.

### 2.4 Optional: Instagram Stories

Im Admin-Tab **Instagram Stories** lässt sich zwischen zwei Anbindungen umschalten. Ohne Instagram-Variablen läuft der Server normal, der Tab zeigt dann nur einen Einrichtungshinweis.

- **Meta API (Offiziell):** braucht alle vier Variablen, jeder Kanal wird per OAuth verbunden.
- **Dummy-Account (Session-Cookie):** braucht nur `IG_TOKEN_ENCRYPTION_KEY`. Im Admin-Bereich wird der `sessionid`-Cookie eines eigens dafür angelegten Instagram-Kontos gespeichert (verschlüsselt, nie wieder angezeigt). Das ist keine offizielle Schnittstelle: Instagram kann die Session jederzeit sperren oder eine Bestätigung verlangen. Dann hält der Abruf an, bis ein neuer Cookie gespeichert ist; geladene Stories laufen bis zu ihrem Ablauf weiter. Empfohlen ist ein Abruf-Intervall von mindestens 10 Minuten.

Für die Meta API gilt:

- In der Meta-App muss als OAuth-Redirect-URI `<PUBLIC_BASE_URL>/api/admin/instagram/oauth/callback` hinterlegt sein.
- `IG_TOKEN_ENCRYPTION_KEY` ist ein 32-Byte-Schlüssel (64 Hex-Zeichen, z. B. `openssl rand -hex 32`). Die Tokens werden damit per AES-256-GCM verschlüsselt. **Nach dem Setzen nicht mehr ändern**, sonst müssen alle Kanäle neu verbunden werden.
- **Ohne `IG_CONFIG_ID`** nutzt der Server das klassische *Instagram API with Instagram Login* (`api.instagram.com` / `graph.instagram.com`).
- **Mit `IG_CONFIG_ID`** nutzt der Server Meta **Unified Login** (Autorisierung über `facebook.com/dialog/oauth`, API über `graph.facebook.com`).

Weitere Hintergründe zum Stories-Endpunkt: [tools/instagram/README.md](../tools/instagram/README.md).

### 2.5 Updates

> **Wichtig – Reihenfolge:** Den Worker auf dem Mac mini **vor** dem Server oder zusammen mit ihm aktualisieren. Der Server meldet alle aktiven Beiträge, die heute nicht laufen (Von-Datum in der Zukunft oder Bis-Datum abgelaufen), getrennt als `keepMediaIds`. Ein älterer Worker kennt dieses Feld nicht und löscht ihre fertigen Videos, sobald die Dateien älter als die Schonfrist von 10 Minuten sind.

Den Worker aktualisiert `Videowand.app` unter *Installation / Update* (mit aktivem „git pull“) oder von Hand `deploy/mac/install-worker.sh`. Danach der Server:

```bash
git pull
cd deploy/server
docker compose up -d --build
```

Die Docker-Volumes bleiben erhalten, das Datenbankschema wird beim Start automatisch migriert.

#### Früheres Update: Laufzeitbalken und Live-Vorschau

Dieser Abschnitt betrifft nur Installationen, die noch aus der Zeit vor Laufzeitbalken und Live-Vorschau stammen. Beide Funktionen brauchen alle vier Teile: Worker, Player, Mac-App und Server. Die damals empfohlene Reihenfolge mit dem Server zuerst gilt nicht mehr; auch hier kommt der Mac mini vor dem Server oder zusammen mit ihm an die Reihe.

1. **Worker**, **Player** und **Mac-App** auf dem Mac mini: In `Videowand.app` unter *Installation / Update* mit aktivem „git pull“ den Installer durchlaufen lassen und danach „App jetzt neu starten“ wählen. Er erneuert alle drei in einem Durchgang. Von Hand zuerst `deploy/mac/install-worker.sh`, dann `deploy/mac/install-player.sh`, dann die App über den Installer.
2. **Server:** vorher sichern (Abschnitt 2.6), dann wie oben aktualisieren.

Solange Worker oder Player noch alt sind, zeigt die Admin-Vorschau das Standbild. Fehlt der Schlüssel `laufzeitbalken` in der `playlist.json`, ist der Balken an.

Nach dem Update prüfen:

- Admin → *Einstellungen*: Der Schalter „Laufzeitbalken“ wirkt auf Wand und Vorschau.
- Admin → *Übersicht*: Spätestens nach etwa einer Minute läuft die Vorschau als Video (der Worker lädt dafür kleine Kopien hoch).
- Nur an der echten Wand prüfbar: ob die 5 px hohe Leiste am Displayrand sichtbar ist (Overscan) und ob das Bild über NDI stabil bleibt.

### 2.6 Backup & Wiederherstellung

Die Daten liegen in den Volumes `wall-db` (SQLite) und `wall-media` (Uploads, Vorschauen, Instagram-Medien). Compose stellt den Projektnamen voran, meist `server_` (prüfen mit `docker volume ls`). Das Backup-Kommando und die Wiederherstellung stehen in [deploy/server/README.md](../deploy/server/README.md#backup). Der Archivordner (`ARCHIVE_HOST_DIR`) ist ein normaler Host-Ordner und wird davon **nicht** erfasst; er muss separat gesichert werden.

---

## 3. Mac mini einrichten (`wall-player`, `wall-worker` & `Videowand.app`)

Alle Wege installieren dasselbe: `wall-player` und `wall-worker` landen **ohne `sudo`** in `~/Library/Application Support/videowand/bin/`, beide erhalten einen eigenen LaunchAgent, und die Kontroll-App liegt unter `~/Applications/Videowand.app`.

> **Tipp vorab – NDI SDK for Apple zuerst installieren:** Wenn die Videowand direkt mit echter NDI-Ausgabe starten soll, das [NDI SDK for Apple](#41-ndi-sdk-for-apple) vor dem ersten Installer-Lauf nach `/Library/NDI SDK for Apple` installieren. Fehlt das SDK bei Schritt 5, läuft der Player zunächst im `NullSink`-Testmodus (`sinkKind: null`) und muss nach der SDK-Installation neu gebaut werden.

### Weg A (empfohlen): `Install Videowand.command` per Doppelklick

1. Repository auf den Mac mini kopieren oder klonen.
2. Im Finder **`Install Videowand.command`** doppelklicken.
3. Fehlen die **Xcode Command Line Tools**, stößt das Skript deren Installation an (`xcode-select --install`) und beendet sich mit einer kurzen Anleitung. Nach Abschluss der Installation das Skript erneut doppelklicken.
4. Das Skript baut `~/Applications/Videowand.app`, sofern sie fehlt oder nicht zum aktuellen Git-Stand passt, und startet sie. Läuft noch eine ältere Instanz, wird sie höflich zum Beenden aufgefordert.
5. In der App führt der Bereich **Installation / Update** durch die Einrichtung.

#### Die Felder im Installer

| Feld | Bedeutung |
|---|---|
| **Vorher „git pull“ im Repo ausführen** | Holt vor dem Update den neuesten Stand (`git pull --ff-only`). Bei lokalen Änderungen im Repo wird der Schritt mit einer Warnung übersprungen. |
| **Server-URL** | Adresse des Servers, z. B. `https://wall.example.org` |
| **Geräte-Token** | Muss exakt dem **`DEVICE_TOKEN`** aus der Server-`.env` entsprechen |
| **Medienordner** | Ablage für Playlist und gerenderte Videos, Standard `~/WallMedia`. Muss ein absoluter Pfad sein (`/…`, `~` oder `~/…`). |
| **Encoder** | `VideoToolbox` (Hardware, `h264_videotoolbox`, Standard) oder `libx264` (Software) |
| **Monitor-Drehung** | Für jeden der drei Monitore `CW` (im Uhrzeigersinn) oder `CCW` (gegen den Uhrzeigersinn) |
| **Verbindung testen** | Prüft Server-URL und Token sofort. HTTP 200 bestätigt die Verbindung, HTTP 401 weist auf ein falsches Token hin. |

Die **Bildrate (FPS, 1–60)** des Players ist kein Feld im Installer, sondern steht im Bereich **Einstellungen** der App (siehe [4.4](#44-alltag-mit-videowandapp)).

#### Die sieben Installationsschritte

Der Installer arbeitet sieben Schritte nacheinander ab und hält beim ersten Fehler an. Mit **„Schritt wiederholen“** oder **„Ab hier fortsetzen“** geht es nach der Behebung weiter.

1. **System & Voraussetzungen prüfen** – macOS ≥ 14, Command Line Tools, Homebrew, Node.js ≥ 20 (bei Bedarf `brew upgrade node`), `pnpm`, `ffmpeg`/`ffprobe`. Fehlt das NDI SDK, gibt es nur eine Warnung (NullSink-Testmodus).
2. **Server-Verbindung & Geräte-Konfiguration** – schreibt `worker.env` (Rechte `600`) und die Player-`config.json`, testet die Verbindung.
3. **Abhängigkeiten installieren** – installiert gezielt nur die Worker-Abhängigkeiten: `pnpm --dir <repo> --filter @videowand/worker... --filter '{.}' install --frozen-lockfile`. Das umgeht das native Server-Modul `better-sqlite3`, das auf dem Mac nicht gebraucht wird.
4. **wall-worker bauen & bereitstellen** – baut Worker und Shared-Paket, stellt es nach `~/Library/Application Support/wall-worker/app/` bereit und prüft bzw. baut das native Modul `sharp` neu.
5. **wall-player bauen & installieren** – `swift build -c release` (mit NDI, falls das SDK gefunden wurde).
6. **Hintergrunddienste & Kontroll-App** – lädt die LaunchAgents. Der Worker wird nur gestartet, wenn Server-URL und Token gesetzt sind. Alte Installationen unter `/usr/local/bin/wall-*` werden entfernt oder es wird der passende `sudo rm -f …`-Befehl angezeigt. Optional wird der Menubar-Autostart eingerichtet.
7. **Funktionsprüfung & Mac-Check** – wartet bis zu 10 s auf frische Statusdateien beider Dienste, meldet, ob der Player mit NDI (`sinkKind: ndi`) oder im Testmodus (`null`) läuft, und prüft die Energieeinstellungen.

### Weg B: Leerer Mac mini mit `bootstrap.sh`

Für einen frisch aufgesetzten Mac, auf dem das Repo noch nicht liegt:

```bash
curl -fsSL https://raw.githubusercontent.com/krullmensch/videowall/main/deploy/mac/bootstrap.sh | bash
```

Das Skript benötigt die Command Line Tools und `git`. Es klont das Repository nach `~/Videowand` (bzw. aktualisiert es mit `git pull --ff-only`), baut die App und öffnet sie. Anpassbar über:

- `VIDEOWAND_DIR` oder `--dir <PFAD>` – Zielordner (Standard `~/Videowand`)
- `VIDEOWAND_REPO_URL` – Quelle (Standard `https://github.com/krullmensch/videowall.git`)

> Dieser Weg funktioniert nur, wenn das Repository vom Mac mini aus ohne Anmeldung erreichbar ist. Bei einem privaten Repository stattdessen Weg A nutzen oder `VIDEOWAND_REPO_URL` auf eine erreichbare Quelle setzen.

Danach geht es in der App weiter wie bei Weg A.

### Weg C: Headless / per SSH mit `install-mac.sh`

`deploy/mac/install-mac.sh` ist ein dünner Wrapper um `VideowandApp --cli`. Die App kennt drei Startmodi: ohne Flag öffnet sich das Fenster, `--menubar` startet sie in der Menüleiste, `--cli` läuft ohne Oberfläche im Terminal (der Wrapper setzt `--cli` selbst). `--cli` und `--menubar` zusammen sind unzulässig (Exit-Code `64`). Er baut die App bei Bedarf selbst und gibt den Exit-Code der CLI unverändert zurück. Das Token sollte per Umgebungsvariable `WALL_DEVICE_TOKEN` übergeben werden, weil Kommandozeilenargumente über `ps` für andere Benutzer sichtbar sind:

```bash
WALL_DEVICE_TOKEN='<DEVICE_TOKEN>' deploy/mac/install-mac.sh \
  --server-url https://wall.example.org --non-interactive
```

Verfügbare Optionen (Werte als `--flag wert` oder `--flag=wert`):

| Option | Bedeutung |
|---|---|
| `--repo <pfad>` | Pfad zum Repository; wird gespeichert. Der Wrapper setzt ihn automatisch. |
| `--server-url <URL>` | Server-URL (alternativ Umgebungsvariable `WALL_SERVER_URL`) |
| `--device-token <TOKEN>` | Geräte-Token (besser: `WALL_DEVICE_TOKEN`) |
| `--media-dir <pfad>` | Medienordner |
| `--bin-dir <pfad>` | Zielordner für `wall-player`/`wall-worker` |
| `--skip-connection-test` | Verbindungstest auslassen |
| `--require-ndi` | Fehlendes NDI SDK als Fehler werten |
| `--non-interactive` | Nie nachfragen |
| `--verbose` | Ausführliche Ausgabe |
| `-h`, `--help` | Hilfe anzeigen |

Flags haben Vorrang vor Umgebungsvariablen. Fehlen URL oder Token, fragt die CLI nur in einem interaktiven Terminal nach (das Token verdeckt). Mit `--non-interactive` oder ohne Terminal wird der Worker zwar installiert, aber nicht gestartet. Encoder und Monitor-Drehung haben keine eigenen Flags; bereits gespeicherte Werte bleiben bei Updates erhalten.

| Exit-Code | Bedeutung |
|---|---|
| `0` | Erfolg (auch mit Warnungen, z. B. ohne NDI SDK) |
| `1` | Technischer Fehler (Details in `~/Library/Logs/wall-installer.log`), Repo-Ordner nicht gefunden oder Command Line Tools fehlen (`install-mac.sh`) |
| `2` | Manuelle Voraussetzung fehlt: Homebrew, oder mit `--require-ndi` das NDI SDK |
| `64` | Ungültige Argumente oder kein Repo-Pfad bekannt (dann einmalig mit `--repo <pfad>` aufrufen) |

### Entwickler-Einzelskripte

Für Entwicklung und Fehlersuche lassen sich die Komponenten einzeln bauen und installieren:

```bash
deploy/mac/install-player.sh   # nur wall-player
deploy/mac/install-worker.sh   # nur wall-worker
```

Beide installieren standardmäßig nach `~/Library/Application Support/videowand/bin/` und benötigen dafür kein `sudo`. Mit `--bin-dir <PFAD>` lässt sich ein anderer Zielordner wählen; nur wenn dieser nicht beschreibbar ist, wird `sudo` verwendet. Die Skripte durchlaufen nicht den vollständigen Ablauf der Kontroll-App. `install-worker.sh` lädt den Worker-LaunchAgent nur, wenn in `worker.env` echte Werte statt der Platzhalter stehen.

### Simulation auf einem Entwickler-Mac

Ein MacBook kann die spätere Wand vertreten, um den ganzen Ablauf (Upload, Freigabe, Rendern, Wiedergabe, Status, Live-Vorschau) gegen den echten Server zu testen, ohne NDI SDK, Empfänger oder Mac mini.

1. Wie oben installieren (NDI SDK ist nicht nötig).
2. In `~/Library/Application Support/wall-player/config.json` den Schlüssel `"simulation": true` ergänzen.
3. Player neu starten: `launchctl kickstart -k gui/$(id -u)/de.hochschule.wall-player`

Der Player zeigt dann die drei Ausgänge im Fenster „Videowand – Simulation (kein NDI)“ und sendet kein NDI. Schließen blendet das Fenster nur aus, ein Klick aufs Dock-Symbol holt es zurück. Admin und `Videowand.app` zeigen „NDI aktiv (Simulation)“. Ein erneuter Installer-Lauf behält den Schlüssel.

- **Nur ein Mac darf gleichzeitig das Geräte-Token des Servers benutzen.** Der Server unterscheidet Macs nicht, Render-Jobs und Status würden sich in die Quere kommen. Vor der Inbetriebnahme des Mac mini die Dienste auf dem Entwickler-Mac stoppen.
- Auf dem echten Mac mini muss die Simulation aus sein (`"simulation"` entfernen oder auf `false`).

---

## 4. NDI SDK, Kiosk-Dauerbetrieb & Kalibrierung

### 4.1 NDI SDK for Apple

Der Player sucht das SDK unter **`/Library/NDI SDK for Apple`** (mit `include/Processing.NDI.Lib.h` und `lib/macOS/libndi.dylib`; Download auf ndi.video). Liegt es woanders, kann beim Bauen `NDI_SDK_DIR=<SDK-Wurzel>` gesetzt werden.

Fehlt das SDK, baut der Player trotzdem, verwirft aber alle Frames (**`NullSink`**). Die App zeigt das als „NullSink-Testmodus“, in `.player-status.json` steht `"sinkKind": "null"`. Nach der Installation des SDK den Installer erneut ausführen, damit der Player mit NDI neu gebaut wird (`"sinkKind": "ndi"`).

### 4.2 Kiosk-Dauerbetrieb

Damit die Wand nach Stromausfall oder Neustart ohne Eingriff wieder läuft:

- **Automatische Anmeldung** für den Player-Benutzer aktivieren (die LaunchAgents laufen in der Benutzersitzung).
- **Bildschirmschoner ausschalten.**
- **Ruhezustand verhindern**, in den Energieeinstellungen und zusätzlich per Terminal:

  ```bash
  sudo pmset -a sleep 0 displaysleep 0 disksleep 0
  ```

Schritt 7 des Installers und die Statusseite der App prüfen die `pmset`-Werte und schlagen bei Bedarf genau diesen Befehl vor. Auto-Login und Bildschirmschoner werden nur als Hinweis erwähnt, nicht geprüft.

### 4.3 Kalibrierung

- **Drehrichtung & Bildrate:** Im Admin-Bereich unter **Einstellungen → Drehrichtung je Monitor** wird für jeden Monitor `CW` oder `CCW` gewählt; die Bildrate lässt sich dort im Bereich **15–60 FPS** einstellen. Der Worker übernimmt diese Werte vom Server in die `playlist.json`; dort haben sie beim Player Vorrang vor Drehung und FPS (`1–60`) aus der lokalen `config.json`, die in der App bzw. im Installer eingestellt werden.
- **Testbild:** Das Panel **Kalibrierung & Steg-Testbild** schaltet ein Testbild auf die Wand. Solange es aktiv ist, zeigt „Jetzt läuft“ den Hinweis „Kalibrierungs-Testbild ist aktuell auf der Videowand aktiv“ mit einem Knopf zum Beenden.
- **Stegbreite `bezelPx`:** Für die Stegbreite zwischen den Monitoren gibt es **noch kein Eingabefeld** in `/admin`. Sie wird über die Admin-API `PATCH /api/admin/einstellungen` gesetzt (Feld `bezelPx`, ganze Zahl `0–500`, Standard `99`). Die Anfrage braucht eine gültige Admin-Sitzung (`wall_admin_session`-Cookie aus `POST /api/admin/login`):

  ```bash
  curl -fsS -c /tmp/wall-cookie.txt -X POST -H "Content-Type: application/json" \
    -d '{"password":"<ADMIN_PASSWORD>"}' https://wall.example.org/api/admin/login
  curl -fsS -b /tmp/wall-cookie.txt -X PATCH -H "Content-Type: application/json" \
    -d '{"bezelPx":99}' https://wall.example.org/api/admin/einstellungen
  rm -f /tmp/wall-cookie.txt
  ```

  Eine Änderung von `bezelPx` oder der Bildrate plant alle freigegebenen Beiträge neu und rendert sie neu.
- **Renderfenster:** Standardmäßig ist es **aus**, freigegebene Beiträge werden sofort nacheinander gerendert. In `/admin` unter den Einstellungen lässt es sich einschalten (API-Feld `renderFensterAktiv`, `true`/`false`). Dann rendert der Mac Beiträge nur zwischen `renderFensterStart` und `renderFensterEnde` (Standard 01:00–06:00, Zeitzone des Servers); „Sofort rendern“ und Instagram-Stories warten nicht darauf. Die Zeiten bleiben gespeichert, solange das Fenster aus ist. Nach einem Update steht der Schalter auch bei bestehenden Installationen auf aus. `WALL_RENDER_WINDOW_START`/`_END` in der `worker.env` gelten nur für Stories mit `WALL_STORY_RENDER_MODE=window_only` und nur bei eingeschaltetem Renderfenster.

### 4.4 Alltag mit `Videowand.app`

Die App „Videowand Mac-Kontrolle“ hat vier Bereiche:

- **Status** – Karten für Player und Worker (Neu starten / Stoppen, beim Worker zusätzlich „Verbindung testen“), Live-Vorschau des Wandbilds, Playlist-Stand, Speicherplatz und Kiosk-Check.
- **Installation / Update** – der oben beschriebene Installer, auch für spätere Updates.
- **Logs** – Ansicht *Kompakt* oder *Detail*, Filter nach Installer/Player/Worker, Suche und **„Diagnose kopieren“**.
- **Einstellungen** – Server-URL, Geräte-Token, Medienordner, Encoder, Monitor-Drehung, **FPS (1–60)**, Repo-Pfad sowie die Optionen „Beim Fensterschließen in Menubar bleiben“ (Standard an) und „Bei Mac-Login in Menubar starten“.

**Fenster und Menubar:** Mit `⌘M` („In Menubar“) oder durch Schließen des Fensters wechselt die App in die Menüleiste. Das Symbol zeigt drei Monitore und eine farbige Statusmarke. Das Popover bietet „Player neu starten“, „Worker neu starten“, „Logs ansehen“ und „Kontroll-Fenster öffnen“. Wird die Kontroll-App beendet, laufen Player und Worker weiter.

**Autostart:** Die Option „Bei Mac-Login in Menubar starten“ legt den LaunchAgent `de.hochschule.wall-control` an, der die App mit `--menubar` startet.

**Updates:** Im Bereich *Installation / Update* mit aktivem „git pull“ den Installer erneut durchlaufen lassen. Wurde dabei die Kontroll-App selbst neu gebaut, erscheint das Banner „Neue Version der Kontroll-App installiert“ mit dem Knopf **„App jetzt neu starten“**.

---

## 5. Pfade, LaunchAgents & Logs (Referenz)

### Pfade

| Pfad | Inhalt |
|---|---|
| `~/Library/Application Support/videowand/bin/` | `wall-player`, `wall-worker` (Standard, ohne `sudo`; änderbar mit `--bin-dir`) |
| `~/Applications/Videowand.app` | Kontroll-App (`Contents/Resources/.built-commit` merkt sich den gebauten Git-Stand) |
| `~/Library/Application Support/videowand/control-settings.json` | Einstellungen der App (Repo-Pfad, Menubar-Optionen) |
| `~/Library/Application Support/wall-player/config.json` | Player-Konfiguration (siehe [player/README.md](../player/README.md#konfiguration)) |
| `~/Library/Application Support/wall-worker/worker.env` | Worker-Konfiguration inkl. Token, Rechte **`600`** (`chmod 600`) |
| `~/Library/Application Support/wall-worker/app/` | Bereitgestellter Worker-Code |
| `~/WallMedia/` | `playlist.json`, gerenderte Videos, `.player-status.json`, `.player-preview.jpg`, `.worker-status.json` |

Die `worker.env` enthält das Geräte-Token im Klartext und darf nur für den eigenen Benutzer lesbar sein. Wer sie von Hand anlegt oder kopiert, setzt die Rechte mit:

```bash
chmod 600 ~/Library/Application\ Support/wall-worker/worker.env
```

### LaunchAgents

| Label | Datei | Zweck |
|---|---|---|
| `de.hochschule.wall-player` | `~/Library/LaunchAgents/de.hochschule.wall-player.plist` | Player, `RunAtLoad` + `KeepAlive` |
| `de.hochschule.wall-worker` | `~/Library/LaunchAgents/de.hochschule.wall-worker.plist` | Worker, `RunAtLoad` + `KeepAlive` (nur geladen, wenn konfiguriert) |
| `de.hochschule.wall-control` | `~/Library/LaunchAgents/de.hochschule.wall-control.plist` | Optionaler Autostart der App im Menubar-Modus |

Dienste von Hand steuern:

```bash
launchctl kickstart -k gui/$(id -u)/de.hochschule.wall-player   # neu starten
launchctl bootout gui/$(id -u)/de.hochschule.wall-player        # stoppen/entladen
```

### Logs

| Datei | Inhalt |
|---|---|
| `~/Library/Logs/wall-installer.log` | Detail-Log des Installers |
| `~/Library/Logs/wall-player.log` | Ausgabe des Players (inkl. Statistikzeilen) |
| `~/Library/Logs/wall-worker.log` | Ausgabe des Workers |

> **Log-Rotation:** Nur `wall-installer.log` wird rotiert: Ab 5 MB wird es nach `wall-installer.log.1` verschoben, es bleibt genau eine ältere Generation erhalten. **`wall-player.log` und `wall-worker.log` werden nicht rotiert** und wachsen im Dauerbetrieb weiter. Ihre Größe sollte gelegentlich geprüft werden.

Die App ersetzt bekannte Tokens, `Bearer …`-Header, `--device-token …` und `WALL_DEVICE_TOKEN=…` in ihrer Log-Verarbeitung und bei **„Diagnose kopieren“** durch `***REDACTED***`. „Diagnose kopieren“ legt Systeminformationen und das Detail-Log mit geschwärzten Tokens in die Zwischenablage. Vor dem Weitergeben trotzdem kurz durchsehen.

---

## 6. Go-Live-Checkliste

- [ ] **Datenschutzseite `/datenschutz` freigeben.** Die Seite trägt derzeit noch den Banner **„Entwurf – Freigabe durch den Datenschutz der Hochschule ausstehend“**, und der Link auf die allgemeine HSBI-Datenschutzerklärung (`HSBI_DATENSCHUTZ_URL`) ist noch leer. Vor dem Go-Live muss der Text vom Datenschutz der Hochschule freigegeben, der Entwurfshinweis entfernt und die URL eingetragen werden.
- [ ] **`ADMIN_PASSWORD`** vor dem ersten Start auf einen sicheren Wert gesetzt (spätere Änderungen in `.env` wirken nicht).
- [ ] **`DEVICE_TOKEN`** zufällig erzeugt (`openssl rand -hex 32`) und identisch auf dem Mac mini eingetragen; „Verbindung testen“ ist erfolgreich.
- [ ] **Reverse Proxy** mit TLS, Upload-Limit ≥ 4 GB und `X-Forwarded-Proto`/`X-Forwarded-Host`.
- [ ] **Archivordner** für UID 1000 beschreibbar; Backup von Volumes und Archivordner eingerichtet.
- [ ] **NDI SDK** installiert, Status zeigt `sinkKind: ndi`; `WALL-1..3` auf den Empfängern sichtbar.
- [ ] **Kiosk-Einstellungen** (Auto-Login, Bildschirmschoner aus, `pmset`) gesetzt und mit einem Neustart getestet.
- [ ] **Kalibrierung** (Drehrichtung, `bezelPx`) mit dem Testbild geprüft und das Testbild wieder ausgeschaltet.
- [ ] **Hardware-Messversuch** auf dem echten Mac mini mit BirdDogs durchgeführt: [tools/messversuch/README.md](../tools/messversuch/README.md).
- [ ] **Nur bei Instagram:** API-Gate auf einem echten, umgestellten Konto bestanden ([tools/instagram/README.md](../tools/instagram/README.md)) und Kanäle im Tab *Instagram Stories* verbunden.

---

## 7. Fehlerbehebung

Schlägt ein Installer-Schritt fehl, ordnet die App die Meldung einer bekannten Ursache zu und zeigt einen Hinweis an. Die folgende Tabelle fasst diese Regeln und typische Betriebsprobleme zusammen.

| Symptom / Meldung | Ursache | Lösung |
|---|---|---|
| Homebrew fehlt (CLI-Exit-Code `2`) | Homebrew ist nicht installiert | Offiziellen Befehl von brew.sh ausführen: `/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"`, danach „Erneut prüfen“ |
| Command Line Tools fehlen | Xcode CLT nicht installiert | `xcode-select --install`, danach `Install Videowand.command` erneut starten |
| Node.js zu alt (< 20) | Alte Node-Version im `PATH` | `brew install node`; nvm oder alte Node-Installer aus dem `PATH` entfernen |
| `pnpm install` scheitert an `better-sqlite3` / `node-gyp` (z. B. unter Node 26) | Natives Server-Modul ohne passendes Prebuild | Auf dem Mac nur gefiltert installieren: `pnpm --filter '@videowand/worker...' --filter '{.}' install --frozen-lockfile` (für Web-Entwicklung zusätzlich `--filter '@videowand/web...'`, siehe [README](../README.md#entwicklung--tests)) |
| Natives `sharp`-Modul fehlt oder passt nicht zur Architektur | Falsches Binary (Intel/Apple Silicon) oder Node-Wechsel | `pnpm --filter '@videowand/worker...' --filter '{.}' install --force` oder `pnpm rebuild sharp`, danach Schritt wiederholen |
| Server startet nicht oder liefert HTTP 5xx | Fehlerhafte `.env`, Teilkonfiguration der Instagram-Variablen oder Container-Problem | In `deploy/server/` mit `docker compose logs -f wall-server` die Server-Logs prüfen |
| HTTP 401 bei „Verbindung testen“ oder im Worker | Geräte-Token passt nicht zum `DEVICE_TOKEN` des Servers | Token in der App bzw. `worker.env` mit der Server-`.env` abgleichen oder neu erzeugen |
| TLS-/Zertifikatsfehler | Falsche URL, falsche Uhrzeit am Mac oder Zertifikat des Proxys | URL, Datum/Uhrzeit des Mac mini und Zertifikat prüfen |
| Netzwerkfehler beim Laden von Paketen (`ERR_PNPM_FETCH`, `ENOTFOUND`, `ETIMEDOUT` …) | Keine Internetverbindung oder Proxy blockiert | Netzwerk prüfen, Schritt wiederholen |
| Swift-Build fehlgeschlagen | Command Line Tools fehlen/defekt oder NDI SDK unvollständig | `xcode-select --install`; NDI-SDK-Pfad prüfen |
| `launchctl`-Fehler | Dienst hängt in einem alten Zustand | `launchctl bootout gui/$(id -u)/<Label>`, danach Schritt wiederholen |
| Status „NullSink-Testmodus“, `sinkKind: null`, kein Bild auf den Empfängern | NDI SDK fehlt beim Bauen | SDK nach `/Library/NDI SDK for Apple` installieren, Installer erneut ausführen |
| Dienst im Zustand `crashLoop` („Player stürzt wiederholt ab“) | Prozess beendet sich wiederholt mit Fehlercode | `~/Library/Logs/wall-player.log` bzw. `wall-worker.log` prüfen (z. B. ungültige `config.json` oder `worker.env`), Ursache beheben und Dienst neu starten |
| Hinweis auf alte Dateien in `/usr/local/bin/` | Reste einer früheren Installation (`wall-player`, `wall-worker`) | Den angezeigten Befehl `sudo rm -f …` ausführen |
| Admin-Passwort aus `.env` funktioniert nicht | Passwort wurde nach dem Erststart geändert | Es gilt weiterhin das Passwort vom ersten Start (`INSERT OR IGNORE`) |

Passt keine Regel, zeigt die App „Schritt fehlgeschlagen“ mit den letzten Logzeilen. Für Rückfragen dann **„Diagnose kopieren“** nutzen; Tokens sind darin bereits geschwärzt.
