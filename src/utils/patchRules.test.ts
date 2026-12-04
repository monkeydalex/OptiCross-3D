import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import type { TelecomSite } from '../types/telecom';
import { checkPatch, checkPatchSource, type PortRef } from './patchRules';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);

// Premier port de l'équipement libre devant et derrière, en sautant ceux déjà pris par le test
function freePort(s: TelecomSite, equipmentId: string, skip = 0): PortRef {
  const eq = s.equipments.find((e) => e.id === equipmentId);
  const port = eq?.ports.filter((p) => !p.connectedFiberId && !p.rearConnectedFiberId && p.status === 'free')[skip];
  if (!port) throw new Error(`Aucun port libre sur ${equipmentId}`);
  return { equipmentId, portId: port.id };
}

function usedFrontPort(equipmentId: string): PortRef {
  const eq = site.equipments.find((e) => e.id === equipmentId);
  const port = eq?.ports.find((p) => p.connectedFiberId);
  if (!port) throw new Error(`Aucun port occupé sur ${equipmentId}`);
  return { equipmentId, portId: port.id };
}

function withStatus(ref: PortRef, status: 'fault' | 'reserved'): TelecomSite {
  return {
    ...site,
    equipments: site.equipments.map((eq) =>
      eq.id === ref.equipmentId
        ? { ...eq, ports: eq.ports.map((p) => (p.id === ref.portId ? { ...p, status } : p)) }
        : eq
    ),
  };
}

const reasonOf = (r: ReturnType<typeof checkPatch>) => (r.ok ? '' : r.reason);

describe('type de câble déduit', () => {
  test('même salle : jarretière', () => {
    expect(checkPatch(site, freePort(site, 'eq-op-swag'), freePort(site, 'eq-op-tiroir-24fo'))).toEqual({
      ok: true,
      kind: 'patch_cord',
    });
  });

  test('salle MMR, deux baies : jarretière cross-connect', () => {
    expect(
      checkPatch(site, freePort(site, 'eq-mmr-tiroir-op-24fo'), freePort(site, 'eq-mmr-tiroir-cli-12fo'))
    ).toEqual({ ok: true, kind: 'cross_connect_jumper' });
  });

  test('tiroir opérateur vers tiroir MMR de même capacité : rocade', () => {
    expect(checkPatch(site, freePort(site, 'eq-op-tiroir-24fo'), freePort(site, 'eq-mmr-tiroir-op-24fo'))).toEqual({
      ok: true,
      kind: 'trunk_cable',
    });
  });
});

describe('erreurs bloquées', () => {
  test('salle opérateur vers salle client sans passer par la MMR', () => {
    const r = checkPatch(site, freePort(site, 'eq-op-tiroir-24fo'), freePort(site, 'eq-cli-tiroir-12fo'));
    expect(reasonOf(r)).toContain('salle MMR');
  });

  test('rocade sur un équipement actif', () => {
    const r = checkPatch(site, freePort(site, 'eq-op-swag'), freePort(site, 'eq-mmr-tiroir-op-24fo'));
    expect(reasonOf(r)).toContain('équipement actif');
  });

  test('rocade 24FO sur un tiroir 12FO', () => {
    const r = checkPatch(site, freePort(site, 'eq-op-tiroir-24fo'), freePort(site, 'eq-mmr-tiroir-cli-12fo'));
    expect(reasonOf(r)).toContain('Capacités différentes');
  });

  test('deux ports du même équipement', () => {
    const r = checkPatch(site, freePort(site, 'eq-op-swag'), freePort(site, 'eq-op-swag', 1));
    expect(reasonOf(r)).toContain('même équipement');
  });

  test('port en défaut ou réservé', () => {
    const target = freePort(site, 'eq-op-tiroir-24fo');
    const src = freePort(site, 'eq-op-swag');
    expect(reasonOf(checkPatch(withStatus(target, 'fault'), src, target))).toContain('en défaut');
    expect(reasonOf(checkPatch(withStatus(target, 'reserved'), src, target))).toContain('réservé');
  });

  test('port d’arrivée déjà occupé : le message nomme la fibre', () => {
    const occupied = usedFrontPort('eq-op-tiroir-24fo');
    const fiberCode = site.fibers.find(
      (f) => f.id === site.equipments.find((e) => e.id === occupied.equipmentId)?.ports.find((p) => p.id === occupied.portId)?.connectedFiberId
    )?.code;
    const r = checkPatch(site, freePort(site, 'eq-op-swag'), occupied);
    expect(reasonOf(r)).toContain(`Port d'arrivée occupé`);
    expect(reasonOf(r)).toContain(String(fiberCode));
  });
});

describe('choix du port de départ', () => {
  test('un port libre convient', () => {
    expect(checkPatchSource(site, freePort(site, 'eq-op-swag')).ok).toBe(true);
  });

  test('un équipement actif occupé est refusé', () => {
    expect(checkPatchSource(site, usedFrontPort('eq-op-swag')).ok).toBe(false);
  });

  test('un tiroir pris devant mais libre derrière peut lancer une rocade', () => {
    const ref = freePort(site, 'eq-cli2-tiroir-12fo');
    const frontOnly: TelecomSite = {
      ...site,
      equipments: site.equipments.map((eq) =>
        eq.id === ref.equipmentId
          ? { ...eq, ports: eq.ports.map((p) => (p.id === ref.portId ? { ...p, connectedFiberId: 'fib-x' } : p)) }
          : eq
      ),
    };
    expect(checkPatchSource(frontOnly, ref)).toEqual({
      ok: true,
      kind: 'trunk_cable',
    });
  });
});
