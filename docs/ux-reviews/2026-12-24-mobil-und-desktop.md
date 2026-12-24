# UX-Review: Mobil- und Desktop-Variante

- **Datum:** 2026-12-24
- **Geprüfter Stand:** Commit `04e13c1` (Zeilenangaben beziehen sich darauf)
- **Umfang:** Studio, Statusseite und Admin in `apps/web`

Aufgabe der Nutzenden: „Ich lade mein Video hoch, lege es auf die Wand und reiche es ein.“ Für den Admin: „Ich prüfe Beiträge und sehe, ob die Wand läuft.“

**Urteil: Überarbeitung nötig.** Mobil ist insgesamt weiter als Desktop. Zuerst das Dauer-Feld am Desktop reparieren (Befund 1), denn normales Tippen ergibt dort falsche Längen. Danach die Synchron-Gruppe am Desktop (Befund 2).

**Methode:** Ein Prüfer, ein Durchgang. Die laufende App wurde bedient (Produktions-Build, Chromium, Testdaten) und der Quelltext gelesen. Es gab keine zweite Prüfung, keinen Test mit echten Nutzenden und kein echtes Gerät.

![Desktop: Die Meldung nach dem Upload verdeckt den Inspektor](img/2026-12-24-desktop-meldung.png)

![Mobil: Fehlermeldungen beim Einreichen](img/2026-12-24-mobil-einreichen.png)

## Befunde

„Before“ enthält den Beleg, „After“ den Vorschlag. „Why“ nennt Schweregrad, Prinzip, Sicherheit der Aussage und Folge.

