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
