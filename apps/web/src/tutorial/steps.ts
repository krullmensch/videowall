export type TutorialStepId = 'medien' | 'wand' | 'timeline' | 'details' | 'einreichen';

export interface TutorialStep {
  id: TutorialStepId;
  title: string;
  body: string;
  /** Ziel, falls das Hauptziel nicht sichtbar ist (z. B. Timeline unterhalb md). */
  fallbackId?: TutorialStepId;
}

/** Ziel-Element je Schritt: `document.querySelector('[data-tour="<id>"]')`. */
export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'medien',
    title: 'Medien hochladen',
    body: 'Lade Bilder oder Videos hoch – per Klick oder Drag & Drop. Hier siehst du ein Beispielvideo.',
  },
  {
    id: 'wand',
    title: 'Auf der Wand anordnen',
    body: 'Zieh Medien auf einen Monitor oder über die ganze Wand. An den Stegen zwischen den Monitoren fehlt ein Streifen Bild – leg wichtige Inhalte nicht dorthin.',
  },
  {
    id: 'timeline',
    title: 'Zeitablauf festlegen',
    body: 'In der Timeline bestimmst du, wann und wie lange etwas läuft. Clips lassen sich verschieben und in der Länge ziehen.',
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
