import type { Equipment, FiberConnection, Port, Rack, Room, TelecomSite } from '../types/telecom';
import { estimateCableLength, suggestPathwayIds } from './cableRouting';
import { faceForFiberKind, fiberIdOnPortFace } from './portFaces';

// Règles de brassage, communes à la scène 3D et à l'atelier : quel câble relie deux ports,
// et pourquoi un branchement est refusé (message en langage simple pour l'utilisateur).
//
// Logique du terrain :
// - une jarretière relie deux ports d'une même salle, dans la baie ou vers une baie proche
//   (25 m au plus) ;
// - on ne change de salle que par une rocade déjà posée : c'est un câble entre deux tiroirs,
//   pré-raccordé port à port (le port 03 d'un côté arrive sur le port 03 de l'autre). Brancher
//   une jarretière sur un tiroir de rocade prolonge donc automatiquement la liaison jusqu'à
//   l'autre baie.

export interface PortRef {
  equipmentId: string;
  portId: string;
}

export type PatchKind = FiberConnection['kind'];

export type PatchCheck =
  | { ok: true; kind: PatchKind }
  | { ok: false; reason: string };

interface PortEnd {
  eq: Equipment;
  port: Port;
  rack?: Rack;
  room?: Room;
}

export const MAX_PATCH_CORD_METERS = 25;

export const PATCH_KIND_LABELS: Record<PatchKind, string> = {
  patch_cord: 'jarretière',
  cross_connect_jumper: 'jarretière cross-connect',
  trunk_cable: 'rocade',
};

function resolve(site: TelecomSite, ref: PortRef): PortEnd | null {
  const eq = site.equipments.find((e) => e.id === ref.equipmentId);
  const port = eq?.ports.find((p) => p.id === ref.portId);
  if (!eq || !port) return null;
  const rack = site.racks.find((r) => r.id === eq.rackId);
  const room = site.rooms.find((r) => r.id === rack?.roomId);
  return { eq, port, rack, room };
}

const portName = (end: PortEnd) => `${end.eq.code} ${end.port.label}`;
const roomName = (room?: Room) => room?.name.split(' (')[0] ?? 'cette salle';

// Un port en défaut ou réservé à une commande ne se brasse pas
export function portStatusBlockReason(eq: Equipment, port: Port): string | null {
  if (port.status === 'fault') return `${eq.code} ${port.label} est en défaut : faites-le réparer avant de le brancher.`;
  if (port.status === 'reserved') return `${eq.code} ${port.label} est réservé à une commande : il ne peut pas être utilisé.`;
  return null;
}

// Rocade posée à l'arrière d'un tiroir, et le tiroir qu'elle relie
export interface TrunkLink {
  cable: FiberConnection;
  peer: Equipment;
}

export function trunkLinkOf(site: TelecomSite, equipmentId: string): TrunkLink | null {
  const cable = site.fibers.find(
    (f) => f.kind === 'trunk_cable' && (f.sourceEquipmentId === equipmentId || f.targetEquipmentId === equipmentId)
  );
  if (!cable) return null;
  const peerId = cable.sourceEquipmentId === equipmentId ? cable.targetEquipmentId : cable.sourceEquipmentId;
  const peer = site.equipments.find((e) => e.id === peerId);
  return peer ? { cable, peer } : null;
}

// Port d'arrivée, de l'autre côté de la rocade : même numéro, sur le tiroir relié
export function trunkPeerPort(
  site: TelecomSite,
  ref: PortRef
): { link: TrunkLink; eq: Equipment; port: Port } | null {
  const end = resolve(site, ref);
  if (!end || end.eq.category !== 'patch_panel') return null;
  const link = trunkLinkOf(site, end.eq.id);
  const port = link?.peer.ports.find((p) => p.number === end.port.number);
  return link && port ? { link, eq: link.peer, port } : null;
}

// État d'un port de rocade, d'après les jarretières branchées devant à chaque bout :
// aucune (rocade au repos), d'un seul côté (à moitié branchée), des deux côtés (route complète).
export type RocadeState = 'idle' | 'half' | 'complete';

