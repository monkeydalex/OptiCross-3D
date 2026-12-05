import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import {
  buildSiteAlerts,
  circuitSummaries,
  levelForRatio,
  pathwayUsage,
  roomInventory,
  listTrunkCables,
  patchPanelOccupancy,
  rackOccupancy,
  searchSite,
  strandColors,
} from './siteInsights';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);

describe('code couleur des brins', () => {
  test('brin 1 bleu dans le tube 1 bleu, brin 14 orange dans le tube 2 orange', () => {
    expect(strandColors(1)).toMatchObject({ tube: 1, tubeColor: { name: 'Bleu' }, fiberColor: { name: 'Bleu' } });
    expect(strandColors(14)).toMatchObject({ tube: 2, tubeColor: { name: 'Orange' }, fiberColor: { name: 'Orange' } });
    expect(strandColors(12).fiberColor.name).toBe('Turquoise');
  });
});

describe('rocades', () => {
  const trunks = listTrunkCables(site);
  const byCode = (code: string) => {
    const t = trunks.find((c) => c.code === code);
    if (!t) throw new Error(`Rocade introuvable : ${code}`);
    return t;
  };

  test('les quatre rocades du site sont listées avec leur capacité', () => {
    expect(trunks.map((t) => [t.code, t.capacity])).toEqual([
      ['CABLE-12FO-CLI-MMR', 12],
      ['CABLE-12FO-CLI2-MMR', 12],
      ['CABLE-24FO-OP-MMR', 24],
      ['CABLE-24FO-OP2-MMR', 24],
    ]);
  });

  test('le bi-fibre occupe les brins 1 et 2, le mono-fibre le brin 1 seulement', () => {
    const bi = byCode('CABLE-24FO-OP-MMR');
    expect(bi.strands.filter((s) => s.used).map((s) => s.number)).toEqual([1, 2]);
    expect(bi.strands[0].circuitReference).toBe('XC-BIFIBRE-001');
    expect(bi.strands[0].patchedEnds).toBe(2);
    expect(bi.completeCount).toBe(2);
    const mono = byCode('CABLE-24FO-OP2-MMR');
    expect(mono.usedCount).toBe(1);
    expect(mono.underfloor).toBe(true);
    expect(bi.underfloor).toBe(false);
  });
});

describe('occupation et alertes', () => {
  test('tiroirs et baies : utilisé ≤ total', () => {
    for (const o of [...patchPanelOccupancy(site), ...rackOccupancy(site)]) {
      expect(o.used).toBeLessThanOrEqual(o.total);
    }
  });

  test('seuils : 75 % avertit, 90 % est critique', () => {
    expect(levelForRatio(0.5)).toBe('ok');
    expect(levelForRatio(0.75)).toBe('warning');
    expect(levelForRatio(0.9)).toBe('critical');
  });

  test('un tiroir saturé déclenche une alerte critique', () => {
    const full = {
      ...site,
      equipments: site.equipments.map((eq) =>
        eq.id === 'eq-cli2-tiroir-12fo'
          ? { ...eq, ports: eq.ports.map((p) => ({ ...p, connectedFiberId: p.connectedFiberId ?? 'x' })) }
          : eq
      ),
    };
    const alert = buildSiteAlerts(full).find((a) => a.entity.id === 'eq-cli2-tiroir-12fo');
    expect(alert?.level).toBe('critical');
  });

  test('un port en défaut est signalé', () => {
    const eq = site.equipments[0];
    const faulty = {
      ...site,
      equipments: site.equipments.map((e) =>
        e.id === eq.id ? { ...e, ports: e.ports.map((p, i) => (i === 0 ? { ...p, status: 'fault' as const } : p)) } : e
      ),
    };
    expect(buildSiteAlerts(faulty).some((a) => a.message.startsWith('Port en défaut'))).toBe(true);
  });
});

describe('recherche globale', () => {
  test('un code exact arrive en tête', () => {
    expect(searchSite(site, 'CABLE-24FO-OP-MMR')[0]?.entity).toEqual({ kind: 'fiber', id: 'fib-xc1-hop2' });
  });

  test('sans accents ni casse : « salle operateur » trouve la salle', () => {
    expect(searchSite(site, 'salle operateur').some((r) => r.entity.kind === 'room')).toBe(true);
  });

  test('une référence de circuit est trouvée', () => {
    expect(searchSite(site, 'xc-bifibre')[0]?.entity.kind).toBe('cross_connect');
  });

  test('le port exact passe avant celui d’un tiroir au nom proche', () => {
    expect(searchSite(site, 'TIROIR-CLI-12FO - Port 05')[0]?.title).toBe('TIROIR-CLI-12FO · Port 05');
  });

  test('une recherche vide ne renvoie rien', () => {
    expect(searchSite(site, '   ')).toEqual([]);
  });
});

describe('inventaire complet', () => {
  test('chaque salle liste ses baies et leurs équipements, rien ne se perd', () => {
    const inv = roomInventory(site);
    expect(inv.map((r) => r.room.id)).toEqual(site.rooms.map((r) => r.id));
    expect(inv.reduce((n, r) => n + r.racks.length, 0)).toBe(site.racks.length);
    expect(inv.reduce((n, r) => n + r.equipmentCount, 0)).toBe(site.equipments.length);
  });

  test('la salle MMR est traversée par les deux cross-connects', () => {
    const mmr = roomInventory(site).find((r) => r.room.type === 'mmr');
    expect(mmr?.circuitReferences).toEqual(['XC-BIFIBRE-001', 'XC-MONOFIBRE-002']);
  });

  test('circuits : le bi-fibre retrouve son bilan (92,5 m, 1,69 dB) et trois salles', () => {
    const bi = circuitSummaries(site).find((c) => c.reference === 'XC-BIFIBRE-001');
    expect(bi?.lengthMeters).toBe(92.5);
    expect(bi?.lossDb).toBeCloseTo(1.69, 2);
    expect(bi?.roomNames).toHaveLength(3);
  });

  test('chemins de câbles : une rocade 24FO compte pour 24 fibres', () => {
    const solRocades = pathwayUsage(site).find((p) => p.id === 'uf-spine');
    expect(solRocades?.underfloor).toBe(true);
    // Sous le plancher passent la rocade 12FO du bi-fibre et la 24FO n°2 du mono-fibre
    expect(solRocades?.used).toBe(36);
  });
});
