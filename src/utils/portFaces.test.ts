import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import type { FiberConnection, TelecomSite } from '../types/telecom';
import { isPortFaceFree } from './portFaces';

const baseSite = () => syncSitePortStatuses(INITIAL_TELECOM_SITE);

function findPort(site: TelecomSite, equipmentId: string, portId: string) {
  const equipment = site.equipments.find((e) => e.id === equipmentId);
  const port = equipment?.ports.find((p) => p.id === portId);
  if (!equipment || !port) throw new Error(`Port introuvable : ${equipmentId} / ${portId}`);
  return { equipment, port };
}

// Rocade 24FO posée sur P05 des tiroirs SFR et MMR (comme dans l'atelier de brassage)
function withTrunkOnP05(site: TelecomSite): TelecomSite {
  const model = site.fibers.find((f) => f.id === 'fib-xc1-hop2');
  if (!model) throw new Error('Rocade de référence introuvable');
  const trunk: FiberConnection = {
    ...model,
    id: 'fib-test-rocade-p05',
    code: 'CABLE-24FO-TEST',
    sourcePortId: 'TIROIR-SFR-24FO-P05',
    targetPortId: 'MMR-TIROIR-SFR-24FO-P05',
  };
  return syncSitePortStatuses({ ...site, fibers: [...site.fibers, trunk] });
}

describe('faces avant et arrière des ports de tiroir', () => {
  test("un port de tiroir porte la jarretière devant et la rocade derrière", () => {
    const { port } = findPort(baseSite(), 'eq-sfr-tiroir-24fo', 'TIROIR-SFR-24FO-P01');
    expect(port.connectedFiberId).toBe('fib-xc1-hop1');
    expect(port.rearConnectedFiberId).toBe('fib-xc1-hop2');
  });

  test('après une rocade sur P05, la face avant reste libre pour la jarretière', () => {
    const { equipment, port } = findPort(
      withTrunkOnP05(baseSite()),
      'eq-sfr-tiroir-24fo',
      'TIROIR-SFR-24FO-P05'
    );
    expect(isPortFaceFree(equipment, port, 'patch_cord')).toBe(true);
    expect(isPortFaceFree(equipment, port, 'trunk_cable')).toBe(false);
  });

  test('une jarretière devant laisse la face arrière libre pour une rocade', () => {
    const { equipment, port } = findPort(baseSite(), 'eq-sfr-tiroir-24fo', 'TIROIR-SFR-24FO-P01');
    // P01 a déjà sa jarretière ET sa rocade : les deux faces sont prises
    expect(isPortFaceFree(equipment, port, 'patch_cord')).toBe(false);
    expect(isPortFaceFree(equipment, port, 'trunk_cable')).toBe(false);
  });

  test("un équipement actif n'a qu'une face : un port relié est pris pour tout type de fibre", () => {
    const { equipment, port } = findPort(baseSite(), 'eq-sfr-swag', 'SWAG-SFR-01-P01');
    expect(isPortFaceFree(equipment, port, 'patch_cord')).toBe(false);
    expect(isPortFaceFree(equipment, port, 'trunk_cable')).toBe(false);
  });
});
