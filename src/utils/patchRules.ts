import type { Equipment, FiberConnection, Port, Rack, Room, TelecomSite } from '../types/telecom';
import { faceForFiberKind, fiberIdOnPortFace } from './portFaces';

// Règles de brassage, communes à la scène 3D et à l'atelier : quel câble relie deux ports,
// et pourquoi un branchement est refusé (message en langage simple pour l'utilisateur).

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

// Un port en défaut ou réservé à une commande ne se brasse pas
export function portStatusBlockReason(eq: Equipment, port: Port): string | null {
  if (port.status === 'fault') return `${eq.code} ${port.label} est en défaut : faites-le réparer avant de le brancher.`;
  if (port.status === 'reserved') return `${eq.code} ${port.label} est réservé à une commande : il ne peut pas être utilisé.`;
  return null;
}

// Type de câble imposé par l'emplacement des deux ports
export function inferPatchKind(site: TelecomSite, a: PortRef, b: PortRef): PatchKind | null {
  const src = resolve(site, a);
  const dst = resolve(site, b);
  if (!src || !dst) return null;
  if (src.room?.id !== dst.room?.id) return 'trunk_cable';
  return src.room?.type === 'mmr' && src.rack?.id !== dst.rack?.id ? 'cross_connect_jumper' : 'patch_cord';
}

// Un port peut-il servir de départ ? Il lui faut au moins une face libre.
export function checkPatchSource(site: TelecomSite, ref: PortRef): PatchCheck {
  const end = resolve(site, ref);
  if (!end) return { ok: false, reason: 'Port introuvable.' };
  const blocked = portStatusBlockReason(end.eq, end.port);
  if (blocked) return { ok: false, reason: blocked };
  const frontFree = !end.port.connectedFiberId;
  const rearFree = end.eq.category === 'patch_panel' && !end.port.rearConnectedFiberId;
  if (!frontFree && !rearFree) {
    return {
      ok: false,
      reason:
        end.eq.category === 'patch_panel'
          ? `${portName(end)} est déjà occupé devant et derrière : débranchez-le d'abord.`
          : `${portName(end)} est déjà occupé : débranchez-le d'abord.`,
    };
  }
  return { ok: true, kind: frontFree ? 'patch_cord' : 'trunk_cable' };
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
  return { ok: true, kind };
}

// Branchement direct (scène 3D) : type de câble déduit, puis toutes les règles
export function checkPatch(site: TelecomSite, a: PortRef, b: PortRef): PatchCheck {
  const src = resolve(site, a);
  const dst = resolve(site, b);
  if (!src || !dst) return { ok: false, reason: 'Port introuvable.' };
  const kind = inferPatchKind(site, a, b);
  if (!kind) return { ok: false, reason: 'Port introuvable.' };
  if (kind === 'trunk_cable' && src.room?.type !== 'mmr' && dst.room?.type !== 'mmr') {
    return {
      ok: false,
      reason: `${src.room?.name.split(' (')[0] ?? 'Cette salle'} et ${dst.room?.name.split(' (')[0] ?? 'cette salle'} ne se relient pas directement : chaque rocade va d'une salle vers la salle MMR.`,
    };
  }
  return checkPatchEnds(site, a, b, kind);
}
