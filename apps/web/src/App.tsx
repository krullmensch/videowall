import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { UploadPage } from './pages/UploadPage';
import { StatusPage } from './pages/StatusPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';

export function App() {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand">
            Videowand HSBI
          </Link>
          <nav className="topnav" aria-label="Hauptnavigation">
            <Link to="/">Beitrag einreichen</Link>
            <Link to="/admin">Admin</Link>
          </nav>
        </div>
      </header>
      <Routes>
        <Route path="/" element={<UploadPage />} />
        <Route path="/beitrag/:id" element={<StatusPage />} />
        <Route path="/admin" element={<AdminDashboardPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
