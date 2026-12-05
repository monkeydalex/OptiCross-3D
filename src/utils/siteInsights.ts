import type { Equipment, FiberConnection, Rack, Room, SelectedEntityRef, TelecomSite } from '../types/telecom';
import { buildOpticalBudgetForFibers, roomsAlongRoute } from './opticalCalculations';

// Indicateurs « métier » du site : occupation des tiroirs et des baies, brins des rocades,
// alertes de capacité et recherche globale. Fonctions pures, sans dépendance à l'affichage.

// Code couleur normalisé des fibres et des tubes (TIA-598) : 12 couleurs qui se répètent
export const FIBER_COLOR_CODE = [
  { name: 'Bleu', hex: '#2563eb' },
  { name: 'Orange', hex: '#f97316' },
  { name: 'Vert', hex: '#16a34a' },
  { name: 'Marron', hex: '#92400e' },
  { name: 'Gris', hex: '#94a3b8' },
  { name: 'Blanc', hex: '#f8fafc' },
  { name: 'Rouge', hex: '#dc2626' },
  { name: 'Noir', hex: '#0f172a' },
  { name: 'Jaune', hex: '#facc15' },
  { name: 'Violet', hex: '#7c3aed' },
  { name: 'Rose', hex: '#f472b6' },
  { name: 'Turquoise', hex: '#2dd4bf' },
] as const;

const FIBERS_PER_TUBE = 12;

export function strandColors(strand: number) {
  const tube = Math.ceil(strand / FIBERS_PER_TUBE);
  return {
    tube,
    tubeColor: FIBER_COLOR_CODE[(tube - 1) % FIBER_COLOR_CODE.length],
    fiberColor: FIBER_COLOR_CODE[(strand - 1) % FIBER_COLOR_CODE.length],
  };
}

export const capacityOf = (capacity: string | undefined) => Number.parseInt(capacity ?? '', 10) || 0;

// Seuils d'alerte de remplissage
export const WARNING_RATIO = 0.75;
export const CRITICAL_RATIO = 0.9;
export const levelForRatio = (ratio: number): 'ok' | 'warning' | 'critical' =>
  ratio >= CRITICAL_RATIO ? 'critical' : ratio >= WARNING_RATIO ? 'warning' : 'ok';

function rackOf(site: TelecomSite, equipmentId: string): Rack | undefined {
  const eq = site.equipments.find((e) => e.id === equipmentId);
  return eq && site.racks.find((r) => r.id === eq.rackId);
}

function roomOfRack(site: TelecomSite, rack: Rack | undefined): Room | undefined {
  return rack && site.rooms.find((r) => r.id === rack.roomId);
}

// ---------------------------------------------------------------------------
// Rocades : un câble multi-fibres relie deux tiroirs. Le port n du tiroir porte
// les brins 2n-1 et 2n (duplex LC). Un brin est occupé quand une jarretière est
// branchée devant ce port, à l'un ou l'autre bout ; en mono-fibre, seul le premier.
// ---------------------------------------------------------------------------
export interface TrunkStrand {
  number: number;
  tube: number;
  tubeColor: (typeof FIBER_COLOR_CODE)[number];
  fiberColor: (typeof FIBER_COLOR_CODE)[number];
  used: boolean;
  // Bouts de la rocade brassés devant sur ce brin : 1 = à moitié branché, 2 = route complète
  patchedEnds: number;
  circuitReference?: string;
}

export interface TrunkCable {
  key: string;
  code: string;
  fiberId: string;
  capacity: number;
  equipmentA: Equipment;
  equipmentB: Equipment;
  roomA?: Room;
  roomB?: Room;
  underfloor: boolean;
  lengthMeters: number;
  strands: TrunkStrand[];
  usedCount: number;
  completeCount: number;
}

