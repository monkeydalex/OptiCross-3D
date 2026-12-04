import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import { buildOpticalBudgetForFibers } from './opticalCalculations';
import {
  buildCableLabelsPdf,
  buildPatchingSheetPdf,
  cableLabelPayload,
  describeFiberEnd,
  findBudgetCircuit,
} from './fieldDocuments';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);
const rocade = site.fibers.find((f) => f.id === 'fib-xc1-hop2');

describe('documents terrain', () => {
  test("une extrémité se lit baie / équipement / port", () => {
    expect(describeFiberEnd(site, 'eq-sfr-tiroir-24fo', 'TIROIR-SFR-24FO-P01')).toBe('BAIE-SFR / TIROIR-SFR-24FO / Port 01');
  });

  test('le QR code d’une rocade porte son code et ses deux extrémités', () => {
    if (!rocade) throw new Error('Rocade introuvable');
    const payload = cableLabelPayload(site, rocade);
    expect(payload).toContain('Rocade CABLE-24FO-SFR-MMR');
    expect(payload).toContain('A: BAIE-SFR / TIROIR-SFR-24FO / Port 01');
    expect(payload).toContain('45 m · 24FO');
  });

  test('une étiquette par câble : 24 par page', async () => {
    const doc = await buildCableLabelsPdf(site);
    expect(doc.getNumberOfPages()).toBe(Math.ceil(site.fibers.length / 24));
  });

  test('la fiche de brassage retrouve le circuit par sa référence', async () => {
    const xc = site.crossConnects[0];
    const budget = buildOpticalBudgetForFibers(site, xc.fiberIds, 'titre', xc.reference);
    expect(findBudgetCircuit(site, budget)?.id).toBe(xc.id);
    expect(findBudgetCircuit(site, { crossConnectId: xc.id })?.id).toBe(xc.id);
    const doc = await buildPatchingSheetPdf(site, budget);
    expect(doc.getNumberOfPages()).toBe(1);
  });
});
