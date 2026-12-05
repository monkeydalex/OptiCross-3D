import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE } from '../data/initialSiteData';
import { findRackSlotProblem, nextFreeU } from './rackSlots';

const site = INITIAL_TELECOM_SITE;

describe('emplacements U dans une baie', () => {
  test('refuse un équipement posé sur le SWAG (U22-U23 de la baie opérateur)', () => {
    expect(findRackSlotProblem(site, 'rack-op-01', 22, 2)).toMatchObject({
      kind: 'overlap',
      equipment: { id: 'eq-op-swag' },
    });
    // Chevauchement partiel : U21-U22
    expect(findRackSlotProblem(site, 'rack-op-01', 21, 2)?.kind).toBe('overlap');
  });

  test('accepte un emplacement libre juste à côté', () => {
    expect(findRackSlotProblem(site, 'rack-op-01', 20, 2)).toBeNull();
    expect(findRackSlotProblem(site, 'rack-op-01', 24, 2)).toBeNull();
  });

  test('refuse un équipement qui dépasse le haut ou le bas de la baie (42U)', () => {
    expect(findRackSlotProblem(site, 'rack-op-02', 40, 4)).toEqual({ kind: 'overflow' });
    expect(findRackSlotProblem(site, 'rack-op-02', 0, 2)).toEqual({ kind: 'overflow' });
    expect(findRackSlotProblem(site, 'rack-op-02', 41, 2)).toBeNull();
  });

  test("ignore l'équipement qu'on déplace", () => {
    expect(findRackSlotProblem(site, 'rack-op-01', 22, 2, 'eq-op-swag')).toBeNull();
  });
});

describe('prochain emplacement libre', () => {
  test('saute le SWAG (U22-U23) et l’équipement qu’on vient de poser', () => {
    expect(nextFreeU(site, 'rack-op-01', 2, 20)).toBe(20);
    expect(nextFreeU(site, 'rack-op-01', 2, 20, [{ uPosition: 20, uHeight: 2 }])).toBe(24);
  });

  test('repart du bas de la baie après le haut, null si la baie est pleine', () => {
    const rack = site.racks.find((r) => r.id === 'rack-op-01');
    expect(nextFreeU(site, 'rack-op-01', 1, (rack?.uTotal ?? 0) + 5)).not.toBeNull();
    expect(nextFreeU(site, 'rack-op-01', 1, 1, [{ uPosition: 1, uHeight: rack?.uTotal ?? 0 }])).toBeNull();
  });
});
