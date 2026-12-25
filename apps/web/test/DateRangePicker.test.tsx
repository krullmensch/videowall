import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { localIsoDate } from '@videowand/shared';
import { DateRangePicker } from '../src/components/DateRangePicker';
import { adminMobileUi } from '../src/components/admin/mobile/adminMobileUi';
import { cn, ui } from '../src/lib/ui';

type Range = { von: string; bis: string };

function Harness({
  initial = { von: '', bis: '' },
  spy,
}: {
  initial?: Range;
  spy: (next: Range) => void;
}) {
  const [range, setRange] = useState(initial);
  return (
    <DateRangePicker
      idPrefix="t"
      von={range.von}
      bis={range.bis}
      onChange={(next) => {
        spy(next);
        setRange(next);
      }}
    />
  );
}

const von = () => screen.getByRole('textbox', { name: 'Anfangsdatum' }) as HTMLInputElement;
const bis = () => screen.getByRole('textbox', { name: 'Enddatum' }) as HTMLInputElement;
const dialog = () => screen.queryByRole('dialog', { name: 'Abspielzeitraum wählen' });

describe('DateRangePicker', () => {
  it('zeigt gültige ISO-Props als TT.MM.JJJJ und setzt ids', () => {
    render(<DateRangePicker idPrefix="x" von="2027-01-05" bis="2027-01-08" onChange={() => {}} />);
    expect(von()).toHaveValue('05.01.2027');
    expect(bis()).toHaveValue('08.01.2027');
    expect(von()).toHaveAttribute('id', 'x-von');
    expect(bis()).toHaveAttribute('id', 'x-bis');
    expect(von()).toHaveAttribute('placeholder', 'TT.MM.JJJJ');
  });

  it('übernimmt getipptes deutsches und ISO-Datum normalisiert', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness spy={spy} />);
    await user.type(von(), '15.01.2027');
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-15', bis: '' });
    await user.type(bis(), '2027-01-20');
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-15', bis: '2027-01-20' });
    expect(bis()).toHaveValue('20.01.2027');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('übernimmt kurze Formen (D.M.JJJJ) bei Enter', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness spy={spy} />);
    await user.type(von(), '5.1.2027{Enter}');
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-05', bis: '' });
    expect(von()).toHaveValue('05.01.2027');
  });

  it('lehnt ungültige Kalenderdaten ab', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness spy={spy} />);
    await user.type(von(), '31.02.2027');
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte gültiges Datum im Format TT.MM.JJJJ eingeben.');
    expect(spy).not.toHaveBeenCalled();
    await user.clear(von());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('zeigt Fehler bei Eingabe-Fehlern nach Blur', async () => {
    const user = userEvent.setup();
    render(<Harness spy={vi.fn()} />);
    await user.type(bis(), 'abc');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte gültiges Datum');
  });

  it('leeren der Eingabe committet leeren Wert', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '2027-01-08' }} spy={spy} />);
    await user.clear(bis());
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-05', bis: '' });
  });

  it('zeigt Fehler, wenn getipptes Enddatum vor Anfangsdatum liegt', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-20', bis: '' }} spy={spy} />);
    await user.type(bis(), '10.01.2027');
    expect(screen.getByRole('alert')).toHaveTextContent('Enddatum darf nicht vor dem Anfangsdatum liegen.');
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-20', bis: '2027-01-10' });
  });

  it('zeigt Reihenfolge-Fehler auch bei von nach bis (von zuerst geändert)', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '2027-01-10' }} spy={vi.fn()} />);
    await user.clear(von());
    await user.type(von(), '20.01.2027');
    expect(screen.getByRole('alert')).toHaveTextContent('Enddatum darf nicht vor dem Anfangsdatum liegen.');
    await user.clear(von());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('synchronisiert Eingabetext bei externer Prop-Änderung', () => {
    const { rerender } = render(<DateRangePicker von="2027-01-05" bis="2027-01-08" onChange={() => {}} />);
    rerender(<DateRangePicker von="2028-03-01" bis="" onChange={() => {}} />);
    expect(von()).toHaveValue('01.03.2028');
    expect(bis()).toHaveValue('');
  });

  it('öffnet Kalender per Fokus ohne den Fokus zu stehlen', async () => {
    const user = userEvent.setup();
    render(<Harness spy={vi.fn()} />);
    expect(dialog()).toBeNull();
    await user.click(von());
    expect(dialog()).toBeInTheDocument();
    expect(von()).toHaveFocus();
    await user.keyboard('1');
    expect(von()).toHaveValue('1');
  });

  it('öffnet und schließt Kalender per Button', async () => {
    const user = userEvent.setup();
    render(<Harness spy={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Kalender öffnen' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(dialog()).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(toggle);
    expect(dialog()).toBeNull();
  });

  it('disabled öffnet nichts', async () => {
    const user = userEvent.setup();
    render(<DateRangePicker von="" bis="" onChange={() => {}} disabled />);
    expect(von()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Kalender öffnen' })).toBeDisabled();
    await user.click(von());
    expect(dialog()).toBeNull();
  });

  it('zeigt deutsche Monate und Montag-zuerst-Wochentage, navigiert Monate', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '' }} spy={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    const dlg = dialog()!;
    expect(dlg).toHaveTextContent('Januar 2027');
    expect(dlg.textContent).toMatch(/MoDiMiDoFrSaSo/);
    await user.click(screen.getByRole('button', { name: 'Nächster Monat' }));
    expect(dlg).toHaveTextContent('Februar 2027');
    await user.click(screen.getByRole('button', { name: 'Vorheriger Monat' }));
    await user.click(screen.getByRole('button', { name: 'Vorheriger Monat' }));
    expect(dlg).toHaveTextContent('Dezember 2026');
    await user.click(screen.getByRole('button', { name: 'Nächster Monat' }));
    await user.click(screen.getByRole('button', { name: 'Nächster Monat' }));
    expect(dlg).toHaveTextContent('Februar 2027');
  });

  it('wählt Start und Ende per Klick und schließt', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '2027-01-08' }} spy={spy} />);
    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    await user.click(screen.getByRole('button', { name: '15.01.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-15', bis: '' });
    expect(dialog()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '15.01.2027' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '20.01.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-15', bis: '2027-01-20' });
    expect(dialog()).toBeNull();
    expect(von()).toHaveValue('15.01.2027');
    expect(bis()).toHaveValue('20.01.2027');
  });

  it('ordnet umgekehrten zweiten Klick als [min, max] und erlaubt 1-Tages-Zeitraum', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '' }} spy={spy} />);
    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    await user.click(screen.getByRole('button', { name: 'Nächster Monat' }));
    await user.click(screen.getByRole('button', { name: '18.02.2027' }));
    await user.click(screen.getByRole('button', { name: '12.02.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-02-12', bis: '2027-02-18' });
    expect(dialog()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    await user.click(screen.getByRole('button', { name: '03.02.2027' }));
    await user.click(screen.getByRole('button', { name: '03.02.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-02-03', bis: '2027-02-03' });
    expect(dialog()).toBeNull();
  });

  it('Zurücksetzen leert den Zeitraum', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '2027-01-08' }} spy={spy} />);
    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    await user.click(screen.getByRole('button', { name: 'Zurücksetzen' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '', bis: '' });
    expect(von()).toHaveValue('');
    expect(bis()).toHaveValue('');
  });

  it('Escape, Schließen und Außenklick schließen den Kalender', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <button type="button">außen</button>
        <Harness spy={vi.fn()} />
      </div>,
    );
    await user.click(von());
    expect(dialog()).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(dialog()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    await user.click(screen.getByRole('button', { name: 'Schließen' }));
    expect(dialog()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Kalender öffnen' }));
    expect(dialog()).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'außen' }));
    expect(dialog()).toBeNull();
  });

  it('über das Enddatum geöffnet setzt der erste Klick das Enddatum und behält das Startdatum', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '' }} spy={spy} />);
    await user.click(bis());
    await user.click(screen.getByRole('button', { name: '20.01.2027' }));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-05', bis: '2027-01-20' });
    expect(dialog()).toBeNull();
  });

  it('wechselt bei offenem Kalender mit dem Feld zwischen Start- und Endauswahl', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '2027-01-08' }} spy={spy} />);
    await user.click(von());
    await user.click(bis());
    await user.click(screen.getByRole('button', { name: '20.01.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-05', bis: '2027-01-20' });

    await user.click(bis());
    await user.click(von());
    await user.click(screen.getByRole('button', { name: '12.01.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-12', bis: '' });
  });

  it('nimmt ein kurz getipptes Startdatum als Anker, wenn danach das Enddatum gewählt wird', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '2027-01-05', bis: '' }} spy={spy} />);
    await user.clear(von());
    await user.type(von(), '9.1.2027');
    await user.click(bis());
    await user.click(screen.getByRole('button', { name: '20.01.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-09', bis: '2027-01-20' });
  });

  it('ohne Startdatum wählt der erste Klick auch über das Enddatum den Start', async () => {
    const spy = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ von: '', bis: '2027-01-08' }} spy={spy} />);
    await user.click(bis());
    await user.click(screen.getByRole('button', { name: '03.01.2027' }));
    expect(spy).toHaveBeenLastCalledWith({ von: '2027-01-03', bis: '' });
  });

  it('meldet ein vergangenes Enddatum nur mit disallowPastEnd', () => {
    const { rerender } = render(<DateRangePicker von="2020-01-01" bis="2020-01-02" onChange={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<DateRangePicker von="2020-01-01" bis="2020-01-02" onChange={() => {}} disallowPastEnd />);
    expect(screen.getByRole('alert')).toHaveTextContent('Das Enddatum liegt in der Vergangenheit');
    expect(bis()).toHaveAttribute('aria-invalid', 'true');
    rerender(<DateRangePicker von="2020-01-01" bis={localIsoDate()} onChange={() => {}} disallowPastEnd />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Fokusstil der Felder', () => {
  it.each([ui.input, ui.inputSm, ui.select, ui.selectSm, adminMobileUi.input, adminMobileUi.select])(
    'bleibt auch mit rotem Fehlerrahmen sichtbar',
    (recipe) => {
      const classes = cn(recipe, 'border-red-400/70').split(' ');
      expect(classes).toEqual(
        expect.arrayContaining([
          'border-red-400/70',
          'focus:border-white/50',
          'focus:ring-2',
          'focus:ring-white/50',
          'aria-invalid:focus:border-red-400',
        ]),
      );
    },
  );
});
