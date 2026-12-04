import type { CablePathway, Rack } from '../types/telecom';

// Routage des câbles par les chemins de câbles (aériens ou sous faux plancher).
// Calcul pur sur des coordonnées [x, y, z] en mètres : y vers le haut, sol fini en y = 0.
// Un chemin est une polyligne (waypoints = fond du chemin) avec une largeur et une hauteur.

export type Vec3 = [number, number, number];

export interface TrayLane {
  lateral: number; // décalage horizontal depuis l'axe du chemin (m)
  lift: number; // surélévation dans le chemin (m), pour empiler si besoin
}

export interface CableEnd {
  port: Vec3; // position du port
  exit: Vec3; // point de sortie de la baie (devant ou derrière), d'où le câble monte ou descend
}

export interface CableRoute {
  points: Vec3[];
  // Points censés être à l'intérieur d'un chemin (vérifiés par les tests)
  trayPoints: { pathwayId: string; point: Vec3 }[];
}

export const isUnderfloorPathway = (pw: Pick<CablePathway, 'type'>) => pw.type === 'underfloor_tray';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const flat = (a: Vec3): Vec3 => [a[0], 0, a[2]];
const length = (a: Vec3) => Math.sqrt(dot(a, a));
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

function segmentLengths(points: Vec3[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < points.length - 1; i++) out.push(length(sub(points[i + 1], points[i])));
  return out;
}

// Point de la polyligne le plus proche de p ; `planar` : distance mesurée à l'horizontale (vue de dessus)
export function projectOnPolyline(
  points: Vec3[],
  p: Vec3,
  planar = false
): { s: number; point: Vec3; distance: number } {
  const lengths = segmentLengths(points);
  let best = { s: 0, point: points[0], distance: Infinity };
  let s0 = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const ab = sub(points[i + 1], a);
    const abForT = planar ? flat(ab) : ab;
    const denom = dot(abForT, abForT);
    const t = denom > 0 ? clamp01(dot(planar ? flat(sub(p, a)) : sub(p, a), abForT) / denom) : 0;
    const q = add(a, scale(ab, t));
    const d = length(planar ? flat(sub(p, q)) : sub(p, q));
    if (d < best.distance) best = { s: s0 + t * lengths[i], point: q, distance: d };
    s0 += lengths[i];
  }
  return best;
}

function pointAt(points: Vec3[], s: number): { point: Vec3; dir: Vec3 } {
  const lengths = segmentLengths(points);
  let rest = s;
  for (let i = 0; i < lengths.length; i++) {
    const dir = lengths[i] > 0 ? scale(sub(points[i + 1], points[i]), 1 / lengths[i]) : ([1, 0, 0] as Vec3);
    if (rest <= lengths[i] || i === lengths.length - 1) {
      return { point: add(points[i], scale(dir, Math.min(rest, lengths[i]))), dir };
    }
    rest -= lengths[i];
  }
  return { point: points[0], dir: [1, 0, 0] };
}

// Parcourt la polyligne de s1 à s2 (dans un sens ou l'autre) : extrémités + sommets intermédiaires
function walk(points: Vec3[], s1: number, s2: number): { point: Vec3; dir: Vec3 }[] {
  const lengths = segmentLengths(points);
  const vertexS: number[] = [0];
  lengths.forEach((l, i) => vertexS.push(vertexS[i] + l));
  const forward = s2 >= s1;
  const lo = Math.min(s1, s2);
  const hi = Math.max(s1, s2);
  const inner = vertexS.filter((s) => s > lo + 1e-6 && s < hi - 1e-6);
  const ordered = [s1, ...(forward ? inner : inner.reverse()), s2];
  // Points intermédiaires réguliers : la courbe lissée colle ainsi au fond du chemin
  const dense: number[] = [];
  for (let i = 0; i < ordered.length - 1; i++) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const steps = Math.max(1, Math.ceil(Math.abs(b - a) / 0.6));
    for (let k = 0; k < steps; k++) dense.push(a + ((b - a) * k) / steps);
  }
  dense.push(s2);
  return dense.map((s) => {
    const { point, dir } = pointAt(points, s);
    return { point, dir: forward ? dir : scale(dir, -1) };
  });
}

// Points les plus proches entre deux segments 3D
function closestBetweenSegments(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3) {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) return { s, t, distance: length(r) };
  if (a <= 1e-12) {
    t = clamp01(f / e);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-12) {
      s = clamp01(-c / a);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  const c1 = add(p1, scale(d1, s));
  const c2 = add(p2, scale(d2, t));
  return { s, t, distance: length(sub(c1, c2)) };
}

