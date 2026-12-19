import { render, screen } from '@testing-library/react';
import { MobileToolDock } from '../src/components/mobile/MobileToolDock';

describe('MobileToolDock', () => {
  it('zeigt im Layout-Button ein Drei-Screens-Icon (SVG mit genau drei Rechtecken)', () => {
    render(
      <MobileToolDock
        activeSheet={null}
        activeUploadCount={0}
        layoutHint=""
        canEdit
        onOpenMedia={() => {}}
        onOpenLayout={() => {}}
        onOpenEdit={() => {}}
      />,
    );

    const layoutButton = screen.getByRole('button', { name: /Layout/ });
    const svg = layoutButton.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg!.querySelectorAll('rect')).toHaveLength(3);
    // Gleiche Icon-Größe wie die anderen Dock-Buttons (size-5).
    expect(svg!.getAttribute('class')).toContain('size-5');
  });
});
