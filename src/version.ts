/**
 * Version de l'éditeur et détection des mises à jour : la version en ligne publie version.json,
 * qu'on relit de temps en temps pour proposer de recharger quand une nouvelle version est sortie.
 */
import { useEffect, useState } from 'react';

export const APP_VERSION = __APP_VERSION__;
export const CHANGELOG = __CHANGELOG__;

const SEEN_KEY = 'monteur.version-vue';
const CHECK_EVERY = 10 * 60 * 1000;

/** -1, 0 ou 1 selon que a est plus ancienne, égale ou plus récente que b. */
export function compareVersions(a: string, b: string) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

export interface RemoteVersion {
  version: string;
  notes: string[];
}

/** Nouvelle version disponible en ligne (null s'il n'y en a pas, ou en développement). */
export function useUpdateCheck(): RemoteVersion | null {
  const [remote, setRemote] = useState<RemoteVersion | null>(null);
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    let stopped = false;
    const check = async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const v = (await res.json()) as RemoteVersion;
        if (!stopped && typeof v.version === 'string' && compareVersions(v.version, APP_VERSION) > 0) setRemote(v);
      } catch {
        // hors ligne : on réessaiera plus tard
      }
    };
    void check();
    const timer = window.setInterval(check, CHECK_EVERY);
    const onVisible = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return remote;
}

/**
 * Versions sorties depuis la dernière visite (à montrer une fois après une mise à jour).
 * Première visite : rien à montrer, on retient juste la version.
 */
export function unseenReleases() {
  let seen: string | null = null;
  try {
    seen = localStorage.getItem(SEEN_KEY);
    localStorage.setItem(SEEN_KEY, APP_VERSION);
  } catch {
    return [];
  }
  if (!seen) return [];
  return CHANGELOG.filter((r) => compareVersions(r.version, seen!) > 0 && compareVersions(r.version, APP_VERSION) <= 0);
}
