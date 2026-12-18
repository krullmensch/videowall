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

/** Provider controlling the mobile app chrome (header visibility). */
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
 * When `active` is true, hides the app header (e.g. inside MobileStudio / mobile admin)
 * and sets `--toaster-top` so top-anchored mobile toasts clear pinned top bars/banners;
 * restores both on cleanup.
 */
export function useMobileStudioChrome(active: boolean, toasterTop?: string): void {
  const { setHideHeader } = useMobileChrome();

  useEffect(() => {
    if (!active) return;
    setHideHeader(true);
    if (toasterTop) {
      document.documentElement.style.setProperty('--toaster-top', toasterTop);
    } else {
      document.documentElement.style.removeProperty('--toaster-top');
    }
    return () => {
      setHideHeader(false);
      document.documentElement.style.removeProperty('--toaster-top');
    };
  }, [active, toasterTop, setHideHeader]);
}
