import { describe, expect, test } from 'bun:test';
import { parseVersionInfo } from './appVersion';

describe('fichier de version publié (version.json)', () => {
  test('accepte une version valide', () => {
    expect(parseVersionInfo({ version: 'a2f9ce0', builtAt: '2026-12-03T18:40:00.000Z' })).toEqual({
      version: 'a2f9ce0',
      builtAt: '2026-12-03T18:40:00.000Z',
    });
  });

  test('refuse un contenu inattendu (page d’erreur, champ manquant, date illisible)', () => {
    expect(parseVersionInfo(null)).toBeNull();
    expect(parseVersionInfo('<html>404</html>')).toBeNull();
    expect(parseVersionInfo({ version: 'a2f9ce0' })).toBeNull();
    expect(parseVersionInfo({ version: '', builtAt: '2026-12-03T18:40:00.000Z' })).toBeNull();
    expect(parseVersionInfo({ version: 'a2f9ce0', builtAt: 'hier' })).toBeNull();
  });
});
