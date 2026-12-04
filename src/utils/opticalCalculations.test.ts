import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import {
  buildOpticalBudgetForFibers,
  calculateSegmentLossDb,
  roomsAlongRoute,
  traceEndToEndChainFromPortOrFiber,
} from './opticalCalculations';
import { relocateRackToTile, tileToWorldPosition, worldPositionToTile } from './calepinageUtils';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);
const xc1 = site.crossConnects.find((xc) => xc.id === 'xc-circuit-01');

describe('bilan optique', () => {
  test('cross-connect bi-fibre XC-BIFIBRE-001 : 92,5 m, -1,69 dB, RX 0,31 dBm', () => {
    if (!xc1) throw new Error('XC-BIFIBRE-001 introuvable');
    const budget = buildOpticalBudgetForFibers(site, xc1.fiberIds);
    expect(budget.hops).toHaveLength(5);
    expect(budget.totalLengthMeters).toBe(92.5);
    expect(budget.totalAttenuationDb).toBeCloseTo(1.69, 2);
    expect(budget.rxPowerDbm).toBeCloseTo(0.31, 2);
  });

  test('la perte calculée croît avec la longueur et les épissures', () => {
    const court = calculateSegmentLossDb('OS2', 1310, 10, 'LC/APC', 'LC/APC', 0);
    const long = calculateSegmentLossDb('OS2', 1310, 2000, 'LC/APC', 'LC/APC', 0);
    const epissures = calculateSegmentLossDb('OS2', 1310, 10, 'LC/APC', 'LC/APC', 4);
    expect(long).toBeGreaterThan(court);
    expect(epissures).toBeGreaterThan(court);
  });
});

describe('traçage de bout en bout', () => {
  test('depuis la jarretière cross-connect, on retrouve tout le circuit XC-BIFIBRE-001', () => {
    expect(traceEndToEndChainFromPortOrFiber(site, 'fib-xc1-hop3')).toEqual(xc1?.fiberIds ?? []);
  });

  test("l'uplink PE → SWAG reste une liaison à part", () => {
    expect(traceEndToEndChainFromPortOrFiber(site, 'fib-pe-swag-uplink')).toEqual([
      'fib-pe-swag-uplink',
    ]);
  });
});

describe('calepinage 60×60 cm', () => {
  const room = site.rooms.find((r) => r.id === 'room-operator');

  test('dalle → position 3D → dalle redonne la même dalle', () => {
    if (!room) throw new Error('Salle opérateur introuvable');
    for (const col of ['A', 'C', 'F']) {
      for (const row of [1, 3, 6]) {
        const tile = worldPositionToTile(room, tileToWorldPosition(room, col, row));
        expect([tile.tileColumn, tile.tileRow]).toEqual([col, row]);
      }
    }
  });

  test('déplacer une baie met à jour sa position et sa fiche de calepinage', () => {
    const rack = site.racks.find((r) => r.id === 'rack-sfr-01');
    if (!room || !rack) throw new Error('Données de référence introuvables');
    const moved = relocateRackToTile(rack, room, 'E', 3);
    expect(moved.position3D).toEqual(tileToWorldPosition(room, 'E', 3));
    expect([moved.calepinage.tileColumn, moved.calepinage.tileRow]).toEqual(['E', 3]);
  });
});

describe('salles traversées par un parcours (bandeau du circuit)', () => {
  const roomsOf = (xcId: string) => {
    const xc = site.crossConnects.find((c) => c.id === xcId);
    if (!xc) throw new Error(`Circuit introuvable : ${xcId}`);
    return roomsAlongRoute(buildOpticalBudgetForFibers(site, xc.fiberIds).hops).map((r) => r.id);
  };

  test('le cross-connect traverse opérateur, MMR puis client', () => {
    expect(roomsOf('xc-circuit-01')).toEqual(['room-operator', 'room-mmr', 'room-client']);
  });

  test("l'uplink PE → SWAG reste dans la salle opérateur", () => {
    expect(roomsOf('xc-uplink-pe-swag')).toEqual(['room-operator']);
  });

  test('le mono-fibre a son propre trajet : rocade 24FO n°2 sous plancher, rocade 12FO n°2 aérienne', () => {
    const fibersOf = (xcId: string) =>
      (site.crossConnects.find((c) => c.id === xcId)?.fiberIds ?? []).map((id) => site.fibers.find((f) => f.id === id));
    const mono = fibersOf('xc-circuit-02');
    const bi = fibersOf('xc-circuit-01');
    const monoTrunk = mono.find((f) => f?.kind === 'trunk_cable' && f.trunkCapacity === '12FO');
    const biTrunk = bi.find((f) => f?.kind === 'trunk_cable' && f.trunkCapacity === '12FO');
    expect(monoTrunk?.pathwayIds).toEqual(['path-main-spine', 'path-cl-branch']);
    expect(biTrunk?.pathwayIds).toEqual(['uf-spine', 'uf-cl-branch']);
    // Côté opérateur, l'inverse : le mono-fibre passe sous le plancher, le bi-fibre en aérien
    const opTrunk = (fibers: typeof mono) => fibers.find((f) => f?.kind === 'trunk_cable' && f.trunkCapacity === '24FO');
    expect(opTrunk(mono)?.pathwayIds).toEqual(['uf-op-branch', 'uf-spine']);
    expect(opTrunk(bi)?.pathwayIds).toEqual(['path-op-branch', 'path-main-spine']);
    const shared = mono.filter((f) => f && bi.some((b) => b?.sourcePortId === f.sourcePortId || b?.targetPortId === f.targetPortId));
    expect(shared).toEqual([]);
    const lastEq = site.equipments.find((e) => e.id === mono.at(-1)?.targetEquipmentId);
    expect(lastEq?.rackId).toBe('rack-client-02');
    expect(roomsOf('xc-circuit-02')).toEqual(['room-operator', 'room-mmr', 'room-client']);
  });

  test('un parcours vide ne traverse aucune salle', () => {
    expect(roomsAlongRoute([])).toEqual([]);
  });
});
