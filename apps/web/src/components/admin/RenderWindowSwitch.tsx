import type { AdminDashboardController } from '../../hooks/useAdminDashboardController';
import { SettingSwitch } from './SettingSwitch';

/**
 * Shared setting `renderFensterAktiv`: saves at once like the Laufzeitbalken. The time fields next to it stay part
 * of the settings form and are only shown while the window is on.
 */
export function RenderWindowSwitch({ controller }: { controller: AdminDashboardController }) {
  const { dashboard, busy, handleSavePartialSettings } = controller;
  if (!dashboard) return null;
  const { renderFensterAktiv, renderFensterStart, renderFensterEnde } = dashboard.einstellungen;

  return (
    <SettingSwitch
      label="Renderfenster"
      hint="Aus: Freigegebene Beiträge werden sofort gerendert. An: nur zwischen Start und Ende."
      checked={renderFensterAktiv}
      disabled={busy}
      onChange={(next) => {
        void handleSavePartialSettings(
          // With the stored times: a time that was typed but not saved must not linger in the hidden fields.
          { renderFensterAktiv: next, renderFensterStart, renderFensterEnde },
          next
            ? `Renderfenster eingeschaltet (${renderFensterStart}–${renderFensterEnde} Uhr).`
            : 'Renderfenster ausgeschaltet. Beiträge werden sofort gerendert.',
        );
      }}
    />
  );
}
