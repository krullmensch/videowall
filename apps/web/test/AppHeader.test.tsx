import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  const pending = () => vi.fn(() => new Promise<never>(() => {}));
  return { ...actual, getPublicEinstellungen: pending(), getBeitrag: pending() };
});

function nav(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  return within(screen.getByRole('navigation', { name: 'Hauptnavigation' }));
}

describe('App header', () => {
  it.each(['/', '/beitrag/x'])('offers only "Admin-Bereich" on %s', (path) => {
    const header = nav(path);
    expect(header.getAllByRole('link')).toHaveLength(1);
    expect(header.getByRole('link', { name: 'Admin-Bereich' })).toHaveAttribute('href', '/admin');
    expect(header.queryByRole('link', { name: 'Beitrag einreichen' })).toBeNull();
    expect(header.queryByRole('link', { name: 'Upload-Bereich' })).toBeNull();
  });

  it('offers only "Upload-Bereich" on /admin', () => {
    const header = nav('/admin');
    expect(header.getAllByRole('link')).toHaveLength(1);
    expect(header.getByRole('link', { name: 'Upload-Bereich' })).toHaveAttribute('href', '/');
  });
});
