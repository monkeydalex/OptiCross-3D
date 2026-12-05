import type { FiberConnection, PolarityMode, RoomType, TelecomSite, TrunkCapacityFO } from '../types/telecom';

// Suppressions : un équipement emporte les fibres qui y sont branchées ; une baie emporte
// ses équipements. Les cross-connects perdent les fibres supprimées mais restent (commandes).
// Les états des ports (libre / occupé) sont recalculés ensuite par syncSitePortStatuses.

function withoutEquipments(site: TelecomSite, equipmentIds: Set<string>): TelecomSite {
  const removedFibers = new Set(
    site.fibers
      .filter((f) => equipmentIds.has(f.sourceEquipmentId) || equipmentIds.has(f.targetEquipmentId))
      .map((f) => f.id)
  );
  return {
    ...site,
    equipments: site.equipments.filter((eq) => !equipmentIds.has(eq.id)),
    fibers: site.fibers.filter((f) => !removedFibers.has(f.id)),
    crossConnects: site.crossConnects.map((xc) => ({
      ...xc,
      fiberIds: xc.fiberIds.filter((id) => !removedFibers.has(id)),
    })),
  };
}

export function removeEquipment(site: TelecomSite, equipmentId: string): TelecomSite {
  return withoutEquipments(site, new Set([equipmentId]));
}

export function removeRack(site: TelecomSite, rackId: string): TelecomSite {
  const equipmentIds = new Set(site.equipments.filter((eq) => eq.rackId === rackId).map((eq) => eq.id));
  const next = withoutEquipments(site, equipmentIds);
  return { ...next, racks: next.racks.filter((rk) => rk.id !== rackId) };
}

// Ce qu'une suppression emporterait, pour le message de confirmation
export function describeRemoval(
  site: TelecomSite,
  target: { kind: 'rack' | 'equipment'; id: string }
): { equipments: number; fibers: number } {
  const equipmentIds = new Set(
    target.kind === 'rack'
      ? site.equipments.filter((eq) => eq.rackId === target.id).map((eq) => eq.id)
      : [target.id]
  );
  const fibers = site.fibers.filter(
    (f) => equipmentIds.has(f.sourceEquipmentId) || equipmentIds.has(f.targetEquipmentId)
  ).length;
  return { equipments: equipmentIds.size, fibers };
}

// Code de fibre libre (PREFIXE-NNN) : partir du nombre de fibres ne suffit pas après une suppression
// Préfixe du code d'un nouveau câble, le même qu'il soit posé en 3D ou dans l'atelier
export function fiberCodePrefix(
  kind: FiberConnection['kind'],
  polarity: PolarityMode,
  sourceRoomType: RoomType | undefined,
  trunkCapacity: TrunkCapacityFO
): string {
  if (kind === 'trunk_cable') return `CABLE-${trunkCapacity}`;
  if (kind === 'cross_connect_jumper') return polarity.includes('Mono') ? 'JAR-XC-MONO' : 'JAR-XC-BI';
  return sourceRoomType === 'operator' ? 'JAR-OP' : 'JAR-CLI';
}

export function uniqueFiberCode(site: TelecomSite, prefix: string): string {
  const used = new Set(site.fibers.map((f) => f.code));
  let n = site.fibers.length + 1;
  const codeFor = (k: number) => `${prefix}-${String(k).padStart(3, '0')}`;
  while (used.has(codeFor(n))) n++;
  return codeFor(n);
}
