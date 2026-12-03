import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE } from '../data/initialSiteData';
import { findRackSlotProblem } from './rackSlots';

const site = INITIAL_TELECOM_SITE;

describe('emplacements U dans une baie', () => {
  test('refuse un équipement posé sur le SWAG (U22-U23 de la baie SFR)', () => {
    expect(findRackSlotProblem(site, 'rack-sfr-01', 22, 2)).toMatchObject({
      kind: 'overlap',
      equipment: { id: 'eq-sfr-swag' },
    });
    // Chevauchement partiel : U21-U22
    expect(findRackSlotProblem(site, 'rack-sfr-01', 21, 2)?.kind).toBe('overlap');
  });

  test('accepte un emplacement libre juste à côté', () => {
    expect(findRackSlotProblem(site, 'rack-sfr-01', 20, 2)).toBeNull();
    expect(findRackSlotProblem(site, 'rack-sfr-01', 24, 2)).toBeNull();
  });

  test('refuse un équipement qui dépasse le haut ou le bas de la baie (42U)', () => {
    expect(findRackSlotProblem(site, 'rack-op-02', 40, 4)).toEqual({ kind: 'overflow' });
    expect(findRackSlotProblem(site, 'rack-op-02', 0, 2)).toEqual({ kind: 'overflow' });
    expect(findRackSlotProblem(site, 'rack-op-02', 41, 2)).toBeNull();
  });

  test("ignore l'équipement qu'on déplace", () => {
    expect(findRackSlotProblem(site, 'rack-sfr-01', 22, 2, 'eq-sfr-swag')).toBeNull();
  });
});
