import { useState } from 'react';
import { ShieldCheck, Upload } from 'iconoir-react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { HeaderSlotContext } from './components/HeaderSlot';
import { MobileChromeProvider, useMobileChrome } from './components/mobile/MobileChromeContext';
import { Toaster } from './components/ui/Toaster';
import { VideowandMark } from './components/VideowandMark';
import { cn, ui } from './lib/ui';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { DatenschutzPage } from './pages/DatenschutzPage';
import { StatusPage } from './pages/StatusPage';
import { UploadPage } from './pages/UploadPage';

export function App() {
  return (
    <MobileChromeProvider>
      <AppShell />
    </MobileChromeProvider>
  );
}

function AppShell() {
  const { hideHeader } = useMobileChrome();
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const { pathname } = useLocation();
  const isAdmin = pathname.startsWith('/admin');

  return (
    <HeaderSlotContext.Provider value={headerSlot}>
      <div
        className={
          hideHeader
            ? 'flex h-[100svh] flex-col overflow-hidden overscroll-none bg-black text-zinc-50'
            : 'flex min-h-dvh flex-col bg-black text-zinc-50 md:h-dvh md:overflow-hidden'
        }
      >
        {!hideHeader && (
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-1.5 border-b border-white/10 bg-black px-3 sm:gap-3 sm:px-4">
            <Link
              to="/"
              aria-label="Videowand HSBI"
              title="Videowand HSBI"
              className="flex h-9 min-w-8 shrink-0 items-center gap-2.5 text-[14px] font-semibold tracking-tight text-zinc-50"
            >
              <VideowandMark className="size-9 shrink-0" />
              <span className="hidden lg:inline">Videowand HSBI</span>
            </Link>

            <nav className="flex shrink-0 items-center gap-1 lg:ml-2" aria-label="Hauptnavigation">
              <Link
                to="/"
                aria-label="Beitrag einreichen"
                title="Beitrag einreichen"
                className={cn(
                  ui.ghost,
                  !isAdmin && pathname === '/' && 'bg-white/[0.08] text-white',
                )}
              >
                <Upload className="size-4" aria-hidden="true" />
                <span className="hidden lg:inline">Beitrag einreichen</span>
              </Link>
              <Link
                to="/admin"
                aria-label="Admin"
                title="Admin"
                className={cn(
                  ui.ghost,
                  isAdmin && 'bg-white/[0.08] text-white',
                )}
              >
                <ShieldCheck className="size-4" aria-hidden="true" />
                <span className="hidden lg:inline">Admin</span>
              </Link>
            </nav>

            <div ref={setHeaderSlot} className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2" />
          </header>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          <Routes>
            <Route path="/" element={<UploadPage />} />
            <Route path="/beitrag/:id" element={<StatusPage />} />
            <Route path="/admin" element={<AdminDashboardPage />} />
            <Route path="/datenschutz" element={<DatenschutzPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
        <Toaster />
      </div>
    </HeaderSlotContext.Provider>
  );
}