export const ROCADE_STATE_LABELS: Record<RocadeState, string> = {
  idle: 'au repos : aucune jarretière à chaque bout',
  half: 'à moitié branchée : jarretière d’un seul côté',
  complete: 'route optique complète : jarretière des deux côtés',
};

export function rocadePortState(
  site: TelecomSite,
  ref: PortRef
): { state: RocadeState; peer: NonNullable<ReturnType<typeof trunkPeerPort>> } | null {
  const end = resolve(site, ref);
  const peer = trunkPeerPort(site, ref);
  if (!end || !peer) return null;
  const sides = Number(Boolean(end.port.connectedFiberId)) + Number(Boolean(peer.port.connectedFiberId));
  return { state: sides === 2 ? 'complete' : sides === 1 ? 'half' : 'idle', peer };
}

// Longueur d'une nouvelle rocade : la scène 3D est une maquette resserrée, une estimation
// géométrique sous-estime donc les rocades. On reprend la longueur déclarée d'une rocade qui
// relie déjà les deux mêmes salles par le même passage (aérien ou sous faux plancher).
export function existingTrunkLength(
  site: TelecomSite,
  equipmentIdA: string,
  equipmentIdB: string,
  underfloor: boolean
): number | null {
  const roomOf = (equipmentId: string) => {
    const rackId = site.equipments.find((e) => e.id === equipmentId)?.rackId;
    return site.racks.find((r) => r.id === rackId)?.roomId;
  };
  const rooms = [roomOf(equipmentIdA), roomOf(equipmentIdB)].sort().join('|');
  const isUnderfloor = (f: FiberConnection) =>
    f.pathwayIds.some((id) => site.pathways.find((p) => p.id === id)?.type === 'underfloor_tray');
  const lengths = site.fibers
    .filter(
      (f) =>
        f.kind === 'trunk_cable' &&
        isUnderfloor(f) === underfloor &&
        [roomOf(f.sourceEquipmentId), roomOf(f.targetEquipmentId)].sort().join('|') === rooms
    )
    .map((f) => f.lengthMeters);
  return lengths.length > 0 ? Math.max(...lengths) : null;
}

// Longueur estimée d'une jarretière entre deux ports (par les chemins de câbles aériens)
function jumperLength(site: TelecomSite, src: PortEnd, dst: PortEnd, kind: PatchKind): number | null {
  if (!src.rack || !dst.rack) return null;
  const pathwayIds = suggestPathwayIds(site.pathways, 'overhead', src.rack, dst.rack, 'front');
  return estimateCableLength(
    site.pathways,
    { rack: src.rack, uPosition: src.eq.uPosition, uHeight: src.eq.uHeight },
    { rack: dst.rack, uPosition: dst.eq.uPosition, uHeight: dst.eq.uHeight },
    kind,
    pathwayIds
  );
}

// Changer de salle : uniquement par une rocade de la baie de départ
function roomChangeReason(site: TelecomSite, src: PortEnd, dst: PortEnd): string {
  const peer = trunkPeerPort(site, { equipmentId: src.eq.id, portId: src.port.id });
  if (peer) {
    const peerRack = site.racks.find((r) => r.id === peer.eq.rackId);
    return `Inutile de tirer un câble : ${portName(src)} est déjà relié par la rocade ${peer.link.cable.code} à ${peer.eq.code} ${peer.port.label} (${peerRack?.code ?? 'autre baie'}). Pour aller plus loin, branchez une jarretière de l'autre côté.`;
  }
  const trunkPanels = site.equipments
    .filter((e) => e.rackId === src.eq.rackId && e.category === 'patch_panel')
    .map((e) => ({ e, link: trunkLinkOf(site, e.id) }))
    .filter((x): x is { e: Equipment; link: TrunkLink } => x.link !== null)
    .map(({ e, link }) => {
      const peerRack = site.racks.find((r) => r.id === link.peer.rackId);
      return `${e.code} (rocade vers ${peerRack?.code ?? link.peer.code})`;
    });
  if (trunkPanels.length === 0) {
    return `${roomName(src.room)} et ${roomName(dst.room)} ne se relient que par une rocade, et la baie ${src.rack?.code ?? ''} n'en a pas.`;
  }
  return `On ne change de salle que par une rocade. Branchez d'abord une jarretière sur ${trunkPanels.join(' ou ')} : la rocade prolonge automatiquement vers l'autre baie.`;
}

