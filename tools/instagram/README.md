# Instagram-Stories: Meilenstein-0-Gate

`verify-stories-endpoint.mjs` prüft **live**, ob Meta `GET /{ig-user-id}/stories` über
**Instagram API with Instagram Login** (`graph.instagram.com`, ohne Facebook-Seite) ausliefert.
Ergebnis entscheidet, ob die Instagram-Story-Umsetzung (Spec `docs/superpowers/specs/2026-12-09-instagram-stories-design.md`, Abschnitt 3) fortgesetzt wird.

> **Stand heute:** Die Instagram-Stories-Anbindung ist im Server umgesetzt (Admin-Tab *Instagram Stories*). Der Server unterstützt inzwischen zwei Anmeldewege, siehe [Unified Login (`IG_CONFIG_ID`)](#unified-login-ig_config_id). Dieses Skript prüft weiterhin nur den klassischen Weg über `graph.instagram.com`. Server-Konfiguration: [deploy/server/README.md](../../deploy/server/README.md) und [docs/INSTALLATION.md](../../docs/INSTALLATION.md#24-optional-instagram-stories).

## Einrichtung (einmalig, manuell)

1. **Konten umstellen:** Die 4 HSBI-Instagram-Konten in der Instagram-App kostenlos auf **Creator** (oder Business) umstellen. Eine Facebook-Seite ist nicht nötig.
2. **Meta App anlegen** (developers.facebook.com): HSBI-interne App im **Development Mode**, Produkt *Instagram API with Instagram Login* hinzufügen. Kein Meta App Review nötig.
3. **OAuth-Redirect-URI** eintragen: `${PUBLIC_BASE_URL}/api/admin/instagram/oauth/callback` (HTTPS, z. B. `https://wall.example.hsbi.de/api/admin/instagram/oauth/callback`).
4. **Scope:** `instagram_business_basic`.
5. **Instagram Testers:** Die 4 Konten unter *App-Rollen → Rollen → Instagram-Tester* eintragen; jedes Konto nimmt die Einladung in der Instagram-App (*Einstellungen → Apps und Websites*) an.
6. **Token erzeugen:** Im App-Dashboard (*Instagram API with Instagram Login → API-Einrichtung → Zugriffstoken generieren*) für ein umgestelltes Konto einen Instagram-User-Access-Token erzeugen.

## Aufruf

```bash
IG_ACCESS_TOKEN='<Instagram-User-Token>' node tools/instagram/verify-stories-endpoint.mjs
```

Optionale Umgebungsvariablen: `IG_API_BASE` (Standard `https://graph.instagram.com`), `IG_API_VERSION` (Standard `v22.0`). Node 20 oder neuer.

Das Skript ruft `GET /me?fields=id,username,account_type` und danach `GET /{id}/stories?fields=id,media_type,media_url,thumbnail_url,timestamp` auf und gibt das Token **nie** aus (auch nicht in Fehlermeldungen).

| Exit-Code | Bedeutung |
|---|---|
| `0` | **GO** – `/stories` antwortet. Ausgegeben werden `@username`, `account_type`, Anzahl aktiver Stories und ein Hinweis auf Stories ohne `media_url` (lizenzierte Musik → Fallback auf `thumbnail_url`). Hinweis: 0 aktive Stories ist ebenfalls GO; für den vollen Praxistest vorher eine Story posten. |
| `2` | **NO-GO** – Meta lehnt `/stories` ab (Fehlercode/Meldung werden ausgegeben). Stop-Gate, siehe unten. |
| `1` | Fehlkonfiguration (Token fehlt, `/me` abgelehnt/Token ungültig oder abgelaufen) oder Netzwerkfehler. Kein Gate-Urteil; Ursache beheben und erneut ausführen. |

## Unified Login (`IG_CONFIG_ID`)

Neben *Instagram API with Instagram Login* unterstützt der Server Meta **Unified Login**. Gesteuert wird das über die optionale Umgebungsvariable `IG_CONFIG_ID` (zusätzlich zu `PUBLIC_BASE_URL`, `IG_APP_ID`, `IG_APP_SECRET`, `IG_TOKEN_ENCRYPTION_KEY`):

| | ohne `IG_CONFIG_ID` (klassisch) | mit `IG_CONFIG_ID` (Unified Login) |
|---|---|---|
| Autorisierung | `api.instagram.com/oauth/authorize` mit `scope` | `facebook.com/dialog/oauth` mit `config_id` |
| API-Host | `graph.instagram.com` | `graph.facebook.com` |

Die Redirect-URI ist in beiden Fällen `${PUBLIC_BASE_URL}/api/admin/instagram/oauth/callback`.

`verify-stories-endpoint.mjs` testet standardmäßig nur `graph.instagram.com` und damit den klassischen Weg; ein GO-Ergebnis ist kein Nachweis für den Unified-Login-Weg.

## Stop-Gate-Regel (Spec Abschnitt 3)

*Hinweis: Die Unterstützung für Unified Login (`IG_CONFIG_ID`) wurde nach dieser Festlegung im Server ergänzt.*

Es wird ausschließlich *Instagram API with Instagram Login* implementiert. **Lehnt Meta `/stories` über reines Instagram Login ab (Exit-Code `2`), stoppt die Umsetzung an diesem Punkt** zur gemeinsamen Neuentscheidung:

- kein eigenmächtiger Wechsel auf Facebook Login mit Facebook-Seiten,
- kein stiller Fallback auf Scraping (`instaloader`/`yt-dlp`).

Bis zum Ergebnis `GO` auf einem echten, umgestellten HSBI-Creator-Konto bleibt die Meta-API-Anbindung (Folgeaufgaben des Plans) blockiert; Entwicklung gegen den Mock-Provider ist davon unberührt.
