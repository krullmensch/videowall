# wall-server – Deployment

Ein Container (`wall-server`) liefert API, tus-Uploads und die Web-App (Upload-Seite, Status-Link, `/admin`) aus.
Das Image enthält `ffmpeg`/`ffprobe` (für die Prüfung hochgeladener Medien).

## Einrichtung

```bash
cd deploy/server
cp .env.example .env
# .env bearbeiten: ADMIN_PASSWORD und DEVICE_TOKEN setzen
```

## Umgebungsvariablen

| Variable | Pflicht | Standard im Container | Bedeutung |
|---|---|---|---|
| `ADMIN_PASSWORD` | ja | – | Passwort für `/admin` (wird beim ersten Start gehasht in der DB gespeichert) |
| `DEVICE_TOKEN` | ja | – | Bearer-Token für Player/Render-Worker (`/api/device/*`) |
| `HOST_PORT` | nein | `3000` | Nur Compose: Host-Port, der auf Container-Port 3000 zeigt |
| `PORT` | nein | `3000` | Port im Container |
| `DATA_DIR` | nein | `/data/media` | Uploads, Vorschaubilder (Volume `wall-media`) |
| `DB_PATH` | nein | `/data/db/wall.sqlite` | SQLite-Datei (Volume `wall-db`) |
| `STATIC_DIR` | nein | `/app/web` | Verzeichnis der gebauten Web-App |

## Starten

```bash
docker compose up -d --build
curl http://localhost:3000/api/health   # {"ok":true}
```

Die Web-App ist danach unter `http://<server>:3000/` erreichbar, der Admin-Bereich unter `/admin`.
Für Internetzugriff einen Reverse-Proxy mit TLS (z. B. Caddy, nginx) vorschalten. Uploads können groß sein:
Request-Body-Limits im Proxy entsprechend erhöhen bzw. abschalten (tus sendet Chunks).

## Update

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

Wiederherstellen (in leeres Volume, Container gestoppt):

```bash
docker run --rm -v server_wall-db:/data -v "$PWD/backup:/backup" alpine \
  tar xzf /backup/wall-db-YYYY-MM-DD.tar.gz -C /data
```

## Hinweise

- Der Prozess läuft als Nutzer `node` (nicht root).
- Der Container hat einen Healthcheck auf `/api/health`.
