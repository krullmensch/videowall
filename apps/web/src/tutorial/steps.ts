export type TutorialStepId = 'medien' | 'wand' | 'timeline' | 'details' | 'einreichen';

export type MobileTutorialStepId = 'mobile-medien' | 'mobile-wand' | 'mobile-clips' | 'mobile-werkzeuge' | 'mobile-weiter';

export interface TutorialStep<T extends string = string> {
  id: T;
  title: string;
  body: string;
  /** Ziel, falls das Hauptziel nicht sichtbar ist (z. B. Timeline unterhalb md). */
  fallbackId?: T;
}

/** Ziel-Element je Schritt: `document.querySelector('[data-tour="<id>"]')`. */
export const TUTORIAL_STEPS: TutorialStep<TutorialStepId>[] = [
  {
    id: 'medien',
    title: 'Medien hochladen',
    body: 'Lade Bilder oder Videos hoch – per Klick oder Drag & Drop. Die Videowand spielt keinen Ton ab. Hier siehst du ein Beispielvideo.',
  },
  {
    id: 'wand',
    title: 'Auf der Wand anordnen',
    body: 'Zieh Medien auf einen Monitor oder über die ganze Wand. An den Stegen zwischen den Monitoren fehlt ein Streifen Bild – leg wichtige Inhalte nicht dorthin.',
  },
  {
    id: 'timeline',
    title: 'Zeitablauf festlegen',
    body: 'In der Timeline bestimmst du, wann und wie lange etwas läuft. Darüber wählst du, ob ein Clip auf Monitor 1, 2, 3 oder auf allen erscheint.',
    fallbackId: 'wand',
  },
  {
    id: 'details',
    title: 'Angaben ergänzen',
    body: 'Titel und Name sind Pflicht, Kontakt und Abspielzeitraum optional.',
  },
  {
    id: 'einreichen',
    title: 'Einreichen',
    body: 'Mit „Beitrag einreichen“ geht dein Beitrag zur Freigabe. Du bekommst einen privaten Status-Link. Was dabei gespeichert wird, steht unter „Datenschutz“.',
  },
];

/** Ziel-Element je Schritt: `document.querySelector('[data-tour="<id>"]')`. */
export const MOBILE_TUTORIAL_STEPS: TutorialStep<MobileTutorialStepId>[] = [
  {
    id: 'mobile-medien',
    title: 'Medien hochladen',
    body: 'Tippe auf „Medien“, um Fotos oder Videos vom Handy hochzuladen und auf dem gewählten Monitor zu platzieren. Die Videowand spielt keinen Ton ab.',
  },
  {
    id: 'mobile-wand',
    title: 'Wand-Vorschau & Stege',
    body: 'Wische zwischen Monitor 1–3 oder tippe oben auf „Gesamt“. An den Stegen zwischen den Monitoren fehlt ein Streifen Bild – wichtige Inhalte dort vermeiden.',
  },
  {
    id: 'mobile-clips',
    title: 'Vorschau & Clips',
    body: 'Hier startest und spulst du die Vorschau. Spuren 1, 2 und 3 zeigen, was auf welchem Bildschirm läuft. Tippe einen Clip an, um ihn zu verschieben, zu kürzen oder mit ✕ zu löschen.',
    fallbackId: 'mobile-wand',
  },
  {
    id: 'mobile-werkzeuge',
    title: 'Layout & Bearbeiten',
    body: 'Unter „Layout“ wählst du Einzelmonitore oder Ganze Wand. Mit „Bearbeiten“ passt du Dauer, Ausschnitt, Einpassung und Drehung an.',
  },
  {
    id: 'mobile-weiter',
    title: 'Angaben & Einreichen',
    body: 'Tippe auf „Weiter“, um Titel und Namen anzugeben und deinen Beitrag einzureichen. Du bekommst einen privaten Status-Link. Hinweise zur Speicherung stehen unter „Datenschutz“ im Menü.',
  },
];
