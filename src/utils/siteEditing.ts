import type { Equipment, FiberConnection, PolarityMode, RoomType, TelecomSite, TrunkCapacityFO } from '../types/telecom';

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

// Un port de tiroir est un LC duplex : 2 fibres par port (12FO = 6 ports, 24FO = 12, 48FO = 24).
export function patchPanelPortCount(capacity: TrunkCapacityFO): number {
  return Math.max(1, Math.ceil(Number.parseInt(capacity, 10) / 2));
}

// Ajuste le nombre de ports des tiroirs à leur capacité (sites enregistrés avant cette règle).
// Les ports manquants sont ajoutés ; un port en trop n'est retiré que s'il est libre,
// pour ne jamais casser un brassage existant. Les modèles de tiroir de la bibliothèque
// sont alignés aussi. Renvoie le même objet si rien ne change.
export function fitPatchPanelPorts(site: TelecomSite): TelecomSite {
  const usedPortIds = new Set(site.fibers.flatMap((f) => [f.sourcePortId, f.targetPortId]));
  let changed = false;
  const equipments = site.equipments.map((eq) => {
    if (eq.category !== 'patch_panel' || !eq.trunkCapacity || eq.ports.length === 0) return eq;
    const target = patchPanelPortCount(eq.trunkCapacity);
    if (eq.ports.length === target) return eq;
    const ports = [...eq.ports];
    while (ports.length > target) {
      const last = ports[ports.length - 1];
      if (last.connectedFiberId || last.rearConnectedFiberId || usedPortIds.has(last.id)) break;
      ports.pop();
    }
    const model = ports[ports.length - 1];
    const prefix = model.id.replace(/-P\d+$/, '');
    const ids = new Set(ports.map((p) => p.id));
    for (let n = ports.length + 1; ports.length < target; n++) {
      const nn = String(n).padStart(2, '0');
      const id = `${prefix}-P${nn}`;
      if (ids.has(id)) continue;
      ids.add(id);
      ports.push({
        id,
        number: ports.length + 1,
        label: `Port ${String(ports.length + 1).padStart(2, '0')}`,
        connector: model.connector,
        status: 'free',
        role: model.role,
        wavelengthNm: model.wavelengthNm,
        customAttributes: [],
      });
    }
    if (ports.length === eq.ports.length) return eq;
    changed = true;
    return { ...eq, ports };
  });
  const library = site.library.map((tpl) => {
    if (tpl.category !== 'patch_panel' || !tpl.trunkCapacity) return tpl;
    const count = patchPanelPortCount(tpl.trunkCapacity);
    if (tpl.defaultPortCount === count) return tpl;
    changed = true;
    return { ...tpl, defaultPortCount: count };
  });
  return changed ? { ...site, equipments, library } : site;
}

// Code par défaut d'un équipement installé depuis la bibliothèque : baie + position,
// ex. BAIE-OP-01-TIROIR-U16 (unique : un suffixe est ajouté si le code est déjà pris).
export function defaultEquipmentCode(
  site: TelecomSite,
  rackCode: string,
  category: Equipment['category'],
  uPosition: number
): string {
  const base = `${rackCode}-${category === 'patch_panel' ? 'TIROIR' : 'EQ'}-U${String(uPosition).padStart(2, '0')}`;
  const used = new Set(site.equipments.map((e) => e.code));
  let code = base;
  for (let n = 2; used.has(code); n++) code = `${base}-${n}`;
  return code;
}