// Jonction entre deux chemins : abscisses des points les plus proches sur chacun
function junction(a: Vec3[], b: Vec3[]) {
  const la = segmentLengths(a);
  const lb = segmentLengths(b);
  let best = { sA: 0, sB: 0, distance: Infinity };
  let sa = 0;
  for (let i = 0; i < a.length - 1; i++) {
    let sb = 0;
    for (let j = 0; j < b.length - 1; j++) {
      const c = closestBetweenSegments(a[i], a[i + 1], b[j], b[j + 1]);
      if (c.distance < best.distance) {
        best = { sA: sa + c.s * la[i], sB: sb + c.t * lb[j], distance: c.distance };
      }
      sb += lb[j];
    }
    sa += la[i];
  }
  return best;
}

const MAX_LINK = 0.3; // deux chemins à moins de 30 cm l'un de l'autre sont raccordés
const MAX_REACH = 1.5; // une baie se raccorde à un chemin passant à moins de 1,5 m (vue de dessus)

// Suite de chemins reliant le point `from` au point `to` (le plus court en nombre de chemins),
// parmi les chemins proposés. null si aucun enchaînement n'existe.
export function findPathwayChain(pathways: CablePathway[], from: Vec3, to: Vec3): CablePathway[] | null {
  const usable = pathways.filter((pw) => pw.waypoints.length >= 2);
  const reach = (p: Vec3) =>
    usable
      .map((pw) => ({ pw, d: projectOnPolyline(pw.waypoints, p, true).distance }))
      .filter((x) => x.d <= MAX_REACH)
      .sort((x, y) => x.d - y.d)
      .map((x) => x.pw);
  const starts = reach(from);
  const ends = new Set(reach(to).map((pw) => pw.id));
  const previous = new Map<string, CablePathway | null>();
  const queue: CablePathway[] = [];
  for (const pw of starts) {
    previous.set(pw.id, null);
    queue.push(pw);
  }
  while (queue.length > 0) {
    const current = queue.shift() as CablePathway;
    if (ends.has(current.id)) {
      const chain: CablePathway[] = [];
      for (let node: CablePathway | null = current; node; node = previous.get(node.id) ?? null) {
        chain.unshift(node);
      }
      return chain;
    }
    for (const next of usable) {
      if (previous.has(next.id)) continue;
      if (junction(current.waypoints, next.waypoints).distance <= MAX_LINK) {
        previous.set(next.id, current);
        queue.push(next);
      }
    }
  }
  return null;
}

// Décalage latéral de la voie n° index parmi count câbles, dans un chemin de largeur widthM
export function laneForIndex(index: number, count: number, widthM: number, radius = 0.04): number {
  const usable = Math.max(0, widthM / 2 - radius);
  if (count <= 1) return 0;
  const spacing = Math.min(0.045, (2 * usable) / (count - 1));
  return Math.max(-usable, Math.min(usable, (index - (count - 1) / 2) * spacing));
}

// Point de sortie d'une baie, à l'avant ou à l'arrière (tient compte d'une baie retournée)
export function rackExitPoint(rack: Rack, face: 'front' | 'rear'): Vec3 {
  const frontDir = Math.cos(rack.rotationY);
  const side = face === 'front' ? 1 : -1;
  const [x, , z] = rack.position3D;
  return [x, 0, z + side * frontDir * (Math.max(0.68, rack.depthM) / 2 + 0.12)];
}

// Trajet complet : port → sortie de baie → montée (ou descente sous le plancher) → chemins → retour.
export function routeCable(
  a: CableEnd,
  b: CableEnd,
  chain: CablePathway[],
  lanes: Map<string, TrayLane>,
  radius: number
): CableRoute {
  const first = chain[0];
  const last = chain[chain.length - 1];
  const underfloor = isUnderfloorPathway(first);

  // Axe du chemin parcouru, de l'entrée (au droit de la baie A) à la sortie (au droit de la baie B)
  const axis: { point: Vec3; dir: Vec3; pw: CablePathway }[] = [];
  let s = projectOnPolyline(first.waypoints, a.exit, true).s;
  for (let i = 0; i < chain.length - 1; i++) {
    const j = junction(chain[i].waypoints, chain[i + 1].waypoints);
    walk(chain[i].waypoints, s, j.sA).forEach((w) => axis.push({ ...w, pw: chain[i] }));
    s = j.sB;
  }
  const sExit = projectOnPolyline(last.waypoints, b.exit, true).s;
  walk(last.waypoints, s, sExit).forEach((w) => axis.push({ ...w, pw: last }));

  const trayPoints = axis.map(({ point, dir, pw }) => {
    const lane = lanes.get(pw.id) ?? { lateral: 0, lift: 0 };
    const horizontal = Math.hypot(dir[0], dir[2]);
    const normal: Vec3 = horizontal > 1e-6 ? [-dir[2] / horizontal, 0, dir[0] / horizontal] : [1, 0, 0];
    const inTray = add(add(point, scale(normal, lane.lateral)), [0, radius + 0.012 + lane.lift, 0]);
    return { pathwayId: pw.id, point: inTray };
  });

  // Hauteur de transit entre la baie et le chemin : juste sous un chemin aérien,
  // ou sous le plancher (au-dessus du chemin sous plancher)
  const approachY = (pw: CablePathway, axisY: number) =>
    underfloor ? Math.min(-0.08, axisY + pw.heightCm / 100 + 0.1) : axisY - 0.12;
  const entryTray = trayPoints[0].point;
  const exitTray = trayPoints[trayPoints.length - 1].point;
  const yA = approachY(first, axis[0].point[1]);
  const yB = approachY(last, axis[axis.length - 1].point[1]);
  const outA: Vec3 = [a.port[0], a.port[1], a.exit[2]];
  const outB: Vec3 = [b.port[0], b.port[1], b.exit[2]];

  const points: Vec3[] = [
    a.port,
    outA,
    [outA[0], yA, outA[2]],
    [entryTray[0], yA, entryTray[2]],
    ...trayPoints.map((t) => t.point),
    [exitTray[0], yB, exitTray[2]],
    [outB[0], yB, outB[2]],
    outB,
    b.port,
  ];
  return { points, trayPoints };
}

