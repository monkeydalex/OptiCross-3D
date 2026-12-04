import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE } from '../data/initialSiteData';
import type { CablePathway } from '../types/telecom';
import {
  estimateCableLength,
  findPathwayChain,
  laneForIndex,
  projectOnPolyline,
  rackExitPoint,
  routeCable,
  Vec3,
} from './cableRouting';

const site = INITIAL_TELECOM_SITE;
const pathway = (id: string) => {
  const p = site.pathways.find((pw) => pw.id === id);
  if (!p) throw new Error(`Chemin introuvable : ${id}`);
  return p;
};
const rack = (id: string) => {
  const r = site.racks.find((rk) => rk.id === id);
  if (!r) throw new Error(`Baie introuvable : ${id}`);
  return r;
};
const RADIUS = 0.04;

// Chaque point « dans le chemin » doit rester entre ses parois et sous son bord supérieur
function expectInsideTray(point: Vec3, pw: CablePathway) {
  const proj = projectOnPolyline(pw.waypoints, point, true);
  const halfWidth = pw.widthCm / 200;
  expect(proj.distance).toBeLessThanOrEqual(halfWidth - RADIUS + 1e-6);
  const height = point[1] - proj.point[1];
  expect(height).toBeGreaterThanOrEqual(RADIUS);
  expect(height).toBeLessThanOrEqual(pw.heightCm / 100);
}

function routeBetween(
  rackA: string,
  faceA: 'front' | 'rear',
  rackB: string,
  faceB: 'front' | 'rear',
  pathwayIds: string[],
  lanes = new Map<string, { lateral: number; lift: number }>()
) {
  const from = rackExitPoint(rack(rackA), faceA);
  const to = rackExitPoint(rack(rackB), faceB);
  const chain = findPathwayChain(pathwayIds.map(pathway), from, to);
  if (!chain) throw new Error('Aucun enchaînement de chemins trouvé');
  const portA: Vec3 = [from[0], 1.2, from[2]];
  const portB: Vec3 = [to[0], 1.2, to[2]];
  return { chain, route: routeCable({ port: portA, exit: from }, { port: portB, exit: to }, chain, lanes, RADIUS) };
}

describe('enchaînement des chemins de câbles', () => {
  test('rocade opérateur → MMR : branche opérateur puis chemin principal', () => {
    const { chain } = routeBetween('rack-sfr-01', 'rear', 'rack-mmr-op', 'rear', [
      'path-main-spine',
      'path-op-branch',
    ]);
    expect(chain.map((p) => p.id)).toEqual(['path-op-branch', 'path-main-spine']);
  });

  test('aucun enchaînement si les chemins ne se touchent pas', () => {
    const from = rackExitPoint(rack('rack-sfr-01'), 'rear');
    const to = rackExitPoint(rack('rack-client-01'), 'rear');
    expect(findPathwayChain([pathway('path-op-branch'), pathway('path-cl-branch')], from, to)).toBeNull();
  });
});

