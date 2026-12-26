import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Asset, Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { MobileTopBar, type MobileTopBarProps } from '../src/components/mobile/MobileTopBar';
import { clearToasts } from '../src/components/ui/Toaster';
import { MOBILE_DRAFT_STORAGE_KEY } from '../src/hooks/useStudioController';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';
import { TUTORIAL_STORAGE_KEY } from '../src/tutorial/storage';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    getPublicEinstellungen: vi.fn(),
    createBeitrag: vi.fn(),
    getBeitrag: vi.fn(),
    updateBeitrag: vi.fn(),
  };
});

const TITLE = 'Vorlagen & KI-Prompt';
const templatesDialog = () => screen.queryByRole('dialog', { name: TITLE });

const ASSET: Asset = {
  id: 'asset-1',
  beitragId: 'b-1',
  originalName: 'plakat.png',
  typ: 'bild',
  mimeType: 'image/png',
  breite: 1080,
  hoehe: 1920,
  groesseBytes: 123456,
  pfad: '/tmp/plakat.png',
  erstelltAm: '2026-12-09T10:00:00.000Z',
};

const DRAFT: Beitrag = {
  id: 'b-1',
  titel: '',
  einreicherName: '',
  status: 'entwurf',
  erstelltAm: '2026-12-09T10:00:00.000Z',
  aktualisiertAm: '2026-12-09T10:00:00.000Z',
  timeline: {
    version: 1,
    clips: [{ id: 'clip-1', assetId: ASSET.id, bereich: 1, start: 0, dauer: 10, einpassung: 'füllen' }],
  },
  renderStatus: 'ausstehend',
  sofortRendern: false,
  dauer: 10,
};

const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

function installMobileMatchMedia() {
  window.matchMedia = ((query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function renderApp() {
  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clearToasts();
  vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
});

afterEach(() => {
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete (window as { matchMedia?: unknown }).matchMedia;
});

describe('MobileTopBar templates trigger', () => {
  const baseProps: MobileTopBarProps = {
    totalDuration: 0,
    hasClips: false,
    hasActiveUploads: false,
    activeUploadCount: 0,
    saveStatus: 'idle',
    saveError: null,
    canReset: false,
    onRequestReset: () => {},
    onOpenSubmit: () => {},
    onNavigateAdmin: () => {},
    onNavigateDatenschutz: () => {},
  };

  it('has a „Vorlagen“ icon button (hidden below 375 px) and a menu entry', async () => {
    const user = userEvent.setup();
    const onOpenTemplates = vi.fn();
    render(<MobileTopBar {...baseProps} onOpenTemplates={onOpenTemplates} />);

    const button = screen.getByRole('button', { name: 'Vorlagen' });
    expect(button).toHaveClass('max-[374px]:hidden');
    await user.click(button);
    expect(onOpenTemplates).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Menü' }));
    await user.click(await screen.findByRole('menuitem', { name: TITLE }));
    expect(onOpenTemplates).toHaveBeenCalledTimes(2);
  });

  // jsdom has no layout: below 430 px the „?“ button makes way, so every visible button stays 44 × 44.
  it('keeps 44 px touch targets and drops the tutorial button below 430 px', async () => {
    const user = userEvent.setup();
    render(
      <MobileTopBar
        {...baseProps}
        totalDuration={75}
        saveStatus="saved"
        onStartTutorial={() => {}}
        onOpenTemplates={() => {}}
        onUndo={() => {}}
        onRedo={() => {}}
      />,
    );
    for (const name of ['Menü', 'Tutorial starten', 'Vorlagen', 'Rückgängig', 'Wiederholen']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveClass('size-11');
      expect(button.className).not.toMatch(/(^| )max-\[\d+px\]:w-/);
    }
    expect(screen.getByRole('button', { name: 'Tutorial starten' })).toHaveClass('max-[429px]:hidden');
    expect(screen.getByText('> 60s').parentElement).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('Gespeichert')).toHaveClass('whitespace-nowrap');
    await user.click(screen.getByRole('button', { name: 'Menü' }));
    expect(await screen.findByRole('menuitem', { name: 'Tutorial starten' })).toBeInTheDocument();
  });

  it('shows neither without a handler', async () => {
    const user = userEvent.setup();
    render(<MobileTopBar {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'Vorlagen' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Menü' }));
    await screen.findByRole('menuitem', { name: 'Admin-Bereich' });
    expect(screen.queryByRole('menuitem', { name: TITLE })).toBeNull();
  });
});

describe('UploadPage header (desktop)', () => {
  it('opens the popup and keeps the typed draft through every way of closing it', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.type(screen.getByLabelText(/Titel/), 'Semesterfilm');
    await user.type(screen.getByLabelText(/Dein Name/), 'Mara');
    expect(templatesDialog()).toBeNull();

    const closers = [
      () => user.keyboard('{Escape}'),
      () => user.click(within(templatesDialog()!).getByRole('button', { name: 'Schließen' })),
      () => user.click(screen.getByTestId('templates-backdrop')),
    ];
    for (const close of closers) {
      await user.click(screen.getByRole('button', { name: 'Vorlagen' }));
      expect(within(templatesDialog()!).getByRole('heading', { name: TITLE })).toBeInTheDocument();
      await close();
      await waitFor(() => expect(templatesDialog()).toBeNull());
    }

    expect(screen.getByLabelText(/Titel/)).toHaveValue('Semesterfilm');
    expect(screen.getByLabelText(/Dein Name/)).toHaveValue('Mara');
  });

  it('stays closed while the tutorial runs', async () => {
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('button', { name: /Überspringen/ });
    await user.click(screen.getByRole('button', { name: 'Vorlagen', hidden: true }));
    expect(screen.queryByRole('heading', { name: TITLE })).toBeNull();
  });
});

describe('MobileStudio header', () => {
  it('opens the popup from button and menu without losing the unsaved draft', async () => {
    installMobileMatchMedia();
    localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, DRAFT.id);
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT, assets: [ASSET] });
    // Saving never finishes: the typed title exists only in the browser.
    vi.mocked(api.updateBeitrag).mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderApp();

    const weiter = await screen.findByRole('button', { name: 'Weiter' });
    await user.click(weiter);
    await user.type(screen.getByLabelText(/Titel/), 'Semesterfilm');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Vorlagen' }));
    expect(templatesDialog()).not.toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(templatesDialog()).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Menü' }));
    await user.click(await screen.findByRole('menuitem', { name: TITLE }));
    await user.click(within(templatesDialog()!).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(templatesDialog()).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Vorlagen' }));
    await user.click(screen.getByTestId('templates-backdrop'));
    await waitFor(() => expect(templatesDialog()).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.getByLabelText(/Titel/)).toHaveValue('Semesterfilm');
  });
});