export type CablePassage = 'overhead' | 'underfloor';

// Chemins à emprunter entre deux baies pour un passage aérien ou sous faux plancher.
// Vide si les deux extrémités sont dans la même baie (goulotte de la baie) ou sans chemin possible.
export function suggestPathwayIds(
  pathways: CablePathway[],
  passage: CablePassage,
  rackA: Rack,
  rackB: Rack,
  face: 'front' | 'rear'
): string[] {
  if (rackA.id === rackB.id) return [];
  const candidates = pathways.filter((pw) => isUnderfloorPathway(pw) === (passage === 'underfloor'));
  const chain = findPathwayChain(candidates, rackExitPoint(rackA, face), rackExitPoint(rackB, face));
  return chain ? chain.map((pw) => pw.id) : [];
}

// Position approchée d'un port : au centre de l'équipement, sur la face avant ou arrière de la baie
// (mêmes cotes que la scène 3D : socle de 12 cm, 42U répartis sur la hauteur utile).
export function portPoint(rack: Rack, uPosition: number, uHeight: number, face: 'front' | 'rear'): Vec3 {
  const uUnit = (rack.heightM - 0.26) / rack.uTotal;
  const y = 0.12 + (uPosition - 1) * uUnit + (uHeight * uUnit) / 2;
  const side = face === 'front' ? 1 : -1;
  const [x, , z] = rack.position3D;
  return [x, y, z + side * Math.cos(rack.rotationY) * (Math.max(0.68, rack.depthM) / 2)];
}

const polylineLength = (pts: Vec3[]) =>
  pts.slice(1).reduce((sum, p, i) => sum + length(sub(p, pts[i])), 0);

// Longueur de câble d'après le trajet réel (chemins de câbles compris), arrondie au 0,5 m
// supérieur : +5 % de mou et une réserve en bout (lovage) de 3 m pour une rocade, 0,5 m sinon.
export function estimateCableLength(
  pathways: CablePathway[],
  a: { rack: Rack; uPosition: number; uHeight: number },
  b: { rack: Rack; uPosition: number; uHeight: number },
  kind: 'trunk_cable' | 'patch_cord' | 'cross_connect_jumper',
  pathwayIds: string[]
): number {
  const face = kind === 'trunk_cable' ? 'rear' : 'front';
  const pa = portPoint(a.rack, a.uPosition, a.uHeight, face);
  const pb = portPoint(b.rack, b.uPosition, b.uHeight, face);
  let run: number;
  if (a.rack.id === b.rack.id) {
    // Dans la même baie : par la goulotte verticale, avec le détour en façade
    run = Math.abs(pa[1] - pb[1]) + 0.6;
  } else {
    const exitA = rackExitPoint(a.rack, face);
    const exitB = rackExitPoint(b.rack, face);
    const chain = findPathwayChain(
      pathways.filter((pw) => pathwayIds.includes(pw.id)),
      [pa[0], 0, exitA[2]],
      [pb[0], 0, exitB[2]]
    );
    run = chain
      ? polylineLength(
          routeCable(
            { port: pa, exit: [pa[0], 0, exitA[2]] },
            { port: pb, exit: [pb[0], 0, exitB[2]] },
            chain,
            new Map(),
            0.03
          ).points
        )
      : // Sans chemin : trajet en équerre au-dessus des baies (montée, parcours, descente)
        Math.abs(pa[0] - pb[0]) + Math.abs(pa[2] - pb[2]) + (2.4 - pa[1]) + (2.4 - pb[1]);
  }
  const reserve = kind === 'trunk_cable' ? 3 : 0.5;
  return Math.ceil((run * 1.05 + reserve) * 2) / 2;
}

// Nom lisible d'un chemin (sans la précision entre parenthèses), au lieu de son code interne
export function pathwayDisplayName(pw: Pick<CablePathway, 'name'>): string {
  return pw.name.split(' (')[0];
}