| Before | After | Why |
|---|---|---|
| **1. Desktop, Dauer-Feld:** Bei „12“ zweimal Rücktaste, dann „6“ ergibt 16 s statt 6 s. Das Feld lässt sich nicht leeren ([TimelineEditor.tsx:285](../../apps/web/src/components/TimelineEditor.tsx#L285)). Gleiches Muster im Code bei Startzeit, X, Y und Drehung. | Eingabe als Entwurfstext halten. Bei Enter oder Verlassen prüfen und übernehmen. | **Major** · Fehlervermeidung · Sicherheit hoch (beobachtet und Quelltext) · Falsche Clip-Längen landen im Beitrag. |
| **2. Desktop, Synchron-Gruppe:** Ein Hochformat-Video landet auf allen drei Monitoren. Der Inspektor zeigt dann nur „3 Clips ausgewählt“ und „Clips entfernen“. Eine neue Dauer am Einzelclip ändert nur einen Monitor: 16 s neben 12 s und 12 s, ohne Hinweis auf ungleiche Längen. | Dauer für die Gruppe anbieten. Intakte Gruppen gemeinsam ändern wie mobil ([MobileStudio.tsx:437](../../apps/web/src/components/mobile/MobileStudio.tsx#L437)). Trennen als eigene Aktion. | **Major** · Konsistenz · Verhalten: hoch, ungewollte Wirkung: mittel · Zwei Monitore enden früher als der dritte. |
| **3. Admin mobil und Desktop, Player offline:** Der Kopf zeigt „Offline“. Daneben stehen „NDI aktiv“ mit grünem Punkt und „Läuft gerade“, über 2 min nach dem letzten Signal. `ndiBadge` prüft `online` nicht ([adminFormat.ts:80](../../apps/web/src/lib/adminFormat.ts#L80)). | Offline: „NDI unbekannt“, „Zuletzt gemeldet: …“, kein „Läuft gerade“. | **Major** · Sichtbarer Systemzustand · hoch · Ein Ausfall der Wand kann übersehen werden. |
| **4. Mobil, Zeitleiste:** Clips haben weder Rolle noch Fokus oder Tastaturbedienung ([MobileTimeline.tsx](../../apps/web/src/components/mobile/MobileTimeline.tsx)). Am Desktop sind es beschriftete Buttons. | Clips als Buttons mit Name, Monitor und Zeit ausgeben. | **Minor** · WCAG 2.1.1 und 4.1.2 · Quelltext: hoch, Auswirkung: mittel · Direkte Auswahl per Tastatur fehlt. Umweg: „Bearbeiten“ öffnet den Clip am Abspielkopf. |
| **5. Beide, Einreichen:** „Bitte gib einen Titel an.“ bleibt stehen, nachdem der Titel eingetragen ist. Die Meldung nennt den ebenfalls fehlenden Namen nicht ([UploadPage.tsx:219](../../apps/web/src/pages/UploadPage.tsx#L219), [MobileStudio.tsx:600](../../apps/web/src/components/mobile/MobileStudio.tsx#L600)). | Sammelmeldung beim Korrigieren mit löschen. Alle fehlenden Felder nennen oder nur Feldfehler zeigen. | **Minor** · Fehlerbehebung · hoch · Das Formular wirkt noch falsch, obwohl es stimmt. |
| **6. Mobil, Einreichen:** Nach einem Fehler bleibt der Fokus auf dem Button. Am Desktop springt er ins erste falsche Feld. | Erstes fehlerhaftes Feld fokussieren und ins Bild scrollen. | **Minor** · Fehlerbehebung · hoch · Nutzende müssen das Feld selbst suchen. |
| **7. Desktop, Meldung nach Upload:** Der Synchron-Hinweis liegt 9 s über dem Inspektor. Er verdeckt „Clips entfernen“ oder Startzeit und Dauer. | Meldung über Vorschau oder Zeitleiste zeigen. | **Minor** · Bedienbarkeit · hoch · Die nächsten Bedienelemente sind blockiert. |
| **8. Admin, Prüfung:** „126.0 s“ steht neutral in Liste und Kopf ([AdminMobileEingang.tsx:186](../../apps/web/src/components/admin/mobile/AdminMobileEingang.tsx#L186)). Das Limit ist 60 s. Desktop weist erst in der Zeitleiste darauf hin. | „126 s · über 60 s“ markieren, in Liste und Detail. | **Minor** · Erkennen statt Erinnern · Anzeige: hoch, Wirkung: mittel · Zu lange Beiträge werden leichter freigegeben. |
| **9. Admin Desktop, Einstellungen:** Nach einer Änderung und Tab-Wechsel fehlt jeder Hinweis. Der Wert bleibt im Formular, ist aber nicht gespeichert. Mobil warnt. | „Ungespeicherte Änderungen“ am Tab zeigen. | **Minor** · Sichtbarer Systemzustand · hoch (live geprüft) · Die Änderung gilt fälschlich als aktiv. |
| **10. Admin Desktop, Abmelden:** Laut Quelltext ohne Rückfrage ([AdminDashboardDesktop.tsx:415](../../apps/web/src/components/admin/AdminDashboardDesktop.tsx#L415)). Mobil fragt nach. | Bei ungespeicherten Änderungen nachfragen. | **Minor** · Fehlervermeidung · mittel (nicht geklickt) · Offene Änderungen gehen vermutlich verloren. |
| **11. Admin Desktop, Übersicht:** Bei 1440×900 beginnt „Jetzt läuft“ erst bei y = 1170. Der erste Eingang öffnet sich groß darüber. | Kompakte Live-Zeile ganz oben. | **Minor** · Visuelle Hierarchie · Lage: hoch, Wirkung: mittel · Der Zustand der Wand ist ohne Scrollen nicht sichtbar. |
| **12. Admin Desktop, Eingangsliste:** Lange Namen schneiden die Dauer ab. Der Abspielzeitraum endet bei „10.01.2027 – 24.…“. | Name kürzen, Dauer fest stehen lassen. Zeitraum umbrechen. | **Minor** · Lesbarkeit · hoch · Wichtige Prüfdaten fehlen in der Liste. |
| **13. Alle Eingabefelder, Fokus:** Nur der Rahmen wechselt von 10 % auf 30 % Weiß ([ui.ts:24](../../apps/web/src/lib/ui.ts#L24)). Berechnet etwa 2,5:1 auf Schwarz. | Rahmen aufhellen oder Ring ergänzen, mindestens 3:1. | **Minor** · Sichtbarer Fokus · Messwert: hoch, Wirkung: mittel · Das aktive Feld ist schwer zu finden. Der Textcursor hilft, daher kein sicherer WCAG-Verstoß. |
| **14. Beide, Begriffe:** „Einpassen“ zoomt am Desktop die Zeitleiste, mobil skaliert es das Medium. Dieselbe Option heißt „Bildschirmfüllend / Ganz sichtbar“ oder „Füllen / Einpassen“. | Überall „Bildschirmfüllend / Ganz sichtbar“. Zoom: „Alles zeigen“. | **Minor** · Konsistenz · Text: hoch, Verwechslung: mittel · Wissen lässt sich nicht übertragen. |
| **15. Desktop, „Neuer Entwurf“:** Öffnet „Entwurf verwerfen?“ und löscht Clips und Medien. | „Entwurf verwerfen“ wie mobil. | **Minor** · Klare Beschriftung · hoch · Die Löschung überrascht. Die Rückfrage schützt. |
| **16. Desktop, „Ziel:“ und „Monitor:“:** Mit Auswahl verschiebt derselbe Umschalter Clips, statt das Einfügeziel zu setzen ([TimelineEditor.tsx:1586](../../apps/web/src/components/TimelineEditor.tsx#L1586)). | Verschieben in den Inspektor legen. | **Minor** · Vorhersehbarkeit · mittel · Clips werden aus Versehen verschoben. |
| **17. Admin, Aufräumen:** „Aufräumen“ und „Jetzt aufräumen“ sind zwei verschiedene Aktionen. | Ziel nennen, z. B. „Archiv & Abgelehnt aufräumen“. | **Minor** · Klare Beschriftung · mittel · Falsche Aktion möglich. |
| **18. Admin, Einstellungen:** Schalter speichern sofort, Felder daneben erst mit „Einstellungen speichern“. | Sofort wirkende Schalter getrennt gruppieren und kennzeichnen. | **Minor** · Konsistenz · mittel · Unklar, was schon gilt. |
| **19. Renderfehler:** Der Text des Players erscheint unverändert, auch auf der Statusseite. | Verständlicher Satz plus nächster Schritt. Technik unter „Details“. | **Minor** · Fehlerbehebung · mittel (Quelltext, echte Texte nicht gesehen) · Einreichende wissen nicht weiter. |
| **20. Mobil, kleine Schrift:** Clip-Namen und Monitornummern 10 px, Zeitcode und Speicherstatus 11 px. | Mindestens 12 px für wichtige Angaben. | **Polish** · Lesbarkeit · Größe: hoch, Wirkung: mittel · Schlecht lesbar am Handy. |
| **21. Mobil, Dauer:** Nur Schritte von 1 und 5 s. | Wert antippbar machen, Zahl direkt eingeben. | **Polish** · Effizienz · mittel · Viele Tipps bei großen Änderungen. |
| **22. Desktop, Werkzeugleiste:** Bricht auch bei 1440 px in zwei Zeilen um, 80 statt 44 px hoch. | Zoom und Hilfe in ein Menü legen. | **Polish** · Platznutzung · hoch · Weniger Höhe für die Spuren. |
| **23. Texte:** „1 Medien“. Sichtbar „Wiederholungen“, für Screenreader „Loops“. Überschrift „Zeit (Sekunden)“ über „Startzeit (Sekunden)“. Kontakt: „E-Mail“ am Desktop, „Telefon oder E-Mail“ mobil. | „1 Medium“, überall „Wiederholungen“, Überschrift „Zeit“, ein gemeinsamer Kontakttext. | **Polish** · Konsistenz · hoch · Wirkt unfertig, Desktop verschweigt Telefon als Option. |
| **24. Desktop, Speichern:** „Entwurf speichern“ steht neben automatischem Speichern mit Status „Gespeichert“. | Button entfernen, Status behalten. | **Polish** · Reduktion · mittel · Zweifel, ob automatisch gespeichert wird. |

## Beibehalten

- **Mobil:** Blätter von unten, Synchron-Gruppe bleibt gleich lang, Zusammenfassung vor dem Einreichen, Rückgängig.
- **Desktop:** automatische Platzierung nach Format, Fokus springt ins fehlerhafte Feld, klarer Hinweis „Hake zuerst ein Medium an.“
- **Statusseite:** verständliche Schritte von „Eingereicht“ bis „Bereit“, Link zum Kopieren.
- **Admin mobil:** feste Leiste mit „Ablehnen“ und „Freigeben“, vorbereitete Ablehnungsgründe, Schutz vor ungespeicherten Einstellungen.

## Messwerte

- **Studio mobil, 390×844:** kein Ziel unter 44 px, kein Textkontrast unter 4,5:1, kein seitliches Scrollen.
- **Admin mobil, alle 5 Tabs:** nur Schalter mit 44×24 px liegen unter 44 px. Sie erfüllen das WCAG-Mindestmaß von 24 px.
- **Schmales Desktop-Fenster, 900×1100:** einspaltig, kein seitliches Scrollen. Der Inspektor beginnt bei y ≈ 1691, die Zeitleiste bei y ≈ 937. Clip und Einstellungen sind also nicht zusammen sichtbar.

## Nicht geprüft

- Echtes iOS oder Android, Bildschirmtastatur, Touch-Tablet, Querformat am Handy, Screenreader
- Ziehen von Clips, flüssige Wiedergabe, Ablehnen bis zum Ende
- Instagram-Stories und Archiv mit Inhalten, Kalibrierung, Tutorial nach Schritt 1
