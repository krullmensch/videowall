export const TUTORIAL_STORAGE_KEY = 'videowand.tutorial.v1';

export type TutorialOutcome = 'done' | 'skipped';

export function hasSeenTutorial(): boolean {
  try {
    return localStorage.getItem(TUTORIAL_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function markTutorialSeen(outcome: TutorialOutcome): void {
  try {
    localStorage.setItem(TUTORIAL_STORAGE_KEY, outcome);
  } catch {
    // Speicher blockiert (z. B. Safari privat): Tour trotzdem normal beenden.
  }
}
