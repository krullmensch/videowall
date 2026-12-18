import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

interface MobileChromeValue {
  hideHeader: boolean;
  setHideHeader: (v: boolean) => void;
}

const MobileChromeContext = createContext<MobileChromeValue | null>(null);

/** Provider controlling the mobile app chrome (header visibility, toaster offset). */
export function MobileChromeProvider({ children }: { children: ReactNode }) {
  const [hideHeader, setHideHeader] = useState(false);
  const value = useMemo<MobileChromeValue>(() => ({ hideHeader, setHideHeader }), [hideHeader]);
  return <MobileChromeContext.Provider value={value}>{children}</MobileChromeContext.Provider>;
}

export function useMobileChrome(): MobileChromeValue {
  const ctx = useContext(MobileChromeContext);
  if (!ctx) throw new Error('useMobileChrome must be used within MobileChromeProvider');
  return ctx;
}

/**
 * When `active` is true, hides the app header and lifts the toaster above the
 * open mobile bottom sheet (or to `toasterBottom`); restores both on cleanup.
 */
export function useMobileStudioChrome(
  active: boolean,
  toasterBottom = 'calc(13.5rem + env(safe-area-inset-bottom, 0px))',
): void {
  const { setHideHeader } = useMobileChrome();

  useEffect(() => {
    if (!active) return;
    setHideHeader(true);
    document.documentElement.style.setProperty('--toaster-bottom', toasterBottom);
    return () => {
      setHideHeader(false);
      document.documentElement.style.removeProperty('--toaster-bottom');
    };
  }, [active, toasterBottom, setHideHeader]);
}