describe('les câbles restent dans les chemins', () => {
  test('rocade 24FO : tout le trajet horizontal est dans les chemins', () => {
    const { route } = routeBetween('rack-sfr-01', 'rear', 'rack-mmr-op', 'rear', [
      'path-op-branch',
      'path-main-spine',
    ]);
    expect(route.trayPoints.length).toBeGreaterThan(2);
    for (const { point, pathwayId } of route.trayPoints) expectInsideTray(point, pathway(pathwayId));
  });

  test('jarretière cross-connect MMR : dans le pont de brassage, pas en dessous', () => {
    const { route } = routeBetween('rack-mmr-op', 'front', 'rack-mmr-cli', 'front', ['path-mmr-loop']);
    for (const { point, pathwayId } of route.trayPoints) expectInsideTray(point, pathway(pathwayId));
  });

  test('le trajet commence et finit aux ports', () => {
    const { route } = routeBetween('rack-mmr-op', 'front', 'rack-mmr-cli', 'front', ['path-mmr-loop']);
    expect(route.points[0][1]).toBe(1.2);
    expect(route.points[route.points.length - 1][1]).toBe(1.2);
  });

  test('deux câbles du même chemin sont rangés côte à côte', () => {
    const lanes = new Map([['path-mmr-loop', { lateral: laneForIndex(0, 2, 0.3), lift: 0 }]]);
    const other = new Map([['path-mmr-loop', { lateral: laneForIndex(1, 2, 0.3), lift: 0 }]]);
    const a = routeBetween('rack-mmr-op', 'front', 'rack-mmr-cli', 'front', ['path-mmr-loop'], lanes);
    const b = routeBetween('rack-mmr-op', 'front', 'rack-mmr-cli', 'front', ['path-mmr-loop'], other);
    const midA = a.route.trayPoints[Math.floor(a.route.trayPoints.length / 2)].point;
    const midB = b.route.trayPoints[Math.floor(b.route.trayPoints.length / 2)].point;
    const gap = Math.hypot(midA[0] - midB[0], midA[2] - midB[2]);
    expect(gap).toBeGreaterThan(0.02);
  });

  test('les voies restent dans la largeur du chemin, même nombreuses', () => {
    for (let i = 0; i < 30; i++) {
      expect(Math.abs(laneForIndex(i, 30, 0.3))).toBeLessThanOrEqual(0.15 - RADIUS);
    }
  });
});

describe('passage sous le faux plancher', () => {
  test('rocade 12FO client : trajet sous le plancher, dans les chemins sous plancher', () => {
    const { route } = routeBetween('rack-mmr-cli', 'rear', 'rack-client-01', 'rear', [
      'uf-spine',
      'uf-cl-branch',
    ]);
    expect(route.trayPoints.length).toBeGreaterThan(2);
    for (const { point, pathwayId } of route.trayPoints) {
      expect(point[1]).toBeLessThan(0);
      expectInsideTray(point, pathway(pathwayId));
    }
  });
});

describe('longueur de câble d’après le trajet réel', () => {
  const eq = (id: string) => {
    const e = site.equipments.find((x) => x.id === id);
    if (!e) throw new Error(`Équipement introuvable : ${id}`);
    return { rack: rack(e.rackId), uPosition: e.uPosition, uHeight: e.uHeight };
  };

  test('une jarretière dans la même baie mesure quelques mètres au plus', () => {
    const len = estimateCableLength(site.pathways, eq('eq-sfr-swag'), eq('eq-sfr-tiroir-24fo'), 'patch_cord', []);
    expect(len).toBeGreaterThan(0.5);
    expect(len).toBeLessThanOrEqual(3);
  });

  test('une rocade suit les chemins : plus longue que la distance à vol d’oiseau', () => {
    const a = eq('eq-sfr-tiroir-24fo');
    const b = eq('eq-mmr-tiroir-sfr-24fo');
    const len = estimateCableLength(site.pathways, a, b, 'trunk_cable', ['path-op-branch', 'path-main-spine']);
    const direct = Math.hypot(a.rack.position3D[0] - b.rack.position3D[0], a.rack.position3D[2] - b.rack.position3D[2]);
    expect(len).toBeGreaterThan(direct + 3);
    expect(len).toBeLessThan(40);
    expect(len * 2).toBe(Math.round(len * 2)); // arrondi au demi-mètre
  });

  test('plus les baies sont éloignées, plus le câble est long', () => {
    const near = estimateCableLength(site.pathways, eq('eq-sfr-tiroir-24fo'), eq('eq-mmr-tiroir-sfr-24fo'), 'trunk_cable', ['path-op-branch', 'path-main-spine']);
    const far = estimateCableLength(site.pathways, eq('eq-sfr-tiroir-24fo'), eq('eq-mmr-tiroir-cli-12fo'), 'trunk_cable', ['path-op-branch', 'path-main-spine']);
    expect(far).toBeGreaterThan(near);
  });

  test('sous le faux plancher aussi', () => {
    const len = estimateCableLength(site.pathways, eq('eq-mmr-tiroir-cli-12fo'), eq('eq-cli-tiroir-12fo'), 'trunk_cable', ['uf-spine', 'uf-cl-branch']);
    expect(len).toBeGreaterThan(8);
    expect(len).toBeLessThan(40);
  });
});
