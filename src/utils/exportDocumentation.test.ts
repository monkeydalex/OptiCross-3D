import { describe, expect, test } from 'bun:test';
import { INITIAL_TELECOM_SITE, syncSitePortStatuses } from '../data/initialSiteData';
import type { FiberConnection, TelecomSite } from '../types/telecom';
import { buildOpticalBudgetForFibers } from './opticalCalculations';
import { buildPdfEngineeringReport, pdfText } from './exportDocumentation';

const site = syncSitePortStatuses(INITIAL_TELECOM_SITE);
const xc1 = site.crossConnects[0];
const budgetOf = (s: TelecomSite, ids: string[]) =>
  buildOpticalBudgetForFibers(s, ids, 'Parcours de test', 'XC-TEST');

describe('texte du PDF (police standard, jeu Latin-1)', () => {
  test('garde les accents français', () => {
    expect(pdfText('Hébergeur · Salle Opérateur · Jarretière · Façade · Côté')).toBe(
      'Hébergeur · Salle Opérateur · Jarretière · Façade · Côté'
    );
  });

  test('remplace les caractères que la police ne sait pas écrire', () => {
    expect(pdfText('A → B ↔ C — D ▲ E ’ F …')).toBe("A -> B <-> C - D E ' F ...");
    expect(pdfText('Switch Cœur Client')).toBe('Switch Coeur Client');
    for (const ch of pdfText('SALLE MMR (MEET-ME ROOM — ZONE) ✓ ≥ 1 ● ★')) {
      expect(ch.charCodeAt(0)).toBeLessThanOrEqual(0xff);
    }
  });
});

describe('dossier technique PDF', () => {
  const doc = buildPdfEngineeringReport(site, budgetOf(site, xc1.fiberIds));
  const content = doc.output();

  test('tient sur plusieurs pages', () => {
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(2);
  });

  test('liste tous les équipements de toutes les baies', () => {
    for (const eq of site.equipments) expect(content).toContain(eq.code);
  });

  test('contient toutes les baies et les accents (encodés en Latin-1)', () => {
    for (const rk of site.racks) expect(content).toContain(rk.code);
    expect(content).toContain('Opérateur'); // é en un octet, pas retiré
  });

  test('explique les codes des chemins de câbles par leur nom', () => {
    expect(content).toContain('CDC-SOL-ROCADES');
    expect(content).toContain('Chemin Sous Faux Plancher Inter-Salles');
    expect(content).toContain('Sous faux plancher');
  });

  test('un long parcours ajoute des pages au lieu de déborder', () => {
    const model = site.fibers[0];
    const extra: FiberConnection[] = Array.from({ length: 40 }, (_, i) => ({
      ...model,
      id: `fib-long-${i}`,
      code: `JAR-LONG-${i}`,
    }));
    const big = { ...site, fibers: [...site.fibers, ...extra] };
    const longDoc = buildPdfEngineeringReport(big, budgetOf(big, extra.map((f) => f.id)));
    expect(longDoc.getNumberOfPages()).toBeGreaterThan(doc.getNumberOfPages());
    const longContent = longDoc.output();
    expect(longContent).toContain('JAR-LONG-39');
  });
});
