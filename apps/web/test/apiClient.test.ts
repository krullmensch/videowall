import { afterEach, describe, expect, it, vi } from 'vitest';
import { zurueckziehen } from '../src/api/client';

describe('zurueckziehen', () => {
  afterEach(() => vi.restoreAllMocks());

  it('schickt expectedStatus nur, wenn gesetzt', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"ok":true}'));
    await zurueckziehen('b-1', 'entwurf');
    await zurueckziehen('b-1');
    expect(fetchSpy.mock.calls[0]![1]!.body).toBe('{"expectedStatus":"entwurf"}');
    expect(fetchSpy.mock.calls[1]![1]!.body).toBeUndefined();
  });
});