export function listTrunkCables(site: TelecomSite): TrunkCable[] {
  const groups = new Map<string, FiberConnection[]>();
  for (const f of site.fibers) {
    if (f.kind !== 'trunk_cable') continue;
    const key = [f.sourceEquipmentId, f.targetEquipmentId].sort().join('|');
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }

  const circuitOfFiber = (fiberId: string | undefined) =>
    fiberId ? site.crossConnects.find((xc) => xc.fiberIds.includes(fiberId)) : undefined;

  const cables: TrunkCable[] = [];
  for (const [key, fibers] of groups) {
    const first = fibers[0];
    const eqA = site.equipments.find((e) => e.id === first.sourceEquipmentId);
    const eqB = site.equipments.find((e) => e.id === first.targetEquipmentId);
    if (!eqA || !eqB) continue;
    const capacity = capacityOf(first.trunkCapacity ?? eqA.trunkCapacity) || eqA.ports.length * 2;

    const strands: TrunkStrand[] = [];
    for (let n = 1; n <= capacity; n++) {
      const portNumber = Math.ceil(n / 2);
      const isSecondOfPair = n % 2 === 0;
      let patchedEnds = 0;
      let circuitReference: string | undefined;
      for (const eq of [eqA, eqB]) {
        const port = eq.ports.find((p) => p.number === portNumber);
        const front = port?.connectedFiberId && site.fibers.find((f) => f.id === port.connectedFiberId);
        if (!front) continue;
        if (isSecondOfPair && front.polarity === 'Mono-Fibre (1FO Simplex)') continue;
        patchedEnds++;
        circuitReference ??= circuitOfFiber(front.id)?.reference;
      }
      strands.push({ number: n, ...strandColors(n), used: patchedEnds > 0, patchedEnds, circuitReference });
    }

    cables.push({
      key,
      code: first.code,
      fiberId: first.id,
      capacity,
      equipmentA: eqA,
      equipmentB: eqB,
      roomA: roomOfRack(site, rackOf(site, eqA.id)),
      roomB: roomOfRack(site, rackOf(site, eqB.id)),
      underfloor: first.pathwayIds.some((id) => site.pathways.find((p) => p.id === id)?.type === 'underfloor_tray'),
      lengthMeters: first.lengthMeters,
      strands,
      usedCount: strands.filter((s) => s.used).length,
      completeCount: strands.filter((s) => s.patchedEnds === 2).length,
    });
  }
  return cables.sort((a, b) => a.code.localeCompare(b.code));
}

// ---------------------------------------------------------------------------
// Occupation des tiroirs (ports avant brassés) et des baies (U occupés)
// ---------------------------------------------------------------------------
export interface Occupancy {
  id: string;
  code: string;
  name: string;
  used: number;
  total: number;
  ratio: number;
  rackCode?: string;
}

export function patchPanelOccupancy(site: TelecomSite): Occupancy[] {
  return site.equipments
    .filter((eq) => eq.category === 'patch_panel')
    .map((eq) => {
      const used = eq.ports.filter((p) => p.connectedFiberId).length;
      const total = eq.ports.length;
      return {
        id: eq.id,
        code: eq.code,
        name: eq.name,
        used,
        total,
        ratio: total ? used / total : 0,
        rackCode: rackOf(site, eq.id)?.code,
      };
    });
}

