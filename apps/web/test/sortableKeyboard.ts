import { act, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';

/** jsdom has no layout: stack the list rows 100 px apart, then move one down with the keyboard sensor. */
export async function keyboardDragDown(handle: HTMLElement) {
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const row = this.closest('li');
    const top = row ? Array.from(row.parentElement!.children).indexOf(row) * 100 : 0;
    return { x: 0, y: top, top, left: 0, width: 300, height: 90, right: 300, bottom: top + 90 } as DOMRect;
  });
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  try {
    handle.focus();
    fireEvent.keyDown(handle, { code: 'Space' });
    await settle();
    fireEvent.keyDown(document, { code: 'ArrowDown' });
    await settle();
    fireEvent.keyDown(document, { code: 'Space' });
    await settle();
  } finally {
    rect.mockRestore();
  }
}