// Type de câble imposé par l'emplacement des deux ports
export function inferPatchKind(site: TelecomSite, a: PortRef, b: PortRef): PatchKind | null {
  const src = resolve(site, a);
  const dst = resolve(site, b);
  if (!src || !dst) return null;
  if (src.room?.id !== dst.room?.id) return 'trunk_cable';
  return src.room?.type === 'mmr' && src.rack?.id !== dst.rack?.id ? 'cross_connect_jumper' : 'patch_cord';
}

// Un port peut-il servir de départ ? Il lui faut sa face avant libre (l'arrière d'un tiroir
// appartient à sa rocade).
export function checkPatchSource(site: TelecomSite, ref: PortRef): PatchCheck {
  const end = resolve(site, ref);
  if (!end) return { ok: false, reason: 'Port introuvable.' };
  const blocked = portStatusBlockReason(end.eq, end.port);
  if (blocked) return { ok: false, reason: blocked };
  if (end.port.connectedFiberId) {
    return { ok: false, reason: `${portName(end)} est déjà occupé : débranchez-le d'abord.` };
  }
  return { ok: true, kind: 'patch_cord' };
}

// Contrôles qui valent quel que soit le type de câble choisi
export function checkPatchEnds(site: TelecomSite, a: PortRef, b: PortRef, kind: PatchKind): PatchCheck {
  const src = resolve(site, a);
  const dst = resolve(site, b);
  if (!src || !dst) return { ok: false, reason: 'Port introuvable.' };
  if (src.eq.id === dst.eq.id && src.port.id === dst.port.id) {
    return { ok: false, reason: 'Un port ne peut pas être relié à lui-même.' };
  }
  if (src.eq.id === dst.eq.id) {
    return {
      ok: false,
      reason: `Les deux ports sont sur le même équipement (${src.eq.code}) : le câble ferait une boucle sans rien relier.`,
    };
  }
  for (const end of [src, dst]) {
    const blocked = portStatusBlockReason(end.eq, end.port);
    if (blocked) return { ok: false, reason: blocked };
  }
  if (kind === 'trunk_cable') {
    const active = [src, dst].find((end) => end.eq.category !== 'patch_panel');
    if (active) {
      return {
        ok: false,
        reason: `${active.eq.code} est un équipement actif : une rocade relie deux tiroirs optiques. Branchez l'équipement par une jarretière sur un tiroir de sa salle.`,
      };
    }
    const capA = src.eq.trunkCapacity;
    const capB = dst.eq.trunkCapacity;
    if (capA && capB && capA !== capB) {
      return {
        ok: false,
        reason: `Capacités différentes : ${src.eq.code} reçoit une rocade ${capA}, ${dst.eq.code} une rocade ${capB}. Choisissez un tiroir de même capacité.`,
      };
    }
    for (const [end, other] of [
      [src, dst],
      [dst, src],
    ] as const) {
      const link = trunkLinkOf(site, end.eq.id);
      if (!link) continue;
      return {
        ok: false,
        reason:
          link.peer.id === other.eq.id
            ? `${src.eq.code} et ${dst.eq.code} sont déjà reliés par la rocade ${link.cable.code} : branchez simplement une jarretière sur le tiroir, la rocade suit automatiquement.`
            : `${end.eq.code} a déjà sa rocade (${link.cable.code} vers ${link.peer.code}) : un tiroir ne reçoit qu'une rocade.`,
      };
    }
    if (src.port.number !== dst.port.number) {
      return {
        ok: false,
        reason: `Une rocade relie chaque port au port de même numéro : ${portName(src)} arrive sur ${dst.eq.code} ${src.port.label}.`,
      };
    }
  }
  for (const [end, side] of [
    [src, 'départ'],
    [dst, 'arrivée'],
  ] as const) {
    const fiberId = fiberIdOnPortFace(end.eq, end.port, kind);
    if (fiberId) {
      const fiber = site.fibers.find((f) => f.id === fiberId);
      const face =
        end.eq.category === 'patch_panel'
          ? faceForFiberKind(end.eq, kind) === 'rear'
            ? ' à l’arrière'
            : ' à l’avant'
          : '';
      return {
        ok: false,
        reason: `Port d'${side} occupé : ${portName(end)} est déjà relié${face} par ${fiber?.code ?? 'une fibre'}. Débranchez-le d'abord.`,
      };
    }
  }
  if (kind !== 'trunk_cable') {
    const length = jumperLength(site, src, dst, kind);
    if (length !== null && length > MAX_PATCH_CORD_METERS) {
      return {
        ok: false,
        reason: `Trop loin pour une jarretière : environ ${Math.round(length)} m (${MAX_PATCH_CORD_METERS} m au plus). Passez par un tiroir de rocade.`,
      };
    }
    // La rocade du tiroir doit pouvoir prolonger la liaison de l'autre côté
    for (const end of [src, dst]) {
      if (end.eq.category !== 'patch_panel' || end.port.rearConnectedFiberId) continue;
      const link = trunkLinkOf(site, end.eq.id);
      if (!link) continue;
      const peer = trunkPeerPort(site, { equipmentId: end.eq.id, portId: end.port.id });
      if (!peer) {
        return {
          ok: false,
          reason: `La rocade ${link.cable.code} n'a pas de ${end.port.label} sur ${link.peer.code} : choisissez un autre port.`,
        };
      }
      if (peer.port.rearConnectedFiberId) {
        return {
          ok: false,
          reason: `De l'autre côté de la rocade, ${peer.eq.code} ${peer.port.label} est déjà pris : choisissez un autre port.`,
        };
      }
    }
  }
  return { ok: true, kind };
}

