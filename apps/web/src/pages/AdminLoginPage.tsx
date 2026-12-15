import { useState, type FormEvent } from 'react';
import { Lock } from 'iconoir-react';
import { ApiError, adminLogin } from '../api/client';
import { cn, ui } from '../lib/ui';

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
    <main className="flex flex-1 items-center justify-center bg-black p-6">
      <section className="w-full max-w-sm rounded-lg border border-white/10 bg-[#09090b] p-6">
        <div className="mb-4 flex items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-md border border-white/10 bg-[#111114] text-zinc-200">
            <Lock className="size-4" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-[15px] font-semibold text-zinc-50 text-balance">Admin-Anmeldung</h1>
            <p className="text-[12px] text-zinc-400">Zugang für das Videowand-Team der HSBI.</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <label htmlFor="admin-password" className="flex flex-col gap-1 text-[12px] text-zinc-300">
            <span>Passwort</span>
            <input
              id="admin-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              className={ui.input}
            />
          </label>
          {error && (
            <div
              className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[12px] text-red-300"
              role="alert"
            >
              {error}
            </div>
          )}
          <button type="submit" className={cn(ui.primary, 'mt-1 w-full')} disabled={busy}>
            {busy ? 'Anmelden…' : 'Anmelden'}
          </button>
        </form>
      </section>
    </main>
  );
}
