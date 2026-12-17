// Dependency-free: imported by api/client.ts, so it must not pull in components.
export const TUTORIAL_DEMO_ASSET_ID = '__tutorial_demo__';
export const TUTORIAL_DEMO_VIDEO_URL = '/tutorial/werkschau.mp4';
export const TUTORIAL_DEMO_POSTER_URL = '/tutorial/werkschau-poster.jpg';

export function isTutorialDemoAsset(id: string | null | undefined): boolean {
  return id === TUTORIAL_DEMO_ASSET_ID;
}
