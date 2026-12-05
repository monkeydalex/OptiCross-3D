import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import { describeRemoval, fiberCodePrefix, removeEquipment, removeRack, uniqueFiberCode } from './siteEditing';
import { createHistory, recordChange, redo, undo } from './history';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);

describe('suppression d’un équipement', () => {
  const after = syncSitePortStatuses(removeEquipment(site, 'eq-op-swag'));

  test('l’équipement et ses fibres disparaissent', () => {
    expect(after.equipments.some((e) => e.id === 'eq-op-swag')).toBe(false);
    for (const id of ['fib-xc1-hop1', 'fib-xc2-hop1', 'fib-pe-swag-uplink']) {
      expect(after.fibers.some((f) => f.id === id)).toBe(false);
    }
    expect(after.fibers).toHaveLength(site.fibers.length - 3);
  });

  test('les cross-connects ne référencent plus les fibres supprimées', () => {
    const fiberIds = new Set(after.fibers.map((f) => f.id));
    for (const xc of after.crossConnects) {
      expect(xc.fiberIds.every((id) => fiberIds.has(id))).toBe(true);
    }
  });

  test('le port d’en face est libéré (face avant du tiroir, la rocade reste derrière)', () => {
    const tiroir = after.equipments.find((e) => e.id === 'eq-op-tiroir-24fo');
    const p01 = tiroir?.ports.find((p) => p.id === 'TIROIR-OP-24FO-P01');
    expect(p01?.connectedFiberId).toBeUndefined();
    expect(p01?.rearConnectedFiberId).toBe('fib-xc1-hop2');
  });
});

describe('suppression d’une baie', () => {
  test('la baie, ses équipements et leurs fibres disparaissent', () => {
    const after = removeRack(site, 'rack-op-02');
    expect(after.racks.some((r) => r.id === 'rack-op-02')).toBe(false);
    expect(after.equipments.some((e) => e.id === 'eq-op-router')).toBe(false);
    expect(after.fibers.some((f) => f.id === 'fib-pe-swag-uplink')).toBe(false);
  });

  test('le message de confirmation annonce ce qui sera supprimé', () => {
    expect(describeRemoval(site, { kind: 'rack', id: 'rack-op-01' })).toEqual({
      equipments: 3,
      fibers: 5, // SWAG + tiroirs 24FO n°1 et n°2 : 2 jarretières, 2 rocades, 1 uplink
    });
    expect(describeRemoval(site, { kind: 'equipment', id: 'eq-op-swag' })).toEqual({
      equipments: 1,
      fibers: 3,
    });
  });
});

describe('codes de fibres uniques', () => {
  test('ne reprend jamais un code existant, même après une suppression', () => {
    const fewer = { ...site, fibers: site.fibers.slice(1) };
    const taken = { ...fewer, fibers: [...fewer.fibers, { ...site.fibers[0], id: 'x', code: `JAR-OS2-${String(fewer.fibers.length + 1).padStart(3, '0')}` }] };
    const code = uniqueFiberCode(taken, 'JAR-OS2');
    expect(taken.fibers.some((f) => f.code === code)).toBe(false);
    expect(code.startsWith('JAR-OS2-')).toBe(true);
  });
});

describe('historique Annuler / Rétablir', () => {
  test('annuler revient à l’état précédent, rétablir le refait', () => {
    let h = createHistory<number>();
    h = recordChange(h, 1);
    h = recordChange(h, 2);
    const u = undo(h, 3);
    expect(u?.value).toBe(2);
    const r = u && redo(u.history, u.value);
    expect(r?.value).toBe(3);
  });

  test('rien à annuler ou à rétablir', () => {
    expect(undo(createHistory<number>(), 1)).toBeNull();
    expect(redo(createHistory<number>(), 1)).toBeNull();
  });

  test('une nouvelle modification efface ce qui pouvait être rétabli', () => {
    let h = recordChange(createHistory<number>(), 1);
    const u = undo(h, 2);
    h = recordChange(u?.history ?? h, 1);
    expect(redo(h, 5)).toBeNull();
  });

  test('l’historique est limité', () => {
    let h = createHistory<number>();
    for (let i = 0; i < 80; i++) h = recordChange(h, i, 50);
    expect(h.past).toHaveLength(50);
    expect(h.past[0]).toBe(30);
  });
});

describe('nom d’un nouveau câble, le même en 3D et dans l’atelier', () => {
  test('jarretière de salle opérateur ou client, cross-connect, rocade', () => {
    expect(fiberCodePrefix('patch_cord', 'Bi-Fibre (2FO Duplex)', 'operator', '24FO')).toBe('JAR-OP');
    expect(fiberCodePrefix('patch_cord', 'Mono-Fibre (1FO Simplex)', 'client', '12FO')).toBe('JAR-CLI');
    expect(fiberCodePrefix('cross_connect_jumper', 'Mono-Fibre (1FO Simplex)', 'mmr', '24FO')).toBe('JAR-XC-MONO');
    expect(fiberCodePrefix('trunk_cable', 'Bi-Fibre (2FO Duplex)', 'operator', '12FO')).toBe('CABLE-12FO');
  });
});
