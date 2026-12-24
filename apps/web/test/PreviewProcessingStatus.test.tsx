import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Asset } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewProcessingStatus, summarizePreviewStates } from '../src/components/PreviewProcessingStatus';

const video = (id: string): Pick<Asset, 'id' | 'typ' | 'originalName'> => ({ id, typ: 'video', originalName: `${id}.mov` });
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** Answers `/preview/status` per asset id; a missing entry is a network error. */
let server: Record<string, unknown>;
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const box = () => screen.getByTestId('preview-processing-status');

beforeEach(() => {
  vi.useFakeTimers();
  server = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const id = /assets\/([^/]+)\/preview/.exec(String(input))![1]!;
    if (!(id in server)) throw new TypeError('offline');
    return json(server[id]);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PreviewProcessingStatus', () => {
  it('walks through waiting, converting and ready, announcing states but no percentages', async () => {
    server.a = { status: 'processing', phase: 'queued' };
    render(<PreviewProcessingStatus videos={[video('a')]} />);
    expect(box()).toHaveAttribute('data-state', 'checking');
    await tick();
    expect(box()).toHaveTextContent('Vorschau wartet auf Konvertierung…');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');

    server.a = { status: 'processing', phase: 'converting', progress: 42 };
    await tick(1500);
    expect(box()).toHaveTextContent('42 %');
    expect(screen.getByRole('progressbar', { name: 'Fortschritt der Vorschau-Konvertierung' })).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByRole('status')).toHaveTextContent(/^Vorschau wird konvertiert…$/);

    server.a = { status: 'ready' };
    await tick(1500);
    expect(box()).toHaveAttribute('data-state', 'ready');
    expect(screen.queryByRole('progressbar')).toBeNull();
    const calls = vi.mocked(globalThis.fetch).mock.calls.length;
    await tick(10_000);
    expect(globalThis.fetch).toHaveBeenCalledTimes(calls);
  });

  it('combines several videos and ignores images', async () => {
    server.a = { status: 'direct' };
    server.b = { status: 'processing', phase: 'converting', progress: 50 };
    render(<PreviewProcessingStatus videos={[video('a'), 'b', { ...video('img'), typ: 'bild' }]} />);
    await tick();
    expect(box()).toHaveTextContent('1 von 2 bereit');
    expect(box()).toHaveTextContent('75 %');

    server.b = { status: 'failed' };
    await tick(1500);
    expect(box()).toHaveTextContent('1 von 2 Vorschauen fehlgeschlagen');
  });

  it('names a failed video, and hides or skips what is not needed', async () => {
    server.a = { status: 'failed' };
    server.b = { status: 'ready' };
    const { rerender, container } = render(<PreviewProcessingStatus videos={[video('a')]} />);
    await tick();
    expect(box()).toHaveTextContent('a.mov: Der Server konnte daraus keine Browser-Vorschau erstellen.');
    rerender(<PreviewProcessingStatus videos={[video('b')]} hideWhenReady />);
    await tick();
    expect(box()).toHaveAttribute('data-state', 'ready');
    expect(box().children).toHaveLength(1);
    rerender(<PreviewProcessingStatus videos={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers a retry when the server cannot be reached', async () => {
    render(<PreviewProcessingStatus videos={[video('a')]} />);
    await tick(5000);
    expect(box()).toHaveAttribute('data-state', 'unreachable');
    server.a = { status: 'ready' };
    fireEvent.click(screen.getByRole('button', { name: 'Erneut prüfen' }));
    await tick();
    expect(box()).toHaveAttribute('data-state', 'ready');
  });

  it('shows no percentage the server did not report', () => {
    expect(summarizePreviewStates({ a: { status: 'processing', phase: 'converting' } })).toMatchObject({ state: 'converting' });
    expect(summarizePreviewStates({ a: { status: 'processing', phase: 'converting' } }).progress).toBeUndefined();
    expect(summarizePreviewStates({ a: { status: 'unknown' }, b: { status: 'ready' } }).state).toBe('checking');
  });
});
