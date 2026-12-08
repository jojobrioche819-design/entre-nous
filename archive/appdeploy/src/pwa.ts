// PWA « Entre nous » (lot UX3) : enregistrement du service worker + invitation
// d'installation discrete (beforeinstallprompt). Tout echec reste silencieux :
// l'appli fonctionne normalement sans service worker ni installation.
import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function registerServiceWorker(): void {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
  } catch {
    // Pas de service worker : l'appli reste utilisable normalement.
  }
}

export function usePwaInstall(): { canInstall: boolean; promptInstall: () => Promise<void> } {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    registerServiceWorker();
    const onBeforeInstallPrompt = (event: Event) => {
      // Empeche la mini-barre / le pop-up automatique du navigateur :
      // l'installation ne sera proposee que via le bouton, sur demande.
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => setDeferredPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } catch {
      // Invitation refusee ou indisponible : rien a faire.
    }
    setDeferredPrompt(null);
  }, [deferredPrompt]);

  return { canInstall: deferredPrompt !== null, promptInstall };
}