// Branchement direct (scène 3D) : jarretière ou cross-connect dans la salle ; pour changer de
// salle, il faut passer par la rocade d'un tiroir.
export function checkPatch(site: TelecomSite, a: PortRef, b: PortRef): PatchCheck {
  const src = resolve(site, a);
  const dst = resolve(site, b);
  if (!src || !dst) return { ok: false, reason: 'Port introuvable.' };
  if (src.room?.id !== dst.room?.id) return { ok: false, reason: roomChangeReason(site, src, dst) };
  const kind = inferPatchKind(site, a, b);
  if (!kind) return { ok: false, reason: 'Port introuvable.' };
  return checkPatchEnds(site, a, b, kind);
}

// Pose d'une nouvelle rocade (atelier) : entre deux tiroirs qui n'en ont pas encore,
// d'une salle vers la salle MMR
export function checkTrunkInstall(site: TelecomSite, a: PortRef, b: PortRef): PatchCheck {
  const src = resolve(site, a);
  const dst = resolve(site, b);
  if (!src || !dst) return { ok: false, reason: 'Port introuvable.' };
  if (src.room?.id === dst.room?.id) {
    return { ok: false, reason: 'Une rocade relie deux salles. Dans une même salle, utilisez une jarretière.' };
  }
  if (src.room?.type !== 'mmr' && dst.room?.type !== 'mmr') {
    return {
      ok: false,
      reason: `${roomName(src.room)} et ${roomName(dst.room)} ne se relient pas directement : chaque rocade va d'une salle vers la salle MMR.`,
    };
  }
  return checkPatchEnds(site, a, b, 'trunk_cable');
}

