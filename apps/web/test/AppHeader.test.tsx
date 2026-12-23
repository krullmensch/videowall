import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  const pending = () => vi.fn(() => new Promise<never>(() => {}));
  return { ...actual, getPublicEinstellungen: pending(), getBeitrag: pending() };
});

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('App header', () => {
  it.each(['/', '/beitrag/x'])('shows no navigation and no admin link in the header on %s', (path) => {
    renderAt(path);
    expect(screen.queryByRole('navigation', { name: 'Hauptnavigation' })).toBeNull();
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: /Admin/ })).toBeNull();
  });

  it('offers only "Upload-Bereich" on /admin', () => {
    renderAt('/admin');
    const header = within(screen.getByRole('navigation', { name: 'Hauptnavigation' }));
    expect(header.getAllByRole('link')).toHaveLength(1);
    expect(header.getByRole('link', { name: 'Upload-Bereich' })).toHaveAttribute('href', '/');
  });
});
