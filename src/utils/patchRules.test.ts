import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import type { TelecomSite } from '../types/telecom';
import {
  checkPatch,
  checkPatchSource,
  checkTrunkInstall,
  existingTrunkLength,
  rocadePortState,
  rocadeStrandsFor,
  rocadeStrandsReleasedBy,
  suggestPatchPair,
  suggestPatchTarget,
  trunkPeerPort,
  type PortRef,
} from './patchRules';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);

// Premier port de l'équipement libre devant et derrière, en sautant ceux déjà pris par le test
function freePort(s: TelecomSite, equipmentId: string, skip = 0): PortRef {
  const eq = s.equipments.find((e) => e.id === equipmentId);
  const port = eq?.ports.filter((p) => !p.connectedFiberId && !p.rearConnectedFiberId && p.status === 'free')[skip];
  if (!port) throw new Error(`Aucun port libre sur ${equipmentId}`);
  return { equipmentId, portId: port.id };
}

const portNumbered = (equipmentId: string, n: number): PortRef => {
  const port = site.equipments.find((e) => e.id === equipmentId)?.ports.find((p) => p.number === n);
  if (!port) throw new Error(`Port ${n} introuvable sur ${equipmentId}`);
  return { equipmentId, portId: port.id };
};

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

// Site sans la rocade entre le tiroir opérateur n°1 et la MMR, pour tester la pose d'une rocade
const withoutFirstTrunk = syncSitePortStatuses({
  ...INITIAL_TELECOM_SITE,
  fibers: INITIAL_TELECOM_SITE.fibers.filter(
    (f) => !(f.kind === 'trunk_cable' && [f.sourceEquipmentId, f.targetEquipmentId].includes('eq-op-tiroir-24fo'))
  ),
});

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
});

describe('changement de salle : seulement par la rocade existante', () => {
  test('depuis un tiroir de rocade : le port arrive déjà de l’autre côté', () => {
    const r = checkPatch(site, freePort(site, 'eq-op-tiroir-24fo'), freePort(site, 'eq-mmr-tiroir-op-24fo'));
    expect(reasonOf(r)).toContain('déjà relié par la rocade CABLE-24FO-OP-MMR');
  });

  test('depuis un équipement actif : il faut passer par un tiroir de rocade de la baie', () => {
    const r = checkPatch(site, freePort(site, 'eq-op-swag'), freePort(site, 'eq-mmr-tiroir-op-24fo'));
    expect(reasonOf(r)).toContain('TIROIR-OP-24FO');
    expect(reasonOf(r)).toContain('rocade');
  });

  test('le port 03 d’un tiroir arrive sur le port 03 du tiroir relié', () => {
    const peer = trunkPeerPort(site, portNumbered('eq-op-tiroir-24fo', 3));
    expect(peer?.eq.id).toBe('eq-mmr-tiroir-op-24fo');
    expect(peer?.port.number).toBe(3);
  });

  test('une jarretière sur un tiroir de rocade active les brins du même port, vers l’autre baie', () => {
    const model = site.fibers.find((f) => f.code === 'JAR-OP-001');
    if (!model) throw new Error('JAR-OP-001 absent du site d’exemple');
    const jumper = {
      ...model,
      id: 'fib-test',
      sourcePortId: portNumbered('eq-op-swag', 5).portId,
      targetPortId: portNumbered('eq-op-tiroir-24fo', 5).portId,
    };
    const strands = rocadeStrandsFor(site, jumper);
    expect(strands).toHaveLength(1);
    expect(strands[0]).toMatchObject({
      kind: 'trunk_cable',
      code: 'CABLE-24FO-OP-MMR',
      sourcePortId: portNumbered('eq-op-tiroir-24fo', 5).portId,
      targetPortId: portNumbered('eq-mmr-tiroir-op-24fo', 5).portId,
      activeStrandsUsed: 'Brins FO #09 & #10 sur 24FO',
    });
  });
});

describe('rocade pré-câblée : un port n’est actif que brassé', () => {
  const model = site.fibers.find((f) => f.code === 'JAR-OP-001');
  if (!model) throw new Error('JAR-OP-001 absent du site d’exemple');
  const jumper = {
    ...model,
    id: 'fib-test',
    sourcePortId: portNumbered('eq-op-swag', 5).portId,
    targetPortId: portNumbered('eq-op-tiroir-24fo', 5).portId,
  };
  const patched = syncSitePortStatuses({ ...site, fibers: [...site.fibers, jumper, ...rocadeStrandsFor(site, jumper)] });

  test('débrancher la jarretière désactive les brins du port', () => {
    expect(rocadeStrandsReleasedBy(patched, jumper)).toEqual(['fib-xc1-hop2-p05']);
  });

  test('les brins restent actifs si l’autre bout est encore brassé', () => {
    const other = { ...jumper, id: 'fib-test-2', sourceEquipmentId: 'eq-mmr-tiroir-cli-12fo', sourcePortId: freePort(site, 'eq-mmr-tiroir-cli-12fo').portId, targetEquipmentId: 'eq-mmr-tiroir-op-24fo', targetPortId: portNumbered('eq-mmr-tiroir-op-24fo', 5).portId };
    const both = syncSitePortStatuses({ ...patched, fibers: [...patched.fibers, other] });
    expect(rocadeStrandsReleasedBy(both, jumper)).toEqual([]);
  });

  test('état du port : au repos, à moitié branché, route complète', () => {
    const here = portNumbered('eq-op-tiroir-24fo', 5);
    const there = portNumbered('eq-mmr-tiroir-op-24fo', 5);
    expect(rocadePortState(site, here)?.state).toBe('idle');
    expect(rocadePortState(patched, here)?.state).toBe('half');
    expect(rocadePortState(patched, there)?.state).toBe('half');
    const other = { ...jumper, id: 'fib-test-3', sourceEquipmentId: 'eq-mmr-tiroir-cli-12fo', sourcePortId: freePort(site, 'eq-mmr-tiroir-cli-12fo').portId, targetEquipmentId: there.equipmentId, targetPortId: there.portId };
    const both = syncSitePortStatuses({ ...patched, fibers: [...patched.fibers, other] });
    expect(rocadePortState(both, here)?.state).toBe('complete');
    expect(rocadePortState(site, freePort(site, 'eq-op-swag'))).toBeNull();
  });

  test('les brins de rocade de l’exemple ne sont jamais retirés', () => {
    const seeded = site.fibers.find((f) => f.code === 'JAR-OP-001');
    if (seeded) expect(rocadeStrandsReleasedBy(site, seeded)).toEqual([]);
  });
});

