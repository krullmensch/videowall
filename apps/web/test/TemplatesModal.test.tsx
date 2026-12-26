import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { TemplatesModal } from '../src/components/TemplatesModal';
import { clearToasts, Toaster } from '../src/components/ui/Toaster';
import { AGENT_STANDARD_PROMPT } from '../src/config/agentPrompt';
import { WALL_TEMPLATE_ITEMS } from '../src/config/templates';

const dialog = () => screen.getByRole('dialog');
const copyButton = () => within(dialog()).getByRole('button', { name: /Prompt kopieren|Kopiert/ });
const promptField = () => within(dialog()).getByRole<HTMLTextAreaElement>('textbox', { name: /Standard-Prompt/ });

/** Call after `userEvent.setup()`, which installs its own clipboard stub. */
function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

/** jsdom has no `execCommand`; records what was selected at the moment of the copy. */
function stubExecCommand(result: boolean) {
  const copied: string[] = [];
  const execCommand = vi.fn(() => {
    const field = document.activeElement as HTMLTextAreaElement;
    copied.push(field.value.slice(field.selectionStart, field.selectionEnd));
    return result;
  });
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
  return { execCommand, copied };
}

function renderModal(onClose = vi.fn()) {
  render(
    <>
      <TemplatesModal open onClose={onClose} />
      <Toaster />
    </>,
  );
  return onClose;
}

afterEach(() => {
  delete (document as { execCommand?: unknown }).execCommand;
});

beforeEach(() => {
  clearToasts();
});

describe('TemplatesModal', () => {
  it('renders nothing while closed', () => {
    render(<TemplatesModal open={false} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).toBe('');
  });

  it('is a modal dialog showing the fixed wall specs and software guidance', () => {
    renderModal();
    expect(dialog()).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog()).getByRole('heading', { name: 'Vorlagen & KI-Prompt' })).toBeInTheDocument();
    const specs = within(dialog()).getByRole('list', { name: 'Eckdaten' }).textContent;
    for (const spec of ['3438 × 1920 px', '1080 × 1920 px', '99 px', '30 fps', 'Kein Ton', '60 s']) {
      expect(specs).toContain(spec);
    }
    const text = dialog().textContent;
    for (const software of ['Adobe', 'DaVinci Resolve', 'Affinity']) expect(text).toContain(software);
  });

  it('never mentions Canva', () => {
    renderModal();
    expect(dialog().textContent).not.toMatch(/canva/i);
    expect(dialog().innerHTML).not.toMatch(/canva/i);
    expect(AGENT_STANDARD_PROMPT).not.toMatch(/canva/i);
    expect(JSON.stringify(WALL_TEMPLATE_ITEMS)).not.toMatch(/canva/i);
  });

  it('offers all four static files as downloads', () => {
    renderModal();
    const links = within(dialog()).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/templates/videowand-3438x1920-overlay.png',
      '/templates/videowand-einzelmonitor-1080x1920.png',
      '/templates/videowand-3438x1920-vorlage.svg',
      '/templates/videowand-3438x1920-vorlage.psd',
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute('download');
      const file = resolve(__dirname, '../public', `.${link.getAttribute('href')}`);
      expect(existsSync(file), file).toBe(true);
    }
  });

  it('shows the standard prompt', () => {
    renderModal();
    expect(promptField()).toHaveValue(AGENT_STANDARD_PROMPT);
    expect(promptField()).toHaveAttribute('readonly');
  });

  it('points DaVinci users to the PNG, since the PSD preview is opaque', () => {
    renderModal();
    expect(dialog().textContent).toContain('Für DaVinci-Overlay besser das PNG verwenden');
  });

  it('returns to „Prompt kopieren“ after about 2.5 s', async () => {
    vi.useFakeTimers();
    try {
      setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
      renderModal();
      await act(async () => {
        fireEvent.click(copyButton());
      });
      act(() => {
        vi.advanceTimersByTime(2400);
      });
      expect(copyButton()).toHaveTextContent('Kopiert');
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(copyButton()).toHaveTextContent('Prompt kopieren');
    } finally {
      vi.useRealTimers();
    }
  });

  it('copies the prompt and confirms it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    renderModal();
    await user.click(copyButton());
    expect(writeText).toHaveBeenCalledWith(AGENT_STANDARD_PROMPT);
    expect(copyButton()).toHaveTextContent('Kopiert');
    expect(screen.getByText('Prompt kopiert')).toBeInTheDocument();
  });

  it.each([
    ['is unavailable (plain HTTP)', undefined],
    ['denies access', { writeText: vi.fn().mockRejectedValue(new Error('NotAllowedError')) }],
  ])('falls back to execCommand when the clipboard API %s', async (_label, clipboard) => {
    const user = userEvent.setup();
    setClipboard(clipboard);
    const { execCommand, copied } = stubExecCommand(true);
    renderModal();
    await user.click(copyButton());
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copied).toEqual([AGENT_STANDARD_PROMPT]);
    expect(copyButton()).toHaveTextContent('Kopiert');
  });

  it.each([
    ['refuses', () => stubExecCommand(false)],
    ['does not exist', () => undefined],
  ])('asks for a manual copy when the fallback %s', async (_label, arrange) => {
    const user = userEvent.setup();
    setClipboard(undefined);
    arrange();
    renderModal();
    await user.click(copyButton());
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('manuell kopieren');
    expect(copyButton()).toHaveTextContent('Prompt kopieren');
    // The text stays selected, ready for Ctrl+C or the touch menu.
    expect(promptField().selectionStart).toBe(0);
    expect(promptField().selectionEnd).toBe(AGENT_STANDARD_PROMPT.length);
  });

  it('closes on Escape, on the close button and on a backdrop click', async () => {
    const user = userEvent.setup();
    const onClose = renderModal();

    await act(() => user.keyboard('{Escape}'));
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(within(dialog()).getByRole('button', { name: 'Schließen' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    await user.click(screen.getByTestId('templates-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('forgets the copy confirmation after closing', async () => {
    const user = userEvent.setup();
    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    const { rerender } = render(<TemplatesModal open onClose={() => {}} />);
    await user.click(copyButton());
    rerender(<TemplatesModal open={false} onClose={() => {}} />);
    rerender(<TemplatesModal open onClose={() => {}} />);
    expect(copyButton()).toHaveTextContent('Prompt kopieren');
  });
});
