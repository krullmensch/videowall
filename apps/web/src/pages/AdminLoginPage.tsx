import { useState, type FormEvent } from 'react';
import { Eye, EyeClosed, Lock } from 'iconoir-react';
import { ApiError, adminLogin } from '../api/client';
import { cn, ui } from '../lib/ui';

export interface AdminLoginPageProps {
  onLoggedIn: () => void;
}

export function AdminLoginPage({ onLoggedIn }: AdminLoginPageProps) {
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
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
    <main className="flex flex-1 items-center justify-center bg-black p-4 sm:p-6">
      <section className="w-full max-w-sm rounded-lg border border-white/10 bg-[#09090b] p-4 sm:p-6">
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
          {/* Verstecktes Benutzerfeld, damit der iOS-Schlüsselbund das Admin-Passwort sauber zuordnet. */}
          <input
            type="text"
            name="username"
            autoComplete="username"
            value="admin"
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />
          <div className="flex flex-col gap-1">
            <label htmlFor="admin-password" className="text-[12px] text-zinc-300">
              Passwort
            </label>
            <div className="relative">
              <input
                id="admin-password"
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className={cn(ui.input, 'min-h-[44px] pr-11')}
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Passwort ausblenden' : 'Passwort einblenden'}
                title={showPw ? 'Passwort ausblenden' : 'Passwort einblenden'}
                className="absolute right-0 top-0 inline-flex size-11 items-center justify-center rounded-md text-zinc-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 cursor-pointer"
              >
                {showPw ? (
                  <EyeClosed className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
          {error && (
            <div
              className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[12px] text-red-300"
              role="alert"
            >
              {error}
            </div>
          )}
          <button type="submit" className={cn(ui.primary, 'mt-1 w-full min-h-[48px] sm:min-h-0')} disabled={busy}>
            {busy ? 'Anmelden…' : 'Anmelden'}
          </button>
        </form>
      </section>
    </main>
  );
}