describe('pose d’une nouvelle rocade (atelier)', () => {
  test('entre deux tiroirs libres de rocade, port de même numéro : acceptée', () => {
    expect(
      checkTrunkInstall(withoutFirstTrunk, portNumbered('eq-op-tiroir-24fo', 2), portNumbered('eq-mmr-tiroir-op-24fo', 2))
    ).toEqual({ ok: true, kind: 'trunk_cable' });
  });

  test('longueur reprise d’une rocade existante entre les mêmes salles et par le même passage', () => {
    expect(existingTrunkLength(site, 'eq-op-tiroir-24fo', 'eq-mmr-tiroir-op-24fo', false)).toBe(45);
    const underfloor = existingTrunkLength(site, 'eq-op-tiroir-24fo', 'eq-mmr-tiroir-op-24fo', true);
    expect(underfloor).not.toBeNull();
    expect(underfloor).not.toBe(45);
    expect(existingTrunkLength(site, 'eq-op-tiroir-24fo', 'eq-op-swag', false)).toBeNull();
  });

  test('numéros de port différents : refusée', () => {
    const r = checkTrunkInstall(withoutFirstTrunk, portNumbered('eq-op-tiroir-24fo', 2), portNumbered('eq-mmr-tiroir-op-24fo', 3));
    expect(reasonOf(r)).toContain('même numéro');
  });

  test('tiroir qui a déjà sa rocade : refusée', () => {
    const r = checkTrunkInstall(site, portNumbered('eq-op-tiroir2-24fo', 4), portNumbered('eq-mmr-tiroir-op-24fo', 4));
    expect(reasonOf(r)).toContain('déjà');
  });

  test('équipement actif ou capacité différente : refusée', () => {
    expect(reasonOf(checkTrunkInstall(withoutFirstTrunk, freePort(withoutFirstTrunk, 'eq-op-swag'), portNumbered('eq-mmr-tiroir-op-24fo', 2)))).toContain('équipement actif');
    expect(reasonOf(checkTrunkInstall(site, portNumbered('eq-op-tiroir-24fo', 2), portNumbered('eq-mmr-tiroir-cli-12fo', 2)))).toContain('Capacités différentes');
  });

  test('salle opérateur vers salle client sans passer par la MMR : refusée', () => {
    const r = checkTrunkInstall(withoutFirstTrunk, portNumbered('eq-op-tiroir-24fo', 2), freePort(site, 'eq-cli-tiroir-12fo'));
    expect(reasonOf(r)).toContain('salle MMR');
  });
});

describe('erreurs bloquées', () => {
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

  test('jarretière de plus de 25 m vers une baie éloignée de la même salle', () => {
    const farSite: TelecomSite = {
      ...site,
      racks: site.racks.map((r) =>
        r.id === 'rack-op-02' ? { ...r, position3D: [r.position3D[0] + 40, r.position3D[1], r.position3D[2]] } : r
      ),
    };
    const r = checkPatch(farSite, freePort(site, 'eq-op-swag'), freePort(site, 'eq-op-router'));
    expect(reasonOf(r)).toContain('Trop loin pour une jarretière');
  });
});

describe('choix du port de départ', () => {
  test('un port libre convient', () => {
    expect(checkPatchSource(site, freePort(site, 'eq-op-swag')).ok).toBe(true);
  });

  test('un port occupé devant est refusé, même si c’est un tiroir', () => {
    expect(checkPatchSource(site, usedFrontPort('eq-op-swag')).ok).toBe(false);
    expect(checkPatchSource(site, usedFrontPort('eq-op-tiroir-24fo')).ok).toBe(false);
  });
});

describe('arrivée proposée (atelier)', () => {
  test('rocade : même numéro de port, tiroir sans rocade de même capacité dans la salle MMR', () => {
    const source = portNumbered('eq-op-tiroir-24fo', 2);
    const target = suggestPatchTarget(withoutFirstTrunk, source, 'trunk_cable');
    expect(target).toEqual(portNumbered('eq-mmr-tiroir-op-24fo', 2));
  });

  test('aucune arrivée possible : null (cross-connect depuis la salle opérateur)', () => {
    expect(suggestPatchTarget(site, freePort(site, 'eq-op-swag'), 'cross_connect_jumper')).toBeNull();
  });

  test('un couple valide est trouvé pour la jarretière et le cross-connect', () => {
    for (const kind of ['patch_cord', 'cross_connect_jumper'] as const) {
      const pair = suggestPatchPair(site, kind);
      expect(pair).not.toBeNull();
      if (pair) expect(checkPatch(site, pair.source, pair.target)).toEqual({ ok: true, kind });
    }
  });

  test('tous les tiroirs de l’exemple ont leur rocade : aucune nouvelle rocade à proposer', () => {
    expect(suggestPatchPair(site, 'trunk_cable')).toBeNull();
  });
});