export function rackOccupancy(site: TelecomSite): Occupancy[] {
  return site.racks.map((rack) => {
    const used = site.equipments
      .filter((eq) => eq.rackId === rack.id)
      .reduce((sum, eq) => sum + eq.uHeight, 0);
    return {
      id: rack.id,
      code: rack.code,
      name: rack.name,
      used,
      total: rack.uTotal,
      ratio: rack.uTotal ? used / rack.uTotal : 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Chemins de câbles : fibres posées par rapport à la capacité du chemin.
// Une rocade compte pour toutes ses fibres, une jarretière pour 1 ou 2.
// ---------------------------------------------------------------------------
export const fibersInCable = (f: FiberConnection) =>
  f.kind === 'trunk_cable' ? capacityOf(f.trunkCapacity) || 1 : f.polarity === 'Mono-Fibre (1FO Simplex)' ? 1 : 2;

export interface PathwayUsage extends Occupancy {
  underfloor: boolean;
  cableCount: number;
}

export function pathwayUsage(site: TelecomSite): PathwayUsage[] {
  return site.pathways.map((pw) => {
    const cables = site.fibers.filter((f) => f.pathwayIds.includes(pw.id));
    const used = cables.reduce((sum, f) => sum + fibersInCable(f), 0);
    return {
      id: pw.id,
      code: pw.code,
      name: pw.name,
      used,
      total: pw.capacityFibers,
      ratio: pw.capacityFibers ? used / pw.capacityFibers : 0,
      underfloor: pw.type === 'underfloor_tray',
      cableCount: cables.length,
    };
  });
}

// ---------------------------------------------------------------------------
// Inventaire par salle : baies, équipements, ports, puissance, circuits
// ---------------------------------------------------------------------------
export interface EquipmentLine {
  equipment: Equipment;
  portsUsed: number;
  portsTotal: number;
}

export interface RackInventory {
  rack: Rack;
  unitsUsed: number;
  powerKw: number;
  equipments: EquipmentLine[];
}

export interface RoomInventory {
  room: Room;
  racks: RackInventory[];
  equipmentCount: number;
  portsUsed: number;
  portsTotal: number;
  unitsUsed: number;
  unitsTotal: number;
  powerKw: number;
  circuitReferences: string[];
}

export function roomInventory(site: TelecomSite): RoomInventory[] {
  const circuitsByRoom = new Map<string, string[]>();
  for (const xc of site.crossConnects) {
    if (xc.fiberIds.length === 0) continue;
    for (const room of roomsAlongRoute(buildOpticalBudgetForFibers(site, xc.fiberIds).hops)) {
      circuitsByRoom.set(room.id, [...(circuitsByRoom.get(room.id) ?? []), xc.reference]);
    }
  }
  return site.rooms.map((room) => {
    const racks = site.racks
      .filter((r) => r.roomId === room.id)
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((rack) => {
        const equipments = site.equipments
          .filter((eq) => eq.rackId === rack.id)
          .sort((a, b) => b.uPosition - a.uPosition)
          .map((equipment) => ({
            equipment,
            portsUsed: equipment.ports.filter((p) => p.connectedFiberId).length,
            portsTotal: equipment.ports.length,
          }));
        return {
          rack,
          unitsUsed: equipments.reduce((sum, e) => sum + e.equipment.uHeight, 0),
          powerKw: rack.calepinage.allocatedPowerKw,
          equipments,
        };
      });
    const all = racks.flatMap((r) => r.equipments);
    return {
      room,
      racks,
      equipmentCount: all.length,
      portsUsed: all.reduce((sum, e) => sum + e.portsUsed, 0),
      portsTotal: all.reduce((sum, e) => sum + e.portsTotal, 0),
      unitsUsed: racks.reduce((sum, r) => sum + r.unitsUsed, 0),
      unitsTotal: racks.reduce((sum, r) => sum + r.rack.uTotal, 0),
      powerKw: racks.reduce((sum, r) => sum + r.powerKw, 0),
      circuitReferences: circuitsByRoom.get(room.id) ?? [],
    };
  });
}

// ---------------------------------------------------------------------------
// Circuits : bilan optique résumé de chaque liaison déclarée
// ---------------------------------------------------------------------------
export interface CircuitSummary {
  id: string;
  reference: string;
  name: string;
  clientName: string;
  polarity: string;
  active: boolean;
  hopCount: number;
  lengthMeters: number;
  lossDb: number;
  marginDb: number;
  status: 'optimal' | 'warning' | 'critical';
  roomNames: string[];
}

export function circuitSummaries(site: TelecomSite): CircuitSummary[] {
  return site.crossConnects.map((xc) => {
    const budget = buildOpticalBudgetForFibers(site, xc.fiberIds);
    return {
      id: xc.id,
      reference: xc.reference,
      name: xc.name,
      clientName: xc.clientName,
      polarity: xc.polarity,
      active: xc.active,
      hopCount: budget.hops.length,
      lengthMeters: budget.totalLengthMeters,
      lossDb: budget.totalAttenuationDb,
      marginDb: budget.opticalMarginDb,
      status: budget.status,
      roomNames: roomsAlongRoute(budget.hops).map((r) => r.name),
    };
  });
}

// ---------------------------------------------------------------------------
// Alertes : remplissage des tiroirs, baies et rocades, ports en défaut, marge optique
// ---------------------------------------------------------------------------
export interface SiteAlert {
  level: 'warning' | 'critical';
  message: string;
  entity: SelectedEntityRef;
}

const pct = (ratio: number) => `${Math.round(ratio * 100)} %`;

export function buildSiteAlerts(site: TelecomSite): SiteAlert[] {
  const alerts: SiteAlert[] = [];
  for (const o of patchPanelOccupancy(site)) {
    const level = levelForRatio(o.ratio);
    if (level !== 'ok') {
      alerts.push({
        level,
        message: `Tiroir ${o.code} rempli à ${pct(o.ratio)} (${o.used}/${o.total} ports)`,
        entity: { kind: 'equipment', id: o.id },
      });
    }
  }
  for (const o of rackOccupancy(site)) {
    const level = levelForRatio(o.ratio);
    if (level !== 'ok') {
      alerts.push({
        level,
        message: `Baie ${o.code} occupée à ${pct(o.ratio)} (${o.used}/${o.total} U)`,
        entity: { kind: 'rack', id: o.id },
      });
    }
  }
  for (const cable of listTrunkCables(site)) {
    const ratio = cable.capacity ? cable.usedCount / cable.capacity : 0;
    const level = levelForRatio(ratio);
    if (level !== 'ok') {
      alerts.push({
        level,
        message: `Rocade ${cable.code} : ${cable.usedCount}/${cable.capacity} brins utilisés`,
        entity: { kind: 'fiber', id: cable.fiberId },
      });
    }
  }
  for (const o of pathwayUsage(site)) {
    const level = levelForRatio(o.ratio);
    if (level !== 'ok') {
      alerts.push({
        level,
        message: `Chemin ${o.code} rempli à ${pct(o.ratio)} (${o.used}/${o.total} fibres)`,
        entity: { kind: 'pathway', id: o.id },
      });
    }
  }
  for (const eq of site.equipments) {
    for (const port of eq.ports) {
      if (port.status === 'fault') {
        alerts.push({
          level: 'critical',
          message: `Port en défaut : ${eq.code} · ${port.label}`,
          entity: { kind: 'port', id: port.id, equipmentId: eq.id },
        });
      }
    }
  }
  for (const xc of site.crossConnects) {
    if (xc.fiberIds.length === 0) continue;
    const budget = buildOpticalBudgetForFibers(site, xc.fiberIds);
    if (budget.status !== 'optimal') {
      alerts.push({
        level: budget.status,
        message: `Circuit ${xc.reference} : marge optique faible (${budget.opticalMarginDb.toFixed(2)} dB)`,
        entity: { kind: 'cross_connect', id: xc.id },
      });
    }
  }
  return alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'critical' ? -1 : 1));
}

export function buildSiteSummary(site: TelecomSite) {
  const panels = patchPanelOccupancy(site);
  const racks = rackOccupancy(site);
  const trunks = listTrunkCables(site);
  const sum = (list: { used: number; total: number }[]) =>
    list.reduce((acc, o) => ({ used: acc.used + o.used, total: acc.total + o.total }), { used: 0, total: 0 });
  return {
    rooms: site.rooms.length,
    racks: site.racks.length,
    equipments: site.equipments.length,
    activeCircuits: site.crossConnects.filter((xc) => xc.active).length,
    circuits: site.crossConnects.length,
    trunkCount: trunks.length,
    panelPorts: sum(panels),
    rackUnits: sum(racks),
    strands: sum(trunks.map((t) => ({ used: t.usedCount, total: t.capacity }))),
    panels,
    racksOccupancy: racks,
    trunks,
    pathways: pathwayUsage(site),
    roomsInventory: roomInventory(site),
    circuitList: circuitSummaries(site),
    powerKw: site.racks.reduce((sum, r) => sum + r.calepinage.allocatedPowerKw, 0),
    alerts: buildSiteAlerts(site),
  };
}

// ---------------------------------------------------------------------------
// Recherche globale : codes, noms, ports, références de circuit (sans tenir
// compte des accents ni de la casse). Les codes exacts passent en premier.
// ---------------------------------------------------------------------------
export interface SearchResult {
  entity: SelectedEntityRef;
  kindLabel: string;
  title: string;
  subtitle: string;
  rackId?: string;
  score: number;
}

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

// Pour classer : ni accents, ni casse, ni ponctuation (« TIROIR-CLI-12FO - Port 05 » = « tiroir cli 12fo port 05 »)
const compact = (text: string) => normalize(text).replace(/[^a-z0-9]+/g, ' ').trim();

export function searchSite(site: TelecomSite, query: string, limit = 12): SearchResult[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const results: SearchResult[] = [];

  const consider = (fields: string[], code: string, build: Omit<SearchResult, 'score'>) => {
    const haystack = normalize(fields.join(' '));
    if (!terms.every((t) => haystack.includes(t))) return;
    const nCode = compact(code);
    const q = compact(query);
    const score = nCode === q ? 0 : nCode.startsWith(q) ? 1 : nCode.includes(q) ? 2 : 3;
    results.push({ ...build, score });
  };

  for (const room of site.rooms) {
    consider([room.code, room.name], room.code, {
      entity: { kind: 'room', id: room.id },
      kindLabel: 'Salle',
      title: room.name,
      subtitle: room.code,
    });
  }
  for (const rack of site.racks) {
    consider([rack.code, rack.name, rack.calepinage.tileRangeLabel], rack.code, {
      entity: { kind: 'rack', id: rack.id },
      kindLabel: 'Baie',
      title: rack.code,
      subtitle: `${rack.name} · ${rack.calepinage.tileRangeLabel}`,
      rackId: rack.id,
    });
  }
  for (const eq of site.equipments) {
    const rack = site.racks.find((r) => r.id === eq.rackId);
    consider([eq.code, eq.name, eq.model], eq.code, {
      entity: { kind: 'equipment', id: eq.id },
      kindLabel: eq.category === 'patch_panel' ? 'Tiroir' : 'Équipement',
      title: eq.code,
      subtitle: `${rack?.code ?? ''} · U${eq.uPosition} · ${eq.model}`,
      rackId: eq.rackId,
    });
    for (const port of eq.ports) {
      consider([port.id, `${eq.code} ${port.label}`], `${eq.code} ${port.label}`, {
        entity: { kind: 'port', id: port.id, equipmentId: eq.id },
        kindLabel: 'Port',
        title: `${eq.code} · ${port.label}`,
        subtitle: port.connectedFiberId ? 'Brassé' : port.status === 'fault' ? 'En défaut' : 'Libre',
        rackId: eq.rackId,
      });
    }
  }
  for (const f of site.fibers) {
    consider([f.code, f.name], f.code, {
      entity: { kind: 'fiber', id: f.id },
      kindLabel: f.kind === 'trunk_cable' ? 'Rocade' : 'Jarretière',
      title: f.code,
      subtitle: `${f.lengthMeters} m · ${f.name}`,
    });
  }
  for (const xc of site.crossConnects) {
    consider([xc.reference, xc.name, xc.orderNumber, xc.clientName], xc.reference, {
      entity: { kind: 'cross_connect', id: xc.id },
      kindLabel: 'Circuit',
      title: xc.reference,
      subtitle: `${xc.clientName} · ${xc.polarity}`,
    });
  }
  for (const pw of site.pathways) {
    consider([pw.code, pw.name], pw.code, {
      entity: { kind: 'pathway', id: pw.id },
      kindLabel: 'Chemin de câbles',
      title: pw.code,
      subtitle: pw.name,
    });
  }

  // Les ports sont nombreux : à pertinence égale, salles, baies et câbles passent devant
  const kindRank = (r: SearchResult) => (r.entity.kind === 'port' ? 1 : 0);
  return results
    .sort((a, b) => a.score - b.score || kindRank(a) - kindRank(b) || a.title.localeCompare(b.title))
    .slice(0, limit);
}
