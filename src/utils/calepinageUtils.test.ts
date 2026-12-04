import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE } from '../data/initialSiteData';
import {
  findTileOccupant,
  flipRackFrontRearOrientation,
  isRackFlipped,
  relocateRackToTile,
} from './calepinageUtils';

const site = INITIAL_TELECOM_SITE;
const rack = (id: string) => {
  const r = site.racks.find((rk) => rk.id === id);
  if (!r) throw new Error(`Baie introuvable : ${id}`);
  return r;
};
const room = (id: string) => {
  const r = site.rooms.find((rm) => rm.id === id);
  if (!r) throw new Error(`Salle introuvable : ${id}`);
  return r;
};
const facesNorth = (label: string) => label.includes('Avant au Nord');

describe('même sens de baie en 2D et en 3D', () => {
  test('la rotation 3D de chaque baie correspond à sa fiche (Baie Avant au Nord / au Sud)', () => {
    for (const rk of site.racks) {
      expect({ baie: rk.id, auNord: isRackFlipped(rk) }).toEqual({
        baie: rk.id,
        auNord: facesNorth(rk.calepinage.orientationLabel),
      });
    }
  });

  test('une baie déplacée en rangée sud se tourne vers l’allée (avant au nord), et inversement', () => {
    const versSud = relocateRackToTile(rack('rack-op-01'), room('room-operator'), 'E', 5);
    expect(isRackFlipped(versSud)).toBe(true);
    expect(facesNorth(versSud.calepinage.orientationLabel)).toBe(true);

    const versNord = relocateRackToTile(rack('rack-op-02'), room('room-operator'), 'E', 2);
    expect(isRackFlipped(versNord)).toBe(false);
    expect(facesNorth(versNord.calepinage.orientationLabel)).toBe(false);
  });

  test('inverser une baie garde la fiche et la rotation d’accord', () => {
    const flipped = flipRackFrontRearOrientation(rack('rack-op-01'));
    expect(isRackFlipped(flipped)).toBe(facesNorth(flipped.calepinage.orientationLabel));
  });
});

describe('une dalle ne porte qu’une baie', () => {
  test('la dalle C-02 de la salle opérateur est occupée par la baie opérateur', () => {
    expect(findTileOccupant(site, 'room-operator', 'C', 2)?.id).toBe('rack-op-01');
  });

  test('une dalle libre, ou occupée par la baie qu’on déplace, est disponible', () => {
    expect(findTileOccupant(site, 'room-operator', 'E', 2)).toBeNull();
    expect(findTileOccupant(site, 'room-operator', 'C', 2, 'rack-op-01')).toBeNull();
  });

  test('la même dalle dans une autre salle est indépendante', () => {
    expect(findTileOccupant(site, 'room-client', 'C', 2)?.id).toBe('rack-client-01');
    expect(findTileOccupant(site, 'room-mmr', 'C', 2)).toBeNull();
  });
});
