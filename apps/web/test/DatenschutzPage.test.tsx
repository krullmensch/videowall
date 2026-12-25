import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('Datenschutz', () => {
  it('rendert die Entwurfsseite unter /datenschutz', () => {
    renderAt('/datenschutz');
    expect(screen.getByRole('heading', { level: 1, name: 'Datenschutz' })).toBeInTheDocument();
    expect(
      screen.getByText('Entwurf – Freigabe durch den Datenschutz der Hochschule ausstehend'),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/videowand\.tutorial\.v1/).length).toBeGreaterThan(0);
    expect(screen.getByText(/verwirf ihn über „Entwurf verwerfen“, bevor du/)).toBeInTheDocument();
  });

  it('verlinkt die Seite unten auf der Einreichen-Seite', () => {
    renderAt('/');
    expect(screen.getByRole('link', { name: 'Datenschutz' })).toHaveAttribute('href', '/datenschutz');
  });
});
