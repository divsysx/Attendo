import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface PwaUpdateState {
  readonly updateReady: boolean;
  readonly reloadApp: () => void;
}

/**
 * Registers the generated Workbox service worker in production/preview builds
 * and surfaces a non-blocking "Update ready · Reload" signal when a new deploy activates.
 */
export function usePwaUpdate(): PwaUpdateState {
  const [updateReady, setUpdateReady] = useState(false);
  const [updateFn, setUpdateFn] = useState<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    // Avoid registering in unit test environments (happy-dom / vitest)
    if (import.meta.env.MODE === 'test') return;

    const triggerUpdate = registerSW({
      immediate: true,
      onNeedRefresh() {
        setUpdateReady(true);
      },
    });
    setUpdateFn(() => triggerUpdate);
  }, []);

  return {
    updateReady,
    reloadApp: () => {
      if (updateFn) {
        void updateFn(true);
      } else if (typeof window !== 'undefined') {
        window.location.reload();
      }
    },
  };
}

/**
 * Detects iOS Safari running outside standalone Home Screen mode (`!navigator.standalone`).
 * Returns false on desktop, Android, Chrome-on-iOS, and installed iOS PWAs.
 */
export function isIosSafariNonStandalone(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIosDevice) return false;

  // Exclude third-party iOS browsers (CriOS, FxiOS, EdgiOS, OPiOS)
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  if (!isSafari) return false;

  const nav = navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    nav.standalone === true ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches);

  return !isStandalone;
}
