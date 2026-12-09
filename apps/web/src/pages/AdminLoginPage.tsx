import { useState, type FormEvent } from 'react';
import { ApiError, adminLogin } from '../api/client';

export interface AdminLoginPageProps {
  onLoggedIn: () => void;
}

export function AdminLoginPage({ onLoggedIn }: AdminLoginPageProps) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Bitte Passwort eingeben.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await adminLogin(password);
      setPassword('');
      onLoggedIn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Anmeldung fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="page login-page">
      <section className="card login-card">
        <h1>Admin-Anmeldung</h1>
        <p className="muted">Zugang für das Videowand-Team der HSBI.</p>
        <form onSubmit={handleSubmit} className="login-form">
          <label htmlFor="admin-password">
            Passwort
            <input
              id="admin-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error && (
            <div className="banner error" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Anmelden…' : 'Anmelden'}
          </button>
        </form>
      </section>
    </main>
  );
}