// Brins de rocade à activer quand une jarretière arrive sur un tiroir de rocade : la liaison
// continue, port de même numéro, jusqu'au tiroir de l'autre baie.
export function rocadeStrandsFor(site: TelecomSite, fiber: FiberConnection): FiberConnection[] {
  if (fiber.kind === 'trunk_cable') return [];
  const strands: FiberConnection[] = [];
  const ends = [
    { equipmentId: fiber.sourceEquipmentId, portId: fiber.sourcePortId },
    { equipmentId: fiber.targetEquipmentId, portId: fiber.targetPortId },
  ];
  for (const ref of ends) {
    const end = resolve(site, ref);
    if (!end || end.eq.category !== 'patch_panel' || end.port.rearConnectedFiberId) continue;
    const peer = trunkPeerPort(site, ref);
    if (!peer || peer.port.rearConnectedFiberId) continue;
    const cable = peer.link.cable;
    const n = end.port.number;
    const nn = String(n).padStart(2, '0');
    const fromThisSide = cable.sourceEquipmentId === end.eq.id;
    const id = `${cable.id.replace(/-p\d{2}$/, '')}-p${nn}`;
    const mono = fiber.polarity === 'Mono-Fibre (1FO Simplex)';
    strands.push({
      ...cable,
      id,
      sourceEquipmentId: fromThisSide ? end.eq.id : peer.eq.id,
      sourcePortId: fromThisSide ? end.port.id : peer.port.id,
      targetEquipmentId: fromThisSide ? peer.eq.id : end.eq.id,
      targetPortId: fromThisSide ? peer.port.id : end.port.id,
      polarity: fiber.polarity,
      activeStrandsUsed: mono
        ? `Brin FO #${String(2 * n - 1).padStart(2, '0')} sur ${cable.trunkCapacity ?? ''}`.trim()
        : `Brins FO #${String(2 * n - 1).padStart(2, '0')} & #${String(2 * n).padStart(2, '0')} sur ${cable.trunkCapacity ?? ''}`.trim(),
      customAttributes: [
        {
          id: `${id}-attr`,
          key: 'Brins de rocade',
          value: `Port ${nn} ↔ Port ${nn}, activés automatiquement au brassage`,
        },
      ],
    });
  }
  return strands;
}

// Inverse de rocadeStrandsFor : quand une jarretière est retirée, les brins de rocade activés
// automatiquement sur son port redeviennent inactifs, sauf si l'autre bout est encore brassé.
export function rocadeStrandsReleasedBy(site: TelecomSite, fiber: FiberConnection): string[] {
  if (fiber.kind === 'trunk_cable') return [];
  const released: string[] = [];
  const ends = [
    { equipmentId: fiber.sourceEquipmentId, portId: fiber.sourcePortId },
    { equipmentId: fiber.targetEquipmentId, portId: fiber.targetPortId },
  ];
  for (const ref of ends) {
    const end = resolve(site, ref);
    const strandId = end?.eq.category === 'patch_panel' ? end.port.rearConnectedFiberId : undefined;
    const strand = strandId ? site.fibers.find((f) => f.id === strandId) : undefined;
    if (!strand || !strand.customAttributes?.some((a) => a.key === 'Brins de rocade')) continue;
    const otherSide =
      strand.sourcePortId === ref.portId
        ? { equipmentId: strand.targetEquipmentId, portId: strand.targetPortId }
        : { equipmentId: strand.sourceEquipmentId, portId: strand.sourcePortId };
    const other = resolve(site, otherSide);
    if (other?.port.connectedFiberId && other.port.connectedFiberId !== fiber.id) continue;
    released.push(strand.id);
  }
  return released;
}

// Arrivée proposée pour un type de câble donné, d'après le site réel (aucun équipement codé
// en dur) : port de même numéro en priorité, puis tiroir avant équipement actif.
export function suggestPatchTarget(site: TelecomSite, source: PortRef, kind: PatchKind): PortRef | null {
  const sourcePort = resolve(site, source)?.port;
  if (!sourcePort) return null;
  const candidates = site.equipments
    .filter((eq) => eq.id !== source.equipmentId)
    .flatMap((eq) => eq.ports.map((port) => ({ eq, port })))
    .sort(
      (a, b) =>
        Number(b.port.number === sourcePort.number) - Number(a.port.number === sourcePort.number) ||
        Number(b.eq.category === 'patch_panel') - Number(a.eq.category === 'patch_panel')
    );
  for (const { eq, port } of candidates) {
    const ref = { equipmentId: eq.id, portId: port.id };
    const check = kind === 'trunk_cable' ? checkTrunkInstall(site, source, ref) : checkPatch(site, source, ref);
    if (check.ok && check.kind === kind) return ref;
  }
  return null;
}

// Premier couple de ports libres qui permet ce type de câble
export function suggestPatchPair(site: TelecomSite, kind: PatchKind): { source: PortRef; target: PortRef } | null {
  for (const eq of site.equipments) {
    for (const port of eq.ports) {
      const source = { equipmentId: eq.id, portId: port.id };
      if (kind !== 'trunk_cable' && !checkPatchSource(site, source).ok) continue;
      const target = suggestPatchTarget(site, source, kind);
      if (target) return { source, target };
    }
  }
  return null;
}
