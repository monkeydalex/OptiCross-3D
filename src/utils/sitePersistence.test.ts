import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import { decodeHistory, encodeHistory, parseSiteFile, serializeSite } from './sitePersistence';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);

function expectError(text: string, fragment: string) {
  const result = parseSiteFile(text);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toContain(fragment);
}

describe('enregistrement et ouverture du site (JSON)', () => {
  test('un site enregistré se relit à l’identique', () => {
    const result = parseSiteFile(serializeSite(site));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.site).toEqual(site);
  });

  test('le fichier porte un format et une version', () => {
    const envelope = JSON.parse(serializeSite(site));
    expect(envelope.format).toBe('opticross3d-site');
    expect(envelope.version).toBe(1);
  });

  test('refuse un fichier qui n’est pas du JSON', () => {
    expectError('pas du json {', 'JSON');
  });

  test('refuse un JSON qui n’est pas un site OptiCross', () => {
    expectError(JSON.stringify({ hello: 'world' }), 'OptiCross');
  });

  test('refuse une version de fichier plus récente que l’application', () => {
    const envelope = JSON.parse(serializeSite(site));
    expectError(JSON.stringify({ ...envelope, version: 99 }), 'version');
  });

  test('refuse un site incomplet (liste manquante)', () => {
    const envelope = JSON.parse(serializeSite(site));
    delete envelope.site.fibers;
    expectError(JSON.stringify(envelope), 'fibers');
  });

  test('refuse une fibre qui pointe vers un équipement inexistant', () => {
    const envelope = JSON.parse(serializeSite(site));
    envelope.site.fibers[0].sourceEquipmentId = 'eq-fantome';
    expectError(JSON.stringify(envelope), 'eq-fantome');
  });

  test('refuse un équipement placé dans une baie inexistante', () => {
    const envelope = JSON.parse(serializeSite(site));
    envelope.site.equipments[0].rackId = 'baie-fantome';
    expectError(JSON.stringify(envelope), 'baie-fantome');
  });

  test('refuse un cross-connect qui référence une fibre inexistante', () => {
    const envelope = JSON.parse(serializeSite(site));
    envelope.site.crossConnects[0].fiberIds.push('fibre-fantome');
    expectError(JSON.stringify(envelope), 'fibre-fantome');
  });

  test('refuse une baie sans position 3D valide', () => {
    const envelope = JSON.parse(serializeSite(site));
    envelope.site.racks[0].position3D = [1, 'deux'];
    expectError(JSON.stringify(envelope), 'position');
  });
});

describe('historique d’annulation conservé au rechargement', () => {
  const edited = { ...site, name: `${site.name} (modifié)` };

  test('il est repris s’il part du site rechargé', () => {
    const history = { past: [site], future: [] };
    expect(decodeHistory(encodeHistory(history, edited), edited)).toEqual(history);
  });

  test('il est ignoré si le site rechargé est différent', () => {
    const text = encodeHistory({ past: [site], future: [] }, edited);
    expect(decodeHistory(text, site)).toEqual({ past: [], future: [] });
  });

  test('un historique abîmé est ignoré', () => {
    expect(decodeHistory('pas du json', site)).toEqual({ past: [], future: [] });
  });
});
