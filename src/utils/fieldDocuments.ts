import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { FiberConnection, TelecomSite } from '../types/telecom';
import type { OpticalBudgetReport } from './opticalCalculations';
import { pdfText } from './exportDocumentation';

// Documents pour le terrain, sur fond blanc pour l'impression :
// - planche d'étiquettes de câbles avec QR code (format A4, 3 × 8 étiquettes) ;
// - fiche de brassage du circuit affiché, à remplir par le technicien.

const KIND_LABEL: Record<FiberConnection['kind'], string> = {
  trunk_cable: 'Rocade',
  patch_cord: 'Jarretière',
  cross_connect_jumper: 'Jarretière cross-connect',
};

export function describeFiberEnd(site: TelecomSite, equipmentId: string, portId: string): string {
  const eq = site.equipments.find((e) => e.id === equipmentId);
  const rack = eq && site.racks.find((r) => r.id === eq.rackId);
  const port = eq?.ports.find((p) => p.id === portId);
  return [rack?.code, eq?.code, port?.label].filter(Boolean).join(' / ');
}

// Contenu du QR code : texte court et lisible par n'importe quel lecteur, sans lien externe
export function cableLabelPayload(site: TelecomSite, fiber: FiberConnection): string {
  return [
    `OPTICROSS ${site.code}`,
    `${KIND_LABEL[fiber.kind]} ${fiber.code}`,
    `A: ${describeFiberEnd(site, fiber.sourceEquipmentId, fiber.sourcePortId)}`,
    `B: ${describeFiberEnd(site, fiber.targetEquipmentId, fiber.targetPortId)}`,
    `${fiber.lengthMeters} m · ${fiber.trunkCapacity ?? fiber.polarity}`,
  ].join('\n');
}

const qrDataUrl = (text: string) => QRCode.toDataURL(text, { margin: 0, width: 180, errorCorrectionLevel: 'M' });

const clean = (text: string) => pdfText(text);

export async function buildCableLabelsPdf(site: TelecomSite): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const cols = 3;
  const rows = 8;
  const marginX = 8;
  const marginY = 12;
  const w = (210 - marginX * 2) / cols;
  const h = (297 - marginY * 2) / rows;
  const fibers = [...site.fibers].sort((a, b) => a.kind.localeCompare(b.kind) || a.code.localeCompare(b.code));

  for (let i = 0; i < fibers.length; i++) {
    const slot = i % (cols * rows);
    if (i > 0 && slot === 0) doc.addPage();
    const f = fibers[i];
    const x = marginX + (slot % cols) * w;
    const y = marginY + Math.floor(slot / cols) * h;

    // Trait de découpe et liseré à la couleur de la gaine
    doc.setDrawColor(200, 200, 200);
    doc.setLineDashPattern([1, 1], 0);
    doc.rect(x + 1, y + 1, w - 2, h - 2);
    doc.setLineDashPattern([], 0);
    doc.setFillColor(f.JacketColorHex || '#64748b');
    doc.rect(x + 1, y + 1, 2.2, h - 2, 'F');

    const qrSize = h - 8;
    doc.addImage(await qrDataUrl(cableLabelPayload(site, f)), 'PNG', x + w - qrSize - 4, y + 4, qrSize, qrSize);

    const textX = x + 5.5;
    const textW = w - qrSize - 11;
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    // Le code tient sur une ligne : la police rétrécit plutôt que de couper le code
    const code = clean(f.code);
    let codeSize = 7.5;
    doc.setFontSize(codeSize);
    while (doc.getTextWidth(code) > textW && codeSize > 5) {
      codeSize -= 0.25;
      doc.setFontSize(codeSize);
    }
    doc.text(code, textX, y + 7);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.6);
    doc.setTextColor(71, 85, 105);
    doc.text(clean(`${KIND_LABEL[f.kind]} · ${f.lengthMeters} m`), textX, y + 13);
    doc.setTextColor(15, 23, 42);
    const ends = [
      `A : ${describeFiberEnd(site, f.sourceEquipmentId, f.sourcePortId)}`,
      `B : ${describeFiberEnd(site, f.targetEquipmentId, f.targetPortId)}`,
    ];
    doc.text(doc.splitTextToSize(clean(ends.join('\n')), textW).slice(0, 6), textX, y + 17.5);
  }

  doc.setFontSize(6);
  doc.setTextColor(120, 120, 120);
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    doc.text(clean(`OptiCross 3D — ${site.code} — étiquettes de câbles — page ${p} / ${total}`), 105, 292, {
      align: 'center',
    });
  }
  return doc;
}

