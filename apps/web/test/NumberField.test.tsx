import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NumberField } from '../src/components/ui/NumberField';

function Harness({ onCommit, start = 12 }: { onCommit: (n: number) => void; start?: number }) {
  const [value, setValue] = useState(start);
  return (
    <NumberField
      aria-label="Dauer"
      value={value}
      min={0.1}
      max={100}
      step={0.1}
      onCommit={(n) => {
        onCommit(n);
        setValue(n);
      }}
    />
  );
}

const field = () => screen.getByRole('spinbutton', { name: 'Dauer' });

describe('NumberField', () => {
  it('lässt sich leeren und neu tippen, ohne Zwischenwerte zu übernehmen', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Harness onCommit={onCommit} />);
    await user.click(field());
    await user.keyboard('{End}{Backspace}{Backspace}');
    expect(field()).toHaveValue('');
    await user.keyboard('6');
    expect(onCommit).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(onCommit.mock.calls).toEqual([[6]]);
    expect(field()).toHaveValue('6');
  });

  it('übernimmt beim Verlassen, versteht Komma und begrenzt den Bereich', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Harness onCommit={onCommit} />);
    await user.clear(field());
    await user.type(field(), '7,5');
    await user.tab();
    await user.clear(field());
    await user.type(field(), '500');
    await user.tab();
    expect(onCommit.mock.calls).toEqual([[7.5], [100]]);
  });

  it('stellt bei Escape und ungültiger Eingabe den Wert wieder her', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Harness onCommit={onCommit} />);
    await user.clear(field());
    await user.keyboard('9{Escape}');
    expect(field()).toHaveValue('12');
    await user.clear(field());
    await user.tab();
    expect(field()).toHaveValue('12');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('schreibt beim Wechsel des Clips in den bearbeiteten Clip und verliert beim Schließen nichts', async () => {
    const user = userEvent.setup();
    const a = vi.fn();
    const b = vi.fn();
    const { rerender, unmount } = render(<NumberField aria-label="Dauer" value={12} onCommit={a} />);
    await user.clear(field());
    await user.keyboard('6');
    rerender(<NumberField aria-label="Dauer" value={8} onCommit={b} />);
    await user.tab();
    expect(a).toHaveBeenCalledWith(6);
    expect(b).not.toHaveBeenCalled();
    await user.clear(field());
    await user.keyboard('5');
    unmount();
    expect(b).toHaveBeenCalledWith(5);
  });

  it('ändert mit den Pfeiltasten sofort', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Harness onCommit={onCommit} />);
    await user.click(field());
    await user.keyboard('{ArrowUp}{ArrowDown}');
    expect(onCommit.mock.calls).toEqual([[12.1], [12]]);
  });
});
