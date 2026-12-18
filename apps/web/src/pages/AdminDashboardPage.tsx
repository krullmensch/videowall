import { AdminDashboardDesktop } from '../components/admin/AdminDashboardDesktop';
import { AdminMobileShell } from '../components/admin/mobile/AdminMobileShell';
import { useAdminDashboardController } from '../hooks/useAdminDashboardController';
import { useIsMobile } from '../hooks/useIsMobile';
import { AdminLoginPage } from './AdminLoginPage';

export function AdminDashboardPage() {
  const isMobile = useIsMobile();
  const controller = useAdminDashboardController();
  const { authState, dashboard, handleLoggedIn } = controller;

  if (authState === 'checking') {
    return (
      <main className="p-6 text-[13px] text-zinc-400">
        Prüfe Anmeldung…
      </main>
    );
  }

  if (authState === 'unauthenticated') {
    return <AdminLoginPage onLoggedIn={handleLoggedIn} />;
  }

  if (!dashboard) {
    return (
      <main className="p-6 text-[13px] text-zinc-400">
        Lade Verwaltung…
      </main>
    );
  }

  return isMobile ? <AdminMobileShell controller={controller} /> : <AdminDashboardDesktop controller={controller} />;
}