// Selon l'appelant, le bilan porte l'identifiant ou la référence du circuit
export function findBudgetCircuit(site: TelecomSite, budget: Pick<OpticalBudgetReport, 'crossConnectId'>) {
  return site.crossConnects.find((c) => c.id === budget.crossConnectId || c.reference === budget.crossConnectId);
}

export async function buildPatchingSheetPdf(site: TelecomSite, budget: OpticalBudgetReport): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const xc = findBudgetCircuit(site, budget);
  const M = 14;
  let y = 18;

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(clean('Fiche de brassage'), M, y);
  doc.setFontSize(10);
  doc.text(clean(xc?.reference ?? budget.title), M, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const info = xc
    ? [
        `${xc.name}`,
        `Commande ${xc.orderNumber} · Client ${xc.clientName} · Opérateur ${xc.operatorName}`,
        `${xc.polarity} · ${xc.wavelengthNm} nm · Site ${site.code} (${site.city})`,
      ]
    : [`Parcours tracé · Site ${site.code}`];
  doc.text(doc.splitTextToSize(clean(info.join('\n')), 140), M, y + 13);
  if (xc) {
    doc.addImage(await qrDataUrl(`OPTICROSS ${site.code}\nCircuit ${xc.reference}\nCommande ${xc.orderNumber}`), 'PNG', 210 - M - 28, 10, 28, 28);
  }
  y = 52;

  // Tableau des tronçons, dans l'ordre de pose
  const colX = [M, M + 9, M + 42, M + 100, M + 158, M + 172];
  const headers = ['#', 'Type / code', 'Départ', 'Arrivée', 'Long.', 'Fait'];
  doc.setFillColor(241, 245, 249);
  doc.rect(M, y - 4.5, 210 - M * 2, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(15, 23, 42);
  headers.forEach((h, i) => doc.text(clean(h), colX[i] + 1, y));
  y += 6;

  doc.setFont('helvetica', 'normal');
  for (const hop of budget.hops) {
    const f = hop.fiber;
    const cells = [
      `${hop.stepIndex}`,
      `${KIND_LABEL[f.kind]}\n${f.code}`,
      `${hop.sourceRoom.name}\n${describeFiberEnd(site, f.sourceEquipmentId, f.sourcePortId)}`,
      `${hop.targetRoom.name}\n${describeFiberEnd(site, f.targetEquipmentId, f.targetPortId)}`,
      `${f.lengthMeters} m`,
    ];
    const widths = [8, 32, 56, 56, 13];
    const lines = cells.map((c, i) => doc.splitTextToSize(clean(c), widths[i]) as string[]);
    const rowH = Math.max(...lines.map((l) => l.length)) * 3.4 + 3;
    if (y + rowH > 250) {
      doc.addPage();
      y = 20;
    }
    lines.forEach((l, i) => doc.text(l, colX[i] + 1, y));
    doc.setDrawColor(100, 116, 139);
    doc.rect(colX[5] + 3, y - 3, 4, 4);
    doc.setDrawColor(226, 232, 240);
    doc.line(M, y + rowH - 4, 210 - M, y + rowH - 4);
    y += rowH;
  }

  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(
    clean(
      `Bilan calculé : ${budget.totalLengthMeters.toFixed(1)} m · ${budget.totalAttenuationDb.toFixed(2)} dB · marge ${budget.opticalMarginDb.toFixed(2)} dB`
    ),
    M,
    y
  );

  // Zone à remplir sur place
  y = Math.max(y + 10, 238);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const fields = ['Réalisé par', 'Date', 'Atténuation mesurée (dB)', 'Signature'];
  fields.forEach((label, i) => {
    const fx = M + (i % 2) * 92;
    const fy = y + Math.floor(i / 2) * 14;
    doc.text(clean(label), fx, fy);
    doc.setDrawColor(148, 163, 184);
    doc.line(fx, fy + 7, fx + 84, fy + 7);
  });

  doc.setFontSize(6);
  doc.setTextColor(120, 120, 120);
  doc.text(clean(`OptiCross 3D — ${site.code} — fiche générée le ${new Date().toLocaleDateString('fr-FR')}`), 105, 290, {
    align: 'center',
  });
  return doc;
}

export async function downloadCableLabels(site: TelecomSite): Promise<void> {
  (await buildCableLabelsPdf(site)).save(`Etiquettes_${site.code.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`);
}

export async function downloadPatchingSheet(site: TelecomSite, budget: OpticalBudgetReport): Promise<void> {
  const name = (budget.crossConnectId ?? site.code).replace(/[^A-Za-z0-9_-]/g, '_');
  (await buildPatchingSheetPdf(site, budget)).save(`Fiche_brassage_${name}.pdf`);
}
