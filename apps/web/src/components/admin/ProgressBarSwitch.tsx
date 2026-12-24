import type { AdminDashboardController } from '../../hooks/useAdminDashboardController';
import { SettingSwitch } from './SettingSwitch';

/** Shared setting `laufzeitbalken`: saves at once and leaves other unsaved settings as drafts. */
export function ProgressBarSwitch({ controller }: { controller: AdminDashboardController }) {
  const { dashboard, busy, handleSavePartialSettings } = controller;
  // Older servers do not send the field: the bar is on there.
  const enabled = dashboard?.einstellungen.laufzeitbalken ?? true;

  return (
    <SettingSwitch
      label="Laufzeitbalken"
      hint="Zeigt am unteren Rand der Wand, wie lange ein Beitrag noch läuft."
      checked={enabled}
      disabled={busy}
      onChange={(next) => {
        void handleSavePartialSettings(
          { laufzeitbalken: next },
          next ? 'Laufzeitbalken eingeschaltet.' : 'Laufzeitbalken ausgeschaltet.',
        );
      }}
    />
  );
}
