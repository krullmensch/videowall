import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Asset, Timeline } from '@videowand/shared';
import { describe, expect, it, vi } from 'vitest';
import { TimelineEditor } from '../src/components/TimelineEditor';

function asset(id: string, typ: 'bild' | 'video' = 'bild', dauer?: number): Asset {
  return {
    id,
    beitragId: 'b1',
    originalName: `${id}.${typ === 'bild' ? 'png' : 'mp4'}`,
    typ,
    mimeType: typ === 'bild' ? 'image/png' : 'video/mp4',
    breite: 1080,
    hoehe: 1920,
    dauer,
    groesseBytes: 1000,
    pfad: `/x/${id}`,
    erstelltAm: '2026-01-01T00:00:00Z',
  };
}

const empty: Timeline = { version: 1, clips: [] };

describe('TimelineEditor', () => {
  it('zeigt alle vier Spuren', () => {
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    for (const label of ['Ganze Wand', 'Monitor 1', 'Monitor 2', 'Monitor 3']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('verteilt ein Bild über die ganze Wand', async () => {
    const onChange = vi.fn();
    render(<TimelineEditor timeline={empty} assets={[asset('a1')]} bezelPx={99} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Querformat über alle drei verteilen' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const next: Timeline = onChange.mock.calls[0][0];
    expect(next.clips).toHaveLength(1);
    expect(next.clips[0]).toMatchObject({
      bereich: 'alle',
      einpassung: 'füllen',
      dauer: 30,
      assetId: 'a1',
    });
  });

  it('legt drei Hochformate mit gleicher Mindestdauer an', async () => {
    const onChange = vi.fn();
    const assets = [asset('a1', 'video', 12), asset('a2'), asset('a3', 'video', 20)];
    render(<TimelineEditor timeline={empty} assets={assets} bezelPx={99} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Drei Hochformate nebeneinander' }));
    const next: Timeline = onChange.mock.calls[0][0];
    expect(next.clips.map((c) => c.bereich)).toEqual([1, 2, 3]);
    expect(new Set(next.clips.map((c) => c.dauer))).toEqual(new Set([12]));
    expect(next.clips.every((c) => c.start === 0)).toBe(true);
  });

  it('lehnt Änderungen mit Überschneidung ab und zeigt eine Konfliktmeldung', async () => {
    const onChange = vi.fn();
    const timeline: Timeline = {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'a1', bereich: 1, start: 0, dauer: 10, einpassung: 'füllen' },
        { id: 'c2', assetId: 'a2', bereich: 2, start: 0, dauer: 10, einpassung: 'füllen' },
      ],
    };
    render(
      <TimelineEditor
        timeline={timeline}
        assets={[asset('a1'), asset('a2')]}
        bezelPx={99}
        onChange={onChange}
      />,
    );
    await userEvent.click(screen.getByText('a1.png'));

    // Wechsel auf „Ganze Wand“ kollidiert mit Monitor 2
    fireEvent.change(screen.getByLabelText('Bereich'), { target: { value: 'alle' } });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Konflikt: Clips dürfen sich auf demselben Bereich oder mit „Ganze Wand“ nicht überschneiden.',
    );

    // Gültige Änderung geht durch
    fireEvent.change(screen.getByLabelText('Startzeit (Sekunden)'), { target: { value: '12' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].clips[0].start).toBe(12);
  });

  it('blendet im Lesemodus Bearbeitungselemente aus', async () => {
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 1, start: 0, dauer: 10, einpassung: 'füllen' }],
    };
    render(<TimelineEditor timeline={timeline} assets={[asset('a1')]} bezelPx={99} readOnly />);
    expect(screen.queryByRole('button', { name: /Querformat über alle drei/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Drei Hochformate/ })).toBeNull();
    await userEvent.click(screen.getByText('a1.png'));
    expect(screen.queryByRole('button', { name: 'Clip entfernen' })).toBeNull();
    expect(screen.queryByLabelText('Startzeit (Sekunden)')).toBeNull();
    expect(within(screen.getByLabelText('Zeitleiste')).queryAllByText('+')).toHaveLength(0);
  });
});
