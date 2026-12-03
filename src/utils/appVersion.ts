// Version publiée dans version.json (voir vite.config.ts) : { version, builtAt }
export interface VersionInfo {
  version: string;
  builtAt: string;
}

export function parseVersionInfo(data: unknown): VersionInfo | null {
  if (typeof data !== 'object' || data === null) return null;
  const { version, builtAt } = data as Record<string, unknown>;
  if (typeof version !== 'string' || version === '' || typeof builtAt !== 'string') return null;
  if (Number.isNaN(Date.parse(builtAt))) return null;
  return { version, builtAt };
}

export function formatBuildDate(builtAt: string): string {
  return new Date(builtAt).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}
