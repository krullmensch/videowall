import { useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { HeaderSlotContext } from './components/HeaderSlot';
import { cn, ui } from './lib/ui';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { StatusPage } from './pages/StatusPage';
import { UploadPage } from './pages/UploadPage';

export function App() {
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const { pathname } = useLocation();
  const isAdmin = pathname.startsWith('/admin');

  return (
    <HeaderSlotContext.Provider value={headerSlot}>
      <div className="flex min-h-dvh flex-col bg-black text-zinc-50 md:h-dvh md:overflow-hidden">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-white/10 bg-black px-4">
          <Link to="/" className="flex items-center gap-2.5 text-[13px] font-semibold tracking-tight text-zinc-50">
            <span className="size-2.5 rounded-[3px] bg-white" aria-hidden="true" />
            <span>Videowand HSBI</span>
          </Link>

          <nav className="ml-2 flex items-center gap-1" aria-label="Hauptnavigation">
            <Link
              to="/"
              className={cn(
                ui.ghost,
                !isAdmin && pathname === '/' && 'bg-white/[0.08] text-white',
              )}
            >
              Beitrag einreichen
            </Link>
            <Link
              to="/admin"
              className={cn(
                ui.ghost,
                isAdmin && 'bg-white/[0.08] text-white',
              )}
            >
              Admin
            </Link>
          </nav>

          <div ref={setHeaderSlot} className="ml-auto flex items-center gap-2" />
        </header>

        <div className="flex min-h-0 flex-1 flex-col">
          <Routes>
            <Route path="/" element={<UploadPage />} />
            <Route path="/beitrag/:id" element={<StatusPage />} />
            <Route path="/admin" element={<AdminDashboardPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </div>
    </HeaderSlotContext.Provider>
  );
}
