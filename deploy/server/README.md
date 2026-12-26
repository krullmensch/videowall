# wall-server – Deployment

Ein Container (`wall-server`) liefert API, tus-Uploads und die Web-App (Upload-Seite, Status-Link, `/admin`) aus.
Das Image enthält `ffmpeg`/`ffprobe` (für die Prüfung hochgeladener Medien).

Die vollständige Installationsanleitung für Server **und** Mac mini steht in [docs/INSTALLATION.md](../../docs/INSTALLATION.md).

## Einrichtung

```bash
cd deploy/server
cp .env.example .env
# .env bearbeiten: ADMIN_PASSWORD und DEVICE_TOKEN setzen (Token z. B. mit: openssl rand -hex 32)
mkdir -p archive && sudo chown 1000:1000 archive   # falls Archiv-Mount genutzt wird (Container-User: node; ohne sudo als UID 1000 / root)
```

## Umgebungsvariablen

| Variable | Pflicht | Standard im Container | Bedeutung |
|---|---|---|---|
| `ADMIN_PASSWORD` | ja | – | Passwort für `/admin`. Wird **nur beim ersten Start** gehasht in der DB gespeichert (siehe unten) |
| `DEVICE_TOKEN` | ja | – | Bearer-Token für den Render-Worker auf dem Mac mini (`/api/device/*`); muss dem Geräte-Token auf dem Mac entsprechen |
| `HOST_PORT` | nein | `3000` | Nur Compose: Host-Port, der auf Container-Port 3000 zeigt |
| `PORT` | nein | `3000` | Port im Container |
| `HOST` | nein | `0.0.0.0` | Bind-Adresse des Servers im Container |
| `TZ` | nein | `Europe/Berlin` (Compose) | Zeitzone des Servers; bestimmt den Tageswechsel der Abspielzeiträume und das Renderfenster (siehe unten) |
| `TRUST_PROXY` | hinter Proxy | – (aus) | Adresse des Reverse Proxys, dessen `X-Forwarded-For` gilt (siehe [`TRUST_PROXY`](#trust_proxy)) |
| `DATA_DIR` | nein | `/data/media` | Uploads, Vorschaubilder (Volume `wall-media`) |
| `DB_PATH` | nein | `/data/db/wall.sqlite` | SQLite-Datei (Volume `wall-db`) |
| `STATIC_DIR` | nein | `/app/web` | Verzeichnis der gebauten Web-App |
| `ARCHIVE_ROOT` | nein | `/archive` (Compose) | Zielwurzel im Container für den Archiv-Export |
| `ARCHIVE_HOST_DIR` | nein | `./archive` | Nur Compose: Host-Pfad, der nach `/archive` gemountet wird |
| `FILEBROWSER_INDEX_URL` | nein | – | Optionaler Webhook-Endpunkt zum Reindexieren nach Archiv-Export |
| `FILEBROWSER_INDEX_TOKEN` | nein | – | Optionales Bearer-Token für `FILEBROWSER_INDEX_URL` |
| `PUBLIC_BASE_URL` | nur IG | – | Öffentliche HTTPS-Basis-URL für Instagram-OAuth (`.../oauth/callback`) |
| `IG_APP_ID` | nur IG | – | Meta-App-ID (Instagram API with Instagram Login) |
| `IG_APP_SECRET` | nur IG | – | Meta-App-Secret |
| `IG_CONFIG_ID` | nein | – | Optional: Konfigurations-ID für Meta **Unified Login**. Gesetzt → Autorisierung über `facebook.com/dialog/oauth` und API über `graph.facebook.com`; leer → klassisches Instagram Login (`graph.instagram.com`) |
| `IG_TOKEN_ENCRYPTION_KEY` | nur IG | – | 32-Byte-Schlüssel (64 Hex-Zeichen) für die Verschlüsselung von Tokens und Dummy-Account-Session (AES-256-GCM); nach dem Setzen nicht mehr ändern |

Für die offizielle Meta API müssen `PUBLIC_BASE_URL`, `IG_APP_ID`, `IG_APP_SECRET` und `IG_TOKEN_ENCRYPTION_KEY` gemeinsam gesetzt sein; eine Teilkonfiguration bricht den Start ab. Ist nur `IG_TOKEN_ENCRYPTION_KEY` gesetzt, steht allein der Dummy-Account-Modus (Session-Cookie) zur Verfügung. Ohne alle vier läuft der Server regulär ohne Instagram-Anbindung. `IG_CONFIG_ID` ist zusätzlich optional. Die OAuth-Redirect-URI für die Meta-App lautet `<PUBLIC_BASE_URL>/api/admin/instagram/oauth/callback`.

### `ADMIN_PASSWORD` gilt nur beim Erststart

Das Admin-Passwort wird beim ersten Start mit `INSERT OR IGNORE` in die Datenbank geschrieben. Eine spätere Änderung von `ADMIN_PASSWORD` in der `.env` hat bei einer bestehenden Datenbank **keine Wirkung**; eine Oberfläche zum Ändern des Passworts gibt es derzeit nicht. Das Passwort deshalb vor dem ersten `docker compose up` festlegen.

### `DEVICE_TOKEN` und der Mac mini

Der `DEVICE_TOKEN` wird nicht in der Datenbank gespeichert, sondern bei jeder Geräte-Anfrage mit dem aktuellen Wert aus der Umgebung verglichen. Derselbe Wert muss auf dem Mac mini als **Geräte-Token** eingetragen sein: im Installer bzw. in den Einstellungen von `Videowand.app` oder als `WALL_DEVICE_TOKEN` in `~/Library/Application Support/wall-worker/worker.env`. Bei einem Wechsel des Tokens den Container mit `docker compose up -d` neu erzeugen (ein bloßes `docker compose restart` liest die `.env` nicht neu ein) und den Wert auf dem Mac anpassen; sonst meldet der Worker HTTP 401.

### `TZ` und der Abspielzeitraum

Abspielzeiträume sind reine Kalendertage. Welcher Tag „heute“ ist, bestimmt der Server in der Zeitzone `TZ`: Ein Beitrag läuft ab 0:00 Uhr des Von-Tags bis zum Ende des Bis-Tags (beide Tage eingeschlossen). Mit einer falschen Zeitzone verschiebt sich dieser Wechsel, bei `TZ=UTC` zum Beispiel auf 1:00 bzw. 2:00 Uhr deutscher Zeit. `docker-compose.yml` setzt ohne Angabe `Europe/Berlin`; wer den Container ohne Compose startet, muss `TZ` selbst setzen.

## Starten

```bash
docker compose up -d --build
curl http://localhost:3000/api/health   # {"ok":true}
```

Die Web-App ist danach unter `http://<server>:3000/` erreichbar, der Admin-Bereich unter `/admin`.

## Reverse Proxy

Für Internetzugriff einen Reverse-Proxy mit TLS (z. B. Caddy, nginx) vorschalten. Dabei beachten:

- **Upload-Limit:** Eine einzelne Datei darf bis zu **4 GB** groß sein. Das Request-Body-Limit des Proxys (mindestens für `/api/uploads`) auf **≥ 4 GB** setzen oder abschalten (tus sendet Chunks).
- **Header:** Der tus-Server wertet `X-Forwarded-Proto` und `X-Forwarded-Host` aus, um korrekte Upload-URLs zu erzeugen. Der Proxy muss diese Header setzen; `X-Forwarded-For` wie üblich ebenfalls weitergeben.
- **HTTPS:** Für Instagram Stories muss `PUBLIC_BASE_URL` eine öffentliche `https://`-Adresse dieses Proxys sein.

### `TRUST_PROXY`

Hinter einem Proxy kommen alle Verbindungen von dessen Adresse. Erst mit `TRUST_PROXY` übernimmt der Server die echte Client-IP aus `X-Forwarded-For`. Er braucht sie für die [Anmeldesperre](#anmeldesperre-im-admin-bereich).

| Wert | Wirkung |
|---|---|
| leer, `false`, `0` | Aus (Standard): `X-Forwarded-For` wird für die Client-IP ignoriert |
| IP, CIDR oder Schlüsselwort (`loopback`, `linklocal`, `uniquelocal`) | Nur diesen Absendern wird geglaubt; mehrere mit Komma trennen. Andere Namen kennt Fastify nicht. `uniquelocal` umfasst alle privaten Netze, also auch Geräte im LAN, die ihre IP dann fälschen könnten |
| `true` | Jedem Absender wird geglaubt. **Nicht verwenden:** Ist Port 3000 direkt erreichbar, kann jeder seine IP fälschen und die Anmeldesperre umgehen |
| Zahl ab `1` (Hop-Anzahl) | Wird abgelehnt, der Server startet nicht. Fastify 5 wertet Hop-Anzahlen nicht mehr aus |

Einzutragen ist die Adresse, die der **Container** sieht. Läuft der Proxy direkt auf dem Docker-Host, ist das meist das Gateway der Docker-Bridge (`172.x.0.1`) und nicht `127.0.0.1`:

```bash
docker network inspect server_default --format '{{(index .IPAM.Config 0).Gateway}}'
```

Der Netzwerkname beginnt mit dem Compose-Projektnamen (siehe `docker network ls`). Läuft der Proxy auf einem anderen Rechner, dessen IP eintragen; läuft er als Container im selben Docker-Netz, dessen Subnetz (z. B. `172.18.0.0/16`).

**Gateway kann sich ändern:** Die `docker-compose.yml` legt kein festes Subnetz fest. Nach `docker compose down` und `up` legt Docker das Netz neu an, eventuell mit einem anderen Gateway. `TRUST_PROXY` passt dann nicht mehr, und alle teilen sich wieder eine IP. Deshalb die Adresse danach erneut prüfen oder das Subnetz festlegen:

```yaml
networks:
  default:
    ipam:
      config:
        - subnet: 172.30.0.0/24 # freies Subnetz wählen
          gateway: 172.30.0.1
```

Compose reicht den Wert über `env_file: .env` an den Container weiter. Nach einer Änderung `docker compose up -d` ausführen; `docker compose restart` liest die `.env` nicht neu ein.

### Anmeldesperre im Admin-Bereich

Nach **10 fehlgeschlagenen Anmeldungen innerhalb von 15 Minuten** (gleitendes Fenster) sperrt der Server die IP-Adresse und antwortet mit HTTP 429. Der Header `Retry-After` und die Meldung nennen die Wartezeit. Während der Sperre wird auch das richtige Passwort abgewiesen. Eine erfolgreiche Anmeldung setzt den Zähler der IP zurück. Die Zähler liegen nur im Arbeitsspeicher, ein Neustart des Containers löscht sie.

Ohne `TRUST_PROXY` teilen sich hinter einem Proxy alle Personen eine IP und damit einen Zähler: Zehn Fehlversuche einer einzelnen Person sperren dann den Login für alle.

## Update

**Reihenfolge:** Den Worker auf dem Mac mini **vor** dem Server oder zusammen mit ihm aktualisieren. Der Server meldet Beiträge der Warteschlange, die heute nicht laufen (Von-Datum in der Zukunft oder Bis-Datum abgelaufen), getrennt als `keepMediaIds`. Ein älterer Worker kennt dieses Feld nicht, hält ihre fertigen Videos für verwaist und löscht sie, sobald die Datei älter als die Schonfrist von 10 Minuten ist. Umgekehrt stört es einen neuen Worker nicht, wenn ein älterer Server das Feld noch nicht sendet.

```bash
git pull
cd deploy/server
docker compose up -d --build
```

Die Volumes bleiben erhalten; das Datenbankschema wird beim Start migriert.

## Backup

Die Daten liegen in zwei Docker-Volumes: `wall-db` (SQLite) und `wall-media` (Medien).
Compose präfixt die Namen mit dem Projektnamen (meist `server_wall-db`, siehe `docker volume ls`).

```bash
docker compose stop wall-server          # konsistenter Stand
mkdir -p backup
for v in wall-db wall-media; do
  docker run --rm -v "server_${v}:/data:ro" -v "$PWD/backup:/backup" alpine \
    tar czf "/backup/${v}-$(date +%F).tar.gz" -C /data .
done
docker compose start wall-server
```

Der Archivordner (`ARCHIVE_HOST_DIR`) ist ein Bind-Mount und wird von diesen Befehlen nicht erfasst; er muss bei Bedarf separat gesichert werden.

Wiederherstellen (in leeres Volume, Container gestoppt):

```bash
docker run --rm -v server_wall-db:/data -v "$PWD/backup:/backup" alpine \
  tar xzf /backup/wall-db-YYYY-MM-DD.tar.gz -C /data
```

## Hinweise

- Der Prozess läuft als Nutzer `node` (UID/GID 1000, nicht root). Das gemountete `ARCHIVE_HOST_DIR` muss für UID 1000 beschreibbar sein, wenn der Archiv-Export aktiv ist.
- Der Container hat einen Healthcheck auf `/api/health`.
