import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Asset, Beitrag, BeitragDetailResponse, Clip } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { MobileSubmitSheet } from '../src/components/mobile/MobileSubmitSheet';
import { MOBILE_DRAFT_STORAGE_KEY } from '../src/hooks/useStudioController';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    getPublicEinstellungen: vi.fn(),
    createBeitrag: vi.fn(),
    getBeitrag: vi.fn(),
    updateBeitrag: vi.fn(),
    einreichen: vi.fn(),
  };
});

const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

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

const CLIP: Clip = {
  id: 'clip-1',
  assetId: ASSET.id,
  bereich: 1,
  projektion: 'monitor',
  start: 0,
  dauer: 10,
  einpassung: 'füllen',
  versatz: { x: 0, y: 0 },
};

const TITEL_FEHLT = 'Bitte gib einen Titel an.';
const NAME_FEHLT = 'Bitte gib deinen Namen an.';
const CLIP_FEHLT = 'Bitte füge mindestens einen Clip in die Timeline ein.';

function draft(overrides: Partial<Beitrag> = {}): BeitragDetailResponse {
  return {
    beitrag: {
      id: 'b-1',
      titel: '',
      einreicherName: '',
      status: 'entwurf',
      erstelltAm: '2026-12-09T10:00:00.000Z',
      aktualisiertAm: '2026-12-09T10:00:00.000Z',
      timeline: { version: 1, clips: [CLIP] },
      renderStatus: 'ausstehend',
      sofortRendern: false,
      dauer: 10,
      ...overrides,
    },
    assets: [ASSET],
  } as BeitragDetailResponse;
}

const titel = () => screen.getByLabelText('Titel *');
const name = () => screen.getByLabelText('Dein Name *');

async function openSheet() {
  fireEvent.click(await screen.findByRole('button', { name: 'Weiter' }));
  await screen.findByRole('dialog', { name: 'Beitrag einreichen' });
}

async function openWithDraft(overrides: Partial<Beitrag> = {}) {
  localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
  vi.mocked(api.getBeitrag).mockResolvedValue(draft(overrides));
  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );
  await waitFor(() => expect(api.getBeitrag).toHaveBeenCalled());
  await act(async () => {});
  await openSheet();
}

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
  });
}

async function closeSheet() {
  fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  vi.mocked(api.getPublicEinstellungen).mockResolvedValue({
    bezelPx: 99,
    fps: 30,
  } as Awaited<ReturnType<typeof api.getPublicEinstellungen>>);
  vi.mocked(api.updateBeitrag).mockResolvedValue(draft());
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  if (originalMatchMedia === undefined) {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  } else {
    window.matchMedia = originalMatchMedia;
  }
});

describe('MobileSubmitSheet', () => {
  it('shows missing fields only at the field, focuses the first one and keeps the focus while typing', async () => {
    await openWithDraft();
    expect(titel()).not.toHaveAttribute('aria-describedby');
    await submit();

    await waitFor(() => expect(titel()).toHaveFocus());
    expect(screen.getAllByText(TITEL_FEHLT)).toHaveLength(1);
    expect(titel()).toHaveAttribute('aria-invalid', 'true');
    expect(titel()).toHaveAccessibleDescription(TITEL_FEHLT);
    expect(name()).toHaveAccessibleDescription(NAME_FEHLT);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.change(titel(), { target: { value: 'S' } });
    expect(screen.queryByText(TITEL_FEHLT)).not.toBeInTheDocument();
    expect(screen.getByText(NAME_FEHLT)).toBeInTheDocument();
    expect(titel()).toHaveFocus();
  });

  it('focuses the name when only the name is missing', async () => {
    await openWithDraft({ titel: 'Sommer' });
    await submit();
    await waitFor(() => expect(name()).toHaveFocus());
  });

  it('focuses the Abspielzeitraum and links its error to both dates', async () => {
    await openWithDraft({
      titel: 'Sommer',
      einreicherName: 'Mara',
      abspielVon: '2099-02-02',
      abspielBis: '2099-02-01',
    });
    await submit();

    const von = screen.getByLabelText('von');
    await waitFor(() => expect(von).toHaveFocus());
    for (const field of [von, screen.getByLabelText('bis')]) {
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAttribute('aria-describedby', 'mobile-range-error');
    }
    expect(document.getElementById('mobile-range-error')).not.toBeEmptyDOMElement();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('drops field errors when the sheet closes', async () => {
    await openWithDraft();
    await submit();
    expect(await screen.findByText(TITEL_FEHLT)).toBeInTheDocument();

    await closeSheet();
    await openSheet();
    expect(screen.queryByText(TITEL_FEHLT)).not.toBeInTheDocument();
    expect(screen.queryByText(NAME_FEHLT)).not.toBeInTheDocument();
  });

  it('names a missing clip in the footer only until the timeline has one', () => {
    const sheet = (clipCount: number) => (
      <MemoryRouter>
        <MobileSubmitSheet
          open
          onOpenChange={vi.fn()}
          clipCount={clipCount}
          totalDuration={0}
          hasFullWallClips={false}
          titel="Sommer"
          einrichterName="Mara"
          kontakt=""
          abspielVon=""
          abspielBis=""
          onChangeTitel={vi.fn()}
          onChangeName={vi.fn()}
          onChangeKontakt={vi.fn()}
          onChangeAbspielVon={vi.fn()}
          onChangeAbspielBis={vi.fn()}
          busy={false}
          hasActiveUploads={false}
          saveStatus="idle"
          submitError={null}
          fieldErrors={{ timeline: CLIP_FEHLT }}
          onSubmit={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(sheet(0));
    expect(screen.getByRole('alert')).toHaveTextContent(CLIP_FEHLT);
    rerender(sheet(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a server error in the footer until a field changes or the sheet closes', async () => {
    vi.mocked(api.einreichen).mockRejectedValue(new Error('kaputt'));
    await openWithDraft({ titel: 'Sommer', einreicherName: 'Mara' });
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Einreichen fehlgeschlagen.');

    fireEvent.change(titel(), { target: { value: 'Sommer 2' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await submit();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await closeSheet();
    await openSheet();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('uses the shared contact placeholder', async () => {
    await openWithDraft();
    expect(screen.getByLabelText('Kontakt (optional)')).toHaveAttribute(
      'placeholder',
      'E-Mail oder Telefon für Rückfragen',
    );
  });
});
