import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import {
  defaultEquipmentCode,
  describeRemoval,
  fiberCodePrefix,
  fitPatchPanelPorts,
  patchPanelPortCount,
  removeEquipment,
  removeRack,
  uniqueFiberCode,
} from './siteEditing';
import type { Equipment, TelecomSite } from '../types/telecom';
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

describe('ports d’un tiroir selon sa capacité (LC duplex : 2 fibres par port)', () => {
  test('nombre de ports', () => {
    expect(patchPanelPortCount('6FO')).toBe(3);
    expect(patchPanelPortCount('12FO')).toBe(6);
    expect(patchPanelPortCount('24FO')).toBe(12);
    expect(patchPanelPortCount('48FO')).toBe(24);
    expect(patchPanelPortCount('72FO')).toBe(36);
  });

  test('le site d’exemple est déjà conforme', () => {
    expect(fitPatchPanelPorts(INITIAL_TELECOM_SITE)).toBe(INITIAL_TELECOM_SITE);
  });

  const CODE = 'MMR-TIROIR-CLI-12FO';
  // Ancienne sauvegarde : le tiroir 12FO avait 12 ports
  const withPorts = (count: number, patch: (eq: Equipment) => Equipment = (eq) => eq): TelecomSite => ({
    ...INITIAL_TELECOM_SITE,
    equipments: INITIAL_TELECOM_SITE.equipments.map((eq) => {
      if (eq.code !== CODE) return eq;
      const model = eq.ports[0];
      const ports = Array.from({ length: count }, (_, i) => {
        const nn = String(i + 1).padStart(2, '0');
        return eq.ports[i] ?? { ...model, id: `${CODE}-P${nn}`, number: i + 1, label: `Port ${nn}`, status: 'free' as const, connectedFiberId: undefined, rearConnectedFiberId: undefined };
      });
      return patch({ ...eq, ports });
    }),
  });
  const portsOf = (site: TelecomSite) => site.equipments.find((e) => e.code === CODE)?.ports ?? [];

  test('les ports libres en trop sont retirés', () => {
    expect(portsOf(fitPatchPanelPorts(withPorts(12))).map((p) => p.number)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test('un port en trop encore brassé est gardé', () => {
    const site = withPorts(12, (eq) => ({
      ...eq,
      ports: eq.ports.map((p) => (p.number === 9 ? { ...p, connectedFiberId: 'fib-x' } : p)),
    }));
    expect(portsOf(fitPatchPanelPorts(site))).toHaveLength(9);
  });

  test('les modèles de tiroir de la bibliothèque sont alignés', () => {
    const old: TelecomSite = {
      ...INITIAL_TELECOM_SITE,
      library: INITIAL_TELECOM_SITE.library.map((tpl) => ({ ...tpl, defaultPortCount: 12 })),
    };
    const counts = fitPatchPanelPorts(old).library.map((tpl) => [tpl.trunkCapacity ?? '-', tpl.defaultPortCount]);
    expect(counts).toContainEqual(['12FO', 6]);
    expect(counts).toContainEqual(['48FO', 24]);
    expect(counts).toContainEqual(['-', 12]); // équipement actif : inchangé
  });

  test('les ports manquants sont ajoutés avec des identifiants uniques', () => {
    const site = withPorts(6, (eq) => ({ ...eq, trunkCapacity: '48FO' }));
    const ports = portsOf(fitPatchPanelPorts(site));
    expect(ports).toHaveLength(24);
    expect(new Set(ports.map((p) => p.id)).size).toBe(24);
    expect(ports[23]).toMatchObject({ id: `${CODE}-P24`, number: 24, label: 'Port 24', status: 'free' });
  });
});

describe('code par défaut d’un équipement installé', () => {
  test('baie + type + position, avec suffixe si déjà pris', () => {
    expect(defaultEquipmentCode(INITIAL_TELECOM_SITE, 'BAIE-X', 'patch_panel', 6)).toBe('BAIE-X-TIROIR-U06');
    const site = {
      ...INITIAL_TELECOM_SITE,
      equipments: INITIAL_TELECOM_SITE.equipments.map((e, i) => (i === 0 ? { ...e, code: 'BAIE-X-EQ-U06' } : e)),
    };
    expect(defaultEquipmentCode(site, 'BAIE-X', 'router', 6)).toBe('BAIE-X-EQ-U06-2');
  });
});
