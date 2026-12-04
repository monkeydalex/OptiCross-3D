import type { TelecomSite } from '../types/telecom';
import type { OpticalBudgetReport } from './opticalCalculations';

// Les outils d'export (jsPDF, html2canvas, purify : environ 380 Ko) ne sont chargés qu'au
// premier export, au lieu d'alourdir le chargement initial de l'application.
// La promesse échoue si le chargement est impossible (hors ligne avant un premier export).

export async function exportPdfReport(site: TelecomSite, budget: OpticalBudgetReport): Promise<void> {
  const { downloadPdfEngineeringReport } = await import('./exportDocumentation');
  downloadPdfEngineeringReport(site, budget);
}

export async function exportSvgDiagram(site: TelecomSite, budget: OpticalBudgetReport): Promise<void> {
  const { downloadSvgEngineeringDiagram } = await import('./exportDocumentation');
  downloadSvgEngineeringDiagram(site, budget);
}

// Documents terrain (étiquettes à QR code, fiche de brassage) : chargés eux aussi à la demande
export async function exportCableLabels(site: TelecomSite): Promise<void> {
  const { downloadCableLabels } = await import('./fieldDocuments');
  await downloadCableLabels(site);
}

export async function exportPatchingSheet(site: TelecomSite, budget: OpticalBudgetReport): Promise<void> {
  const { downloadPatchingSheet } = await import('./fieldDocuments');
  await downloadPatchingSheet(site, budget);
}

export const EXPORT_UNAVAILABLE_MESSAGE =
  "Export impossible : les outils d'export n'ont pas pu être chargés (pas de connexion ?).";

// Préchargement discret après l'ouverture : le service worker met ainsi les outils d'export
// en cache, et l'export reste possible hors ligne même sans avoir exporté auparavant.
export function prefetchExportTools(delayMs = 4000): void {
  window.setTimeout(() => {
    import('./exportDocumentation').catch((err) =>
      console.warn("Préchargement des outils d'export impossible :", err)
    );
  }, delayMs);
}
