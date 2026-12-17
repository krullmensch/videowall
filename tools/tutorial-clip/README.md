# Beispiel-Clip fuer das Onboarding-Tutorial

30 s, 3438 x 1920 (drei 1080-px-Hochformat-Felder bei x = 0 / 1179 / 2358, Stege 99 px), 30 fps, kein Ton.
Komposition: `werkschau.tsx` (raea). Schrift HSBI Lausanne, Logo aus `assets/`, Farben aus dem HSBI-Corporate-Design.

    ./render.sh   # schreibt apps/web/public/tutorial/werkschau.mp4 und werkschau-poster.jpg

Die Schrift-OTFs werden nie committed (`.fonts/`, `media/` sind gitignored); `render.sh` entpackt sie aus dem ZIP
oder nimmt `$HSBI_FONT_DIR`. Bitrate ueber `KBPS=...` einstellbar (Ziel: Datei <= 5 MB).
