import type { Equipment, TelecomSite } from '../types/telecom';

export type RackSlotProblem =
  | { kind: 'overflow' }
  | { kind: 'overlap'; equipment: Equipment };

// Vérifie qu'un équipement de `uHeight` unités posé à partir de `uPosition` tient dans la baie
// sans recouvrir un autre équipement. `ignoreEquipmentId` : l'équipement qu'on déplace.
export function findRackSlotProblem(
  site: TelecomSite,
  rackId: string,
  uPosition: number,
  uHeight: number,
  ignoreEquipmentId?: string
): RackSlotProblem | null {
  const rack = site.racks.find((r) => r.id === rackId);
  const top = uPosition + uHeight - 1;
  if (!rack || uPosition < 1 || top > rack.uTotal) return { kind: 'overflow' };

  const overlapping = site.equipments.find(
    (eq) =>
      eq.rackId === rackId &&
      eq.id !== ignoreEquipmentId &&
      uPosition <= eq.uPosition + eq.uHeight - 1 &&
      eq.uPosition <= top
  );
  return overlapping ? { kind: 'overlap', equipment: overlapping } : null;
}

export function describeRackSlotProblem(problem: RackSlotProblem, uTotal: number): string {
  return problem.kind === 'overflow'
    ? `L'équipement dépasse de la baie (positions U1 à U${uTotal}).`
    : `Emplacement déjà occupé par ${problem.equipment.code} (U${problem.equipment.uPosition} à U${
        problem.equipment.uPosition + problem.equipment.uHeight - 1
      }).`;
}

// Première position U libre pour un équipement de `uHeight` unités, en cherchant à partir de `from`
// puis en repartant du bas de la baie. `extra` : emplacements déjà pris mais pas encore dans le site
// (l'équipement qu'on vient d'installer). null si la baie est pleine.
export function nextFreeU(
  site: TelecomSite,
  rackId: string,
  uHeight: number,
  from: number,
  extra: { uPosition: number; uHeight: number }[] = []
): number | null {
  const rack = site.racks.find((r) => r.id === rackId);
  if (!rack) return null;
  const busy = [...site.equipments.filter((eq) => eq.rackId === rackId), ...extra];
  const fits = (u: number) =>
    u + uHeight - 1 <= rack.uTotal &&
    !busy.some((b) => u <= b.uPosition + b.uHeight - 1 && b.uPosition <= u + uHeight - 1);
  for (let i = 0; i < rack.uTotal; i++) {
    const u = ((Math.max(1, from) - 1 + i) % rack.uTotal) + 1;
    if (fits(u)) return u;
  }
  return null;
}
