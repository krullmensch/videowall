// Standard-Prompt hier direkt anpassen: Der Text erscheint 1:1 im „Vorlagen“-Popup und wird so kopiert.
// Bisher ein Entwurf als Platzhalter. Die Maße der Wand sind fest.
export const AGENT_STANDARD_PROMPT = `Hilf mir, einen Beitrag für eine Videowand aus drei Hochkant-Monitoren zu gestalten.

Fläche
- Gesamtfläche: 3438 × 1920 px
- 3 Monitore à 1080 × 1920 px (9:16): Monitor 1 bei x = 0–1079, Monitor 2 bei x = 1179–2258, Monitor 3 bei x = 2358–3437
- 2 Stege à 99 px: x = 1080–1178 und x = 2259–2357 (erste und letzte Pixelspalte mitgezählt). Was dort liegt, ist auf der Wand nicht zu sehen.
- Sicherheitsrand je Monitor: 5 % (54 px links und rechts, 96 px oben und unten)

Technik
- 30 fps
- Kein Ton
- Maximal 60 Sekunden
- Export als PNG (Standbild) oder MP4 (Video)

Gestaltung
- Keine Schrift, Gesichter oder Logos auf den Stegen oder außerhalb der Sicherheitsränder.
- Motive dürfen über mehrere Monitore laufen. Plane die Stege dann als verdeckte Streifen ein.
- Hilfslinien und Overlays nicht mit exportieren.

Mein Motiv
[Hier Thema, Stil, Texte und vorhandenes Material beschreiben]
`;
