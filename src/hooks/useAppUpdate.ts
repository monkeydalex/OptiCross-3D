import { useCallback, useEffect, useState } from 'react';
import { parseVersionInfo, VersionInfo } from '../utils/appVersion';

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'unreachable';

const CHECK_INTERVAL_MS = 30 * 60 * 1000;

export const CURRENT_VERSION: VersionInfo = {
  version: __APP_VERSION__,
  builtAt: __APP_BUILT_AT__,
};

// Compare la version en cours à celle publiée en ligne (version.json). Vérifie à l'ouverture,
// au retour de la connexion, quand l'onglet redevient visible et toutes les 30 minutes.
export function useAppUpdate() {
  const [status, setStatus] = useState<UpdateStatus>('idle');
  const [latest, setLatest] = useState<VersionInfo | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  const check = useCallback(async (): Promise<UpdateStatus> => {
    setStatus('checking');
    let next: UpdateStatus = 'unreachable';
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}version.json`, { cache: 'no-store' });
      const info = response.ok ? parseVersionInfo(await response.json()) : null;
      if (info) {
        setLatest(info);
        next = info.version === CURRENT_VERSION.version ? 'up-to-date' : 'available';
      }
    } catch {
      // Hors ligne ou réponse illisible : impossible de savoir, on le signale comme tel
      next = 'unreachable';
    }
    setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    // Pas de version.json avec le serveur de développement
    if (!import.meta.env.PROD) return;
    const run = () => void check();
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
    };
    run();
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(run, CHECK_INTERVAL_MS);
    return () => {
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [check]);

  return {
    current: CURRENT_VERSION,
    status,
    latest,
    showBanner: status === 'available' && latest !== null && latest.version !== dismissedVersion,
    dismiss: () => setDismissedVersion(latest?.version ?? null),
    // Vérification demandée par l'utilisateur : réaffiche le bandeau même s'il avait été fermé
    checkNow: async () => {
      setDismissedVersion(null);
      return check();
    },
  };
}
