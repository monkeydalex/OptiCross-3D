import type { Equipment, FiberConnection, Port } from '../types/telecom';

// Un port de tiroir optique a deux faces : la jarretière se branche devant,
// la rocade (câble multi-fibres) derrière. Un équipement actif n'a qu'une face.
export type PortFace = 'front' | 'rear';

export function faceForFiberKind(
  equipment: Pick<Equipment, 'category'>,
  kind: FiberConnection['kind']
): PortFace {
  return equipment.category === 'patch_panel' && kind === 'trunk_cable' ? 'rear' : 'front';
}

// Fibre branchée sur la face qu'utiliserait une fibre de ce type
export function fiberIdOnPortFace(
  equipment: Pick<Equipment, 'category'>,
  port: Port,
  kind: FiberConnection['kind']
): string | undefined {
  return faceForFiberKind(equipment, kind) === 'rear'
    ? port.rearConnectedFiberId
    : port.connectedFiberId;
}

export function isPortFaceFree(
  equipment: Pick<Equipment, 'category'>,
  port: Port,
  kind: FiberConnection['kind']
): boolean {
  return !fiberIdOnPortFace(equipment, port, kind);
}

// Port utilisé sur au moins une de ses faces
export function isPortInUse(port: Port): boolean {
  return Boolean(port.connectedFiberId || port.rearConnectedFiberId);
}
