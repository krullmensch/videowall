/**
 * Download list of the „Vorlagen“ popup. The files live in `apps/web/public/templates/`;
 * the four below come from `node scripts/generate-templates.mjs`.
 *
 * Native project files (.aep, .drp, .afdesign): drop the file into that folder and add one entry:
 *   {
 *     id: 'after-effects',
 *     title: 'After-Effects-Projekt',
 *     software: 'After Effects',
 *     path: '/templates/videowand-3438x1920.aep',
 *     description: 'Komposition 3438 × 1920, 30 fps.',
 *   },
 */
export interface TemplateDownloadItem {
  id: string;
  title: string;
  /** Badge next to the title. */
  software: string;
  /** Public URL below `/templates/`. */
  path: string;
  description: string;
}

export const WALL_TEMPLATE_ITEMS: readonly TemplateDownloadItem[] = [
  {
    id: 'overlay-png',
    title: 'Overlay für die ganze Wand',
    software: 'PNG',
    path: '/templates/videowand-3438x1920-overlay.png',
    description: '3438 × 1920 px, transparent, mit Stegen und Sicherheitsrändern.',
  },
  {
    id: 'einzelmonitor-png',
    title: 'Overlay für einen Monitor',
    software: 'PNG',
    path: '/templates/videowand-einzelmonitor-1080x1920.png',
    description: '1080 × 1920 px (9:16), für Inhalte auf nur einem Bildschirm.',
  },
  {
    id: 'vorlage-svg',
    title: 'Vektorvorlage (SVG)',
    software: 'Illustrator / Affinity',
    path: '/templates/videowand-3438x1920-vorlage.svg',
    description: 'Benannte Gruppen für Monitore, Stege und Sicherheitsränder.',
  },
  {
    id: 'vorlage-psd',
    title: 'Ebenenvorlage (PSD)',
    software: 'Adobe / Affinity / DaVinci',
    path: '/templates/videowand-3438x1920-vorlage.psd',
    description: 'Getrennte Ebenen und Hilfslinien an den Monitorkanten. Für DaVinci-Overlay besser das PNG verwenden.',
  },
];
