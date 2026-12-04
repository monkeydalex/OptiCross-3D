import { jsPDF } from 'jspdf';
import { TelecomSite } from '../types/telecom';
import { OpticalBudgetReport } from './opticalCalculations';
import { isUnderfloorPathway, pathwayDisplayName } from './cableRouting';

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateTechnicalSvgDocument(
  site: TelecomSite,
  budget: OpticalBudgetReport
): string {
  const width = 1400;
  const height = 980;
  const dateStr = new Date().toLocaleDateString('fr-FR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const mapX = (xM: number) => Math.round(700 + xM * 52);
  const mapZ = (zM: number) => Math.round(265 + zM * 26);

  const activeFiberIds = new Set(budget.hops.map((h) => h.fiber.id));

  let roomsSvg = '';
  site.rooms.forEach((rm) => {
    const rx = mapX(rm.bounds.x - rm.bounds.width / 2);
    const ry = mapZ(rm.bounds.z - rm.bounds.depth / 2);
    const rw = Math.round(rm.bounds.width * 52);
    const rh = Math.round(rm.bounds.depth * 26);
    roomsSvg += `
      <g>
        <rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="6" fill="#0f172a" stroke="${rm.colorHex}" stroke-width="2" stroke-dasharray="6,3" />
        <rect x="${rx}" y="${ry}" width="${rw}" height="28" rx="4" fill="${rm.colorHex}" fill-opacity="0.18" />
        <text x="${rx + 12}" y="${ry + 19}" fill="#f8fafc" font-family="Plus Jakarta Sans, sans-serif" font-size="11.5" font-weight="700">${escapeXml(rm.name)}</text>
        <text x="${rx + rw - 12}" y="${ry + 19}" text-anchor="end" fill="#cbd5e1" font-family="IBM Plex Mono, monospace" font-size="9.5">${escapeXml(rm.code)}</text>
      </g>
    `;
  });

  let pathwaysSvg = '';
  site.pathways.forEach((pw) => {
    if (pw.waypoints.length < 2) return;
    const pts = pw.waypoints.map(([x, , z]) => `${mapX(x)},${mapZ(z)}`).join(' ');
    pathwaysSvg += `
      <g>
        <polyline points="${pts}" fill="none" stroke="${pw.colorHex}" stroke-opacity="0.25" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />
        <polyline points="${pts}" fill="none" stroke="${pw.colorHex}" stroke-opacity="0.7" stroke-width="2" stroke-dasharray="4,4" />
      </g>
    `;
  });

  let racksSvg = '';
  site.racks.forEach((rk) => {
    const cx = mapX(rk.position3D[0]);
    const cz = mapZ(rk.position3D[2]);
    const rw = 108;
    const rh = 56;
    racksSvg += `
      <g>
        <rect x="${cx - rw / 2}" y="${cz - rh / 2}" width="${rw}" height="${rh}" rx="4" fill="#1e293b" stroke="#64748b" stroke-width="1.5" />
        <text x="${cx}" y="${cz - 8}" text-anchor="middle" fill="#f8fafc" font-family="IBM Plex Mono, monospace" font-size="10.5" font-weight="600">${escapeXml(rk.code)}</text>
        <text x="${cx}" y="${cz + 6}" text-anchor="middle" fill="#38bdf8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">${escapeXml(rk.calepinage.tileRangeLabel)}</text>
        <text x="${cx}" y="${cz + 19}" text-anchor="middle" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="8.5">${escapeXml(rk.calepinage.rowLabel.slice(0, 14))} · ${escapeXml(rk.calepinage.positionInRow)}</text>
      </g>
    `;
  });

  let fibersPhysicalSvg = '';
  site.fibers.forEach((fib) => {
    const eqA = site.equipments.find((e) => e.id === fib.sourceEquipmentId);
    const eqB = site.equipments.find((e) => e.id === fib.targetEquipmentId);
    if (!eqA || !eqB) return;
    const rkA = site.racks.find((r) => r.id === eqA.rackId);
    const rkB = site.racks.find((r) => r.id === eqB.rackId);
    if (!rkA || !rkB) return;

    const x1 = mapX(rkA.position3D[0]);
    const y1 = mapZ(rkA.position3D[2]);
    const x2 = mapX(rkB.position3D[0]);
    const y2 = mapZ(rkB.position3D[2]);
    const isActive = activeFiberIds.has(fib.id);
    const isTrunk = fib.kind === 'trunk_cable';
    const midY = mapZ(0) + (isActive ? -8 : 8);

    const pathD =
      rkA.id === rkB.id
        ? `M ${x1 - 25} ${y1} C ${x1 - 55} ${y1 - 35}, ${x1 + 55} ${y1 - 35}, ${x1 + 25} ${y1}`
        : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;

    fibersPhysicalSvg += `
      <path d="${pathD}" fill="none" stroke="${isActive ? fib.JacketColorHex : '#475569'}" stroke-width="${isTrunk ? (isActive ? 6 : 3) : isActive ? 3 : 1.2}" stroke-opacity="${isActive ? 1 : 0.4}" />
    `;
  });

  let logicalNodesSvg = '';
  const hops = budget.hops;
  if (hops.length > 0) {
    interface LogicalStation {
      roomCode: string;
      rackCode: string;
      eqName: string;
      eqCode: string;
      portLabel: string;
      connector: string;
      colorHex: string;
    }

    const stations: LogicalStation[] = [];
    hops.forEach((h, i) => {
      if (i === 0) {
        stations.push({
          roomCode: h.sourceRoom.code,
          rackCode: h.sourceRack.code,
          eqName: h.sourceEquipment.name,
          eqCode: h.sourceEquipment.code,
          portLabel: h.sourcePort.label,
          connector: h.sourcePort.connector,
          colorHex: h.sourceRoom.colorHex,
        });
      }
      stations.push({
        roomCode: h.targetRoom.code,
        rackCode: h.targetRack.code,
        eqName: h.targetEquipment.name,
        eqCode: h.targetEquipment.code,
        portLabel: h.targetPort.label,
        connector: h.targetPort.connector,
        colorHex: h.targetRoom.colorHex,
      });
    });

    const startX = 95;
    const endX = 1305;
    const stepX = stations.length > 1 ? (endX - startX) / (stations.length - 1) : 0;
    const nodeY = 560;

    hops.forEach((h, idx) => {
      const xA = Math.round(startX + idx * stepX);
      const xB = Math.round(startX + (idx + 1) * stepX);
      const midX = Math.round((xA + xB) / 2);
      const isTrunk = h.fiber.kind === 'trunk_cable';
      const typeLabel = isTrunk
        ? `CÂBLE ROCADE ${h.fiber.trunkCapacity || '24FO'}`
        : h.fiber.kind === 'cross_connect_jumper'
        ? `JARRETIÈRE XC (${h.fiber.polarity.split(' ')[0]})`
        : `JARRETIÈRE (${h.fiber.polarity.split(' ')[0]})`;

      logicalNodesSvg += `
        <g>
          <line x1="${xA + 70}" y1="${nodeY}" x2="${xB - 70}" y2="${nodeY}" stroke="${h.fiber.JacketColorHex}" stroke-width="${isTrunk ? 6 : 3}" />
          <rect x="${midX - 64}" y="${nodeY - 40}" width="128" height="32" rx="4" fill="#090d16" stroke="${h.fiber.JacketColorHex}" stroke-width="1.2" />
          <text x="${midX}" y="${nodeY - 26}" text-anchor="middle" fill="#f8fafc" font-family="IBM Plex Mono, monospace" font-size="8.5" font-weight="700">${escapeXml(typeLabel)}</text>
          <text x="${midX}" y="${nodeY - 14}" text-anchor="middle" fill="#cbd5e1" font-family="IBM Plex Mono, monospace" font-size="8">OS2 · ${h.fiber.lengthMeters}m · -${h.calculatedLossDb}dB</text>
        </g>
      `;
    });

    stations.forEach((st, idx) => {
      const cx = Math.round(startX + idx * stepX);
      logicalNodesSvg += `
        <g>
          <rect x="${cx - 72}" y="${nodeY - 45}" width="144" height="96" rx="6" fill="#0f172a" stroke="${st.colorHex}" stroke-width="2" />
          <rect x="${cx - 72}" y="${nodeY - 45}" width="144" height="20" rx="4" fill="${st.colorHex}" fill-opacity="0.25" />
          <text x="${cx}" y="${nodeY - 31}" text-anchor="middle" fill="#f8fafc" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">${escapeXml(st.rackCode)}</text>
          <text x="${cx}" y="${nodeY - 10}" text-anchor="middle" fill="#e2e8f0" font-family="Plus Jakarta Sans, sans-serif" font-size="9.5" font-weight="700">${escapeXml(st.eqCode)}</text>
          <text x="${cx}" y="${nodeY + 6}" text-anchor="middle" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="8.5">${escapeXml(st.eqName.slice(0, 22))}</text>
          <rect x="${cx - 56}" y="${nodeY + 16}" width="112" height="24" rx="3" fill="#1e293b" stroke="#475569" stroke-width="1" />
          <text x="${cx}" y="${nodeY + 32}" text-anchor="middle" fill="#fbbf24" font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="600">${escapeXml(st.portLabel)} (${escapeXml(st.connector)})</text>
        </g>
      `;
    });
  }

  let tableRowsSvg = '';
  hops.forEach((h, idx) => {
    const rowY = 755 + idx * 24;
    const nature =
      h.fiber.kind === 'trunk_cable'
        ? `Câble Rocade ${h.fiber.trunkCapacity || '24FO'} (Hébergeur)`
        : `Jarretière ${h.fiber.polarity.split(' ')[0]}`;
    tableRowsSvg += `
      <g>
        <line x1="50" y1="${rowY + 6}" x2="960" y2="${rowY + 6}" stroke="#1e293b" stroke-width="1" />
        <text x="58" y="${rowY}" fill="#f59e0b" font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="600">#0${h.stepIndex}</text>
        <text x="95" y="${rowY}" fill="#38bdf8" font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="600">${escapeXml(nature)}</text>
        <text x="295" y="${rowY}" fill="#cbd5e1" font-family="Plus Jakarta Sans, sans-serif" font-size="9.5">${escapeXml(h.sourceRack.code)} · ${escapeXml(h.sourceEquipment.code)} (${escapeXml(h.sourcePort.label)})</text>
        <text x="565" y="${rowY}" fill="#cbd5e1" font-family="Plus Jakarta Sans, sans-serif" font-size="9.5">${escapeXml(h.targetRack.code)} · ${escapeXml(h.targetEquipment.code)} (${escapeXml(h.targetPort.label)})</text>
        <text x="820" y="${rowY}" fill="#f8fafc" font-family="IBM Plex Mono, monospace" font-size="9.5">OS2 · ${h.fiber.lengthMeters}m</text>
        <text x="905" y="${rowY}" fill="#fbbf24" font-family="IBM Plex Mono, monospace" font-size="9.5">-${h.calculatedLossDb.toFixed(2)} dB</text>
      </g>
    `;
  });

  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#020617" />
  <rect x="24" y="24" width="${width - 48}" height="${height - 48}" fill="none" stroke="#334155" stroke-width="2" />
  <rect x="30" y="30" width="${width - 60}" height="${height - 60}" fill="none" stroke="#1e293b" stroke-width="1" />

  <rect x="30" y="30" width="${width - 60}" height="52" fill="#0f172a" />
  <line x1="30" y1="82" x2="${width - 30}" y2="82" stroke="#334155" stroke-width="1.5" />
  <text x="50" y="54" fill="#f8fafc" font-family="Plus Jakarta Sans, sans-serif" font-size="15.5" font-weight="700">DOSSIER CROSS-CONNECT MONOMODE OS2 (JARRETIÈRES VS CÂBLES ROCADES 24FO/12FO) — ${escapeXml(site.name)}</text>
  <text x="50" y="72" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="10.5">Salle MMR : Accès Exclusif Hébergeur Tiers · Liaison : ${escapeXml(budget.title)}</text>
  <text x="${width - 50}" y="60" text-anchor="end" fill="#f59e0b" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="600">DATE: ${escapeXml(dateStr)}</text>

  <text x="50" y="106" fill="#e2e8f0" font-family="Plus Jakarta Sans, sans-serif" font-size="13" font-weight="700">01. PLAN PHYSIQUE 2D — BAIE OPÉRATEUR (CÂBLE 24FO) ↔ SALLE MMR (CROSS-CONNECT) ↔ BAIE CLIENT (CÂBLE 12FO)</text>
  ${pathwaysSvg}
  ${roomsSvg}
  ${fibersPhysicalSvg}
  ${racksSvg}

  <line x1="30" y1="435" x2="${width - 30}" y2="435" stroke="#1e293b" stroke-width="1.5" />
  <text x="50" y="462" fill="#e2e8f0" font-family="Plus Jakarta Sans, sans-serif" font-size="13" font-weight="700">02. SCHÉMA LOGIQUE DE BOUT EN BOUT (${escapeXml(budget.title)})</text>
  ${logicalNodesSvg}

  <line x1="30" y1="685" x2="${width - 30}" y2="685" stroke="#1e293b" stroke-width="1.5" />
  <text x="50" y="712" fill="#e2e8f0" font-family="Plus Jakarta Sans, sans-serif" font-size="13" font-weight="700">03. CARNET DE CÂBLAGE (NATURE PHYSIQUE : JARRETIÈRE VS CÂBLE ROCADE) &amp; BILAN OPTIQUE OS2</text>
  
  <rect x="50" y="722" width="910" height="20" fill="#0f172a" />
  <text x="58" y="736" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">#</text>
  <text x="95" y="736" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">TYPE (JARRETIÈRE / CÂBLE)</text>
  <text x="295" y="736" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">EXTRÉMITÉ A (ORIGINE)</text>
  <text x="565" y="736" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">EXTRÉMITÉ B (DESTINATION)</text>
  <text x="820" y="736" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">MODE / LONG.</text>
  <text x="905" y="736" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9" font-weight="600">PERTE</text>
  ${tableRowsSvg}

  <rect x="985" y="700" width="365" height="235" rx="4" fill="#0f172a" stroke="#475569" stroke-width="1.5" />
  <rect x="985" y="700" width="365" height="30" rx="4" fill="#1e293b" />
  <text x="1000" y="720" fill="#f8fafc" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">CARTOUCHE &amp; BILAN OPTIQUE OS2</text>
  
  <text x="1000" y="752" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="10">Longueur Totale Optique :</text>
  <text x="1335" y="752" text-anchor="end" fill="#f8fafc" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">${budget.totalLengthMeters.toFixed(1)} m (${budget.hops.length} tronçons)</text>

  <text x="1000" y="776" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="10">Standard Fibre / Onde :</text>
  <text x="1335" y="776" text-anchor="end" fill="#38bdf8" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">100% OS2 Monomode (${budget.wavelengthNm} nm)</text>

  <text x="1000" y="800" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="10">Atténuation Cumulée :</text>
  <text x="1335" y="800" text-anchor="end" fill="#fbbf24" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">-${budget.totalAttenuationDb.toFixed(2)} dB</text>

  <text x="1000" y="824" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="10">Puissance Émise / Reçue :</text>
  <text x="1335" y="824" text-anchor="end" fill="#10b981" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">+${budget.txPowerDbm.toFixed(1)} dBm → ${budget.rxPowerDbm.toFixed(2)} dBm</text>

  <text x="1000" y="848" fill="#94a3b8" font-family="Plus Jakarta Sans, sans-serif" font-size="10">Marge Optique Disponible :</text>
  <text x="1335" y="848" text-anchor="end" fill="#10b981" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">+${budget.opticalMarginDb.toFixed(2)} dB</text>

  <line x1="985" y1="868" x2="1350" y2="868" stroke="#334155" stroke-width="1" />
  <text x="1000" y="890" fill="#cbd5e1" font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="600">ROCADE OPÉRATEUR : Câble 24FO · ROCADE CLIENT : Câble 12FO</text>
  <text x="1000" y="908" fill="#94a3b8" font-family="IBM Plex Mono, monospace" font-size="9">SALLE MMR : Déploiement exclusif Hébergeur Tiers</text>
  <text x="1000" y="924" fill="#64748b" font-family="IBM Plex Mono, monospace" font-size="9">DOCUMENT GÉNÉRÉ PAR OPTICROSS 3D CAO</text>
</svg>`;
}

export function downloadSvgEngineeringDiagram(
  site: TelecomSite,
  budget: OpticalBudgetReport
): void {
  const svgContent = generateTechnicalSvgDocument(site, budget);
  const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const cleanCode = (budget.crossConnectId || site.code).replace(/[^a-zA-Z0-9-_]/g, '_');
  a.download = `Schema_OptiCross_OS2_${cleanCode}.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// =============================================================================
// DOSSIER TECHNIQUE PDF (A4 paysage, plusieurs pages)
// =============================================================================

// La police standard du PDF (Helvetica) n'écrit que le jeu Latin-1 : les accents français
// y sont, mais pas les flèches, tirets longs ou symboles. On les remplace par un équivalent.
const PDF_REPLACEMENTS: [RegExp, string][] = [
  [/↔/g, '<->'],
  [/[→⇒➜]/g, '->'],
  [/[←⇐]/g, '<-'],
  [/[—–‑]/g, '-'],
  [/[‘’‚]/g, "'"],
  [/[“”„]/g, '"'],
  [/…/g, '...'],
  [/[•●]/g, '-'],
  [/≥/g, '>='],
  [/≤/g, '<='],
  [/œ/g, 'oe'],
  [/Œ/g, 'OE'],
];

export function pdfText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PDF_REPLACEMENTS) out = out.replace(pattern, replacement);
  // Tout autre caractère hors Latin-1 (▲, ▼, ✓, ★…) est retiré, puis les espaces doublés résorbés
  return Array.from(out)
    .filter((ch) => (ch.codePointAt(0) ?? 0) <= 0xff)
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim();
}

const PAGE_W = 297;
const PAGE_H = 210;
const MARGIN = 12;
const CONTENT_BOTTOM = 194;
type Rgb = [number, number, number];
const C = {
  page: [10, 15, 29] as Rgb,
  panel: [15, 23, 42] as Rgb,
  row: [30, 41, 59] as Rgb,
  border: [71, 85, 105] as Rgb,
  title: [248, 250, 252] as Rgb,
  text: [203, 213, 225] as Rgb,
  muted: [148, 163, 184] as Rgb,
  amber: [245, 158, 11] as Rgb,
  sky: [56, 189, 248] as Rgb,
  green: [16, 185, 129] as Rgb,
  yellow: [251, 191, 36] as Rgb,
};

// Page PDF avec curseur vertical : ensureSpace() ouvre une nouvelle page au lieu de déborder
class PdfPage {
  y = 0;
  constructor(private doc: jsPDF, private site: TelecomSite, private subtitle: string) {
    this.decorate(true);
  }

  private decorate(first: boolean) {
    const { doc } = this;
    doc.setFillColor(...C.page);
    doc.rect(0, 0, PAGE_W, PAGE_H, 'F');
    doc.setDrawColor(51, 65, 85);
    doc.setLineWidth(0.5);
    doc.rect(6, 6, PAGE_W - 12, PAGE_H - 12);
    doc.setFillColor(...C.panel);
    doc.rect(6, 6, PAGE_W - 12, first ? 20 : 12, 'F');
    this.write(
      first
        ? `Dossier d'ingénierie cross-connect monomode OS2 — ${this.site.code}`
        : `${this.site.code} — Dossier d'ingénierie (suite)`,
      MARGIN,
      first ? 14 : 13.5,
      { size: first ? 12 : 9, bold: true, color: C.title }
    );
    if (first) {
      this.write(this.subtitle, MARGIN, 21, { size: 8, color: C.muted, maxWidth: PAGE_W - 2 * MARGIN });
    }
    this.y = first ? 34 : 26;
  }

  ensureSpace(height: number): boolean {
    if (this.y + height <= CONTENT_BOTTOM) return false;
    this.doc.addPage();
    this.decorate(false);
    return true;
  }

  // Texte raccourci (« ... ») s'il dépasse maxWidth
  write(
    text: string,
    x: number,
    y: number,
    opts: { size?: number; bold?: boolean; color?: Rgb; maxWidth?: number; align?: 'left' | 'right' } = {}
  ) {
    const { doc } = this;
    doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    doc.setFontSize(opts.size ?? 7);
    doc.setTextColor(...(opts.color ?? C.text));
    let value = pdfText(text);
    if (opts.maxWidth !== undefined && doc.getTextWidth(value) > opts.maxWidth) {
      while (value.length > 1 && doc.getTextWidth(`${value}...`) > opts.maxWidth) value = value.slice(0, -1);
      value = `${value.trimEnd()}...`;
    }
    doc.text(value, x, y, opts.align === 'right' ? { align: 'right' } : undefined);
  }

  section(title: string) {
    this.ensureSpace(14);
    this.write(title, MARGIN, this.y, { size: 9.5, bold: true, color: C.amber });
    this.y += 5;
  }

  // Tableau : l'en-tête est répété en haut de chaque nouvelle page
  table(
    columns: { label: string; width: number; align?: 'right' }[],
    rows: { cells: string[]; colors?: Rgb[]; group?: boolean }[]
  ) {
    const rowH = 6.2;
    const header = () => {
      this.doc.setFillColor(...C.row);
      this.doc.rect(MARGIN, this.y, PAGE_W - 2 * MARGIN, 6.5, 'F');
      let x = MARGIN + 2;
      for (const col of columns) {
        this.write(col.label, col.align === 'right' ? x + col.width - 4 : x, this.y + 4.4, {
          size: 6.8,
          bold: true,
          color: C.title,
          maxWidth: col.width - 3,
          align: col.align,
        });
        x += col.width;
      }
      this.y += 6.5;
    };
    this.ensureSpace(6.5 + rowH);
    header();
    rows.forEach((row, rIdx) => {
      if (this.ensureSpace(rowH)) header();
      if (row.group) {
        // Ligne de regroupement (ex. une salle) sur toute la largeur du tableau
        this.doc.setFillColor(...C.panel);
        this.doc.rect(MARGIN, this.y, PAGE_W - 2 * MARGIN, rowH, 'F');
        this.write(row.cells[0], MARGIN + 2, this.y + 4.2, {
          size: 7,
          bold: true,
          color: row.colors?.[0] ?? C.title,
          maxWidth: PAGE_W - 2 * MARGIN - 4,
        });
        this.y += rowH;
        return;
      }
      if (rIdx % 2 === 1) {
        this.doc.setFillColor(13, 20, 36);
        this.doc.rect(MARGIN, this.y, PAGE_W - 2 * MARGIN, rowH, 'F');
      }
      let x = MARGIN + 2;
      row.cells.forEach((cell, cIdx) => {
        const col = columns[cIdx];
        this.write(cell, col.align === 'right' ? x + col.width - 4 : x, this.y + 4.2, {
          size: 6.4,
          color: row.colors?.[cIdx] ?? C.text,
          maxWidth: col.width - 3,
          align: col.align,
        });
        x += col.width;
      });
      this.y += rowH;
    });
    this.y += 4;
  }
}

// Schéma logique : une boîte par équipement traversé, 6 par ligne, retour à la ligne au-delà
function drawLogicalChain(page: PdfPage, doc: jsPDF, budget: OpticalBudgetReport) {
  // Chaque boîte : un équipement traversé, avec le tronçon qui en repart (aucun pour la dernière)
  type Hop = OpticalBudgetReport['hops'][number];
  const stations: { rack: string; eq: string; port: string; hop?: Hop }[] = budget.hops.map((h) => ({
    rack: h.sourceRack.code,
    eq: h.sourceEquipment.code,
    port: `${h.sourcePort.label} (${h.sourcePort.connector})`,
    hop: h,
  }));
  const last = budget.hops[budget.hops.length - 1];
  if (last) {
    stations.push({
      rack: last.targetRack.code,
      eq: last.targetEquipment.code,
      port: `${last.targetPort.label} (${last.targetPort.connector})`,
    });
  }
  const perRow = 6;
  const boxW = 38;
  const gap = (PAGE_W - 2 * MARGIN - perRow * boxW) / (perRow - 1);
  const boxH = 24;
  for (let i = 0; i < stations.length; i += perRow) {
    page.ensureSpace(boxH + 4);
    const rowStations = stations.slice(i, i + perRow);
    rowStations.forEach((st, j) => {
      const x = MARGIN + j * (boxW + gap);
      const isLast = i + j === stations.length - 1;
      doc.setFillColor(...C.panel);
      doc.setDrawColor(...(isLast ? C.green : C.sky));
      doc.setLineWidth(0.4);
      doc.roundedRect(x, page.y, boxW, boxH, 1.5, 1.5, 'FD');
      page.write(st.rack, x + 2, page.y + 5.5, { size: 7, bold: true, color: C.title, maxWidth: boxW - 4 });
      page.write(st.eq, x + 2, page.y + 10.5, { size: 6.3, maxWidth: boxW - 4 });
      page.write(st.port, x + 2, page.y + 15.5, { size: 6.3, color: C.yellow, maxWidth: boxW - 4 });
      const hop = st.hop;
      if (!hop) {
        page.write(`RX : ${budget.rxPowerDbm.toFixed(2)} dBm`, x + 2, page.y + 20.5, { size: 6.3, bold: true, color: C.green });
      } else {
        page.write(
          hop.fiber.kind === 'trunk_cable'
            ? `Rocade ${hop.fiber.trunkCapacity || '24FO'} →`
            : `Jarretière ${hop.fiber.polarity.split(' ')[0]} →`,
          x + 2,
          page.y + 20.5,
          { size: 6.3, color: C.sky, maxWidth: boxW - 4 }
        );
        if (j < rowStations.length - 1) {
          doc.setDrawColor(...C.amber);
          doc.setLineWidth(0.8);
          doc.line(x + boxW, page.y + boxH / 2, x + boxW + gap, page.y + boxH / 2);
        }
      }
    });
    page.y += boxH + 4;
  }
}

export function buildPdfEngineeringReport(site: TelecomSite, budget: OpticalBudgetReport): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const roomNames = site.rooms.map((rm) => rm.name).join('  |  ');
  const page = new PdfPage(doc, site, `${site.name} — ${roomNames}`);

  // 01. Parcours de bout en bout
  page.section(`01. Schéma logique de bout en bout : ${budget.title}`);
  if (budget.hops.length > 0) drawLogicalChain(page, doc, budget);
  else {
    page.write('Aucun tronçon dans ce parcours.', MARGIN, page.y + 3, { color: C.muted });
    page.y += 8;
  }

  // 02. Bilan optique (2 colonnes)
  page.section('02. Bilan optique monomode OS2');
  const metrics: [string, string][] = [
    ['Longueur totale', `${budget.totalLengthMeters.toFixed(1)} m`],
    ['Longueur d\'onde', `${budget.wavelengthNm} nm`],
    ['Connecteurs / épissures', `${budget.totalConnectors} conn. / ${budget.totalSplices} ép.`],
    ['Perte d\'insertion', `-${budget.totalAttenuationDb.toFixed(2)} dB`],
    ['Puissance TX / RX', `+${budget.txPowerDbm.toFixed(1)} / ${budget.rxPowerDbm.toFixed(2)} dBm`],
    ['Marge optique', `+${budget.opticalMarginDb.toFixed(2)} dB (${budget.status.toUpperCase()})`],
  ];
  page.ensureSpace(3 * 6 + 4);
  metrics.forEach(([k, v], i) => {
    const x = MARGIN + (i % 2) * 136;
    const y = page.y + Math.floor(i / 2) * 6;
    page.write(k, x, y, { color: C.muted });
    page.write(v, x + 128, y, { bold: true, color: C.title, align: 'right' });
  });
  page.y += 3 * 6 + 4;

  // 03. Carnet de câblage
  page.section('03. Carnet de câblage (jarretières et câbles rocades)');
  const pathwayCode = (id: string) => site.pathways.find((pw) => pw.id === id)?.code ?? id;
  page.table(
    [
      { label: '#', width: 8 },
      { label: 'Code · nature · polarité', width: 62 },
      { label: 'Origine (baie · équipement · port)', width: 56 },
      { label: 'Destination (baie · équipement · port)', width: 56 },
      { label: 'Chemins empruntés', width: 59 },
      { label: 'Long.', width: 14, align: 'right' },
      { label: 'Perte', width: 18, align: 'right' },
    ],
    budget.hops.map((h) => ({
      cells: [
        String(h.stepIndex).padStart(2, '0'),
        `${h.fiber.code} · ${
          h.fiber.kind === 'trunk_cable'
            ? `Rocade ${h.fiber.trunkCapacity || '24FO'}`
            : h.fiber.kind === 'cross_connect_jumper'
            ? 'Cross-connect'
            : 'Jarretière'
        } · ${h.fiber.polarity.split(' ')[0]}`,
        `${h.sourceRack.code} · ${h.sourceEquipment.code} · P${String(h.sourcePort.number).padStart(2, '0')}`,
        `${h.targetRack.code} · ${h.targetEquipment.code} · P${String(h.targetPort.number).padStart(2, '0')}`,
        h.fiber.pathwayIds.length > 0 ? h.fiber.pathwayIds.map(pathwayCode).join(' → ') : 'Goulotte de baie',
        `${h.fiber.lengthMeters} m`,
        `-${h.calculatedLossDb.toFixed(2)} dB`,
      ],
      colors: [C.amber, C.sky, C.text, C.text, C.muted, C.title, C.yellow],
    }))
  );

  // 04. Inventaire complet : salles, baies, tous les équipements
  page.section('04. Inventaire des salles, baies et équipements');
  const rows: { cells: string[]; colors?: Rgb[]; group?: boolean }[] = [];
  for (const room of site.rooms) {
    rows.push({ cells: [`${room.code} — ${room.name}`], colors: [C.amber], group: true });
    for (const rack of site.racks.filter((rk) => rk.roomId === room.id)) {
      const facing = Math.abs(rack.rotationY) > 0.1 ? 'avant au nord' : 'avant au sud';
      const tile = `${rack.calepinage.tileColumn}-${String(rack.calepinage.tileRow).padStart(2, '0')}`;
      const equipments = site.equipments
        .filter((eq) => eq.rackId === rack.id)
        .sort((a, b) => b.uPosition - a.uPosition);
      const rackCell = `${rack.code} · dalle ${tile} · ${facing}`;
      if (equipments.length === 0) {
        rows.push({ cells: [rackCell, '', '(baie vide)', '', '', ''], colors: [C.sky, C.text, C.muted] });
      }
      for (const eq of equipments) {
        const used = eq.ports.filter((p) => p.connectedFiberId || p.rearConnectedFiberId).length;
        rows.push({
          cells: [
            rackCell,
            `U${eq.uPosition}-U${eq.uPosition + eq.uHeight - 1}`,
            eq.code,
            eq.name,
            `${eq.manufacturer} ${eq.model}`,
            `${used} / ${eq.ports.length}`,
          ],
          colors: [C.sky, C.yellow, C.title, C.text, C.muted, C.sky],
        });
      }
    }
  }
  page.table(
    [
      { label: 'Baie · dalle · sens', width: 56 },
      { label: 'Position', width: 17 },
      { label: 'Équipement', width: 37 },
      { label: 'Désignation', width: 76 },
      { label: 'Fabricant · modèle', width: 67 },
      { label: 'Ports', width: 20, align: 'right' },
    ],
    rows
  );

  // 05. Chemins de câbles : explique les codes utilisés dans le carnet de câblage
  page.section('05. Chemins de câbles (codes du carnet de câblage)');
  page.table(
    [
      { label: 'Code', width: 46 },
      { label: 'Nom', width: 120 },
      { label: 'Passage', width: 40 },
      { label: 'Section (l × h)', width: 30, align: 'right' },
      { label: 'Capacité', width: 37, align: 'right' },
    ],
    site.pathways.map((pw) => ({
      cells: [
        pw.code,
        pathwayDisplayName(pw),
        isUnderfloorPathway(pw) ? 'Sous faux plancher' : 'Aérien',
        `${pw.widthCm} × ${pw.heightCm} cm`,
        `${pw.capacityFibers} fibres`,
      ],
      colors: [C.amber, C.title, C.sky, C.text, C.text],
    }))
  );

  // Pied de page : numérotation sur toutes les pages
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...C.muted);
    doc.text(pdfText(`OptiCross 3D — ${site.code} — page ${i} / ${total}`), PAGE_W - MARGIN, PAGE_H - 9, {
      align: 'right',
    });
  }
  return doc;
}

export function downloadPdfEngineeringReport(site: TelecomSite, budget: OpticalBudgetReport): void {
  const cleanCode = (budget.crossConnectId || site.code).replace(/[^a-zA-Z0-9-_]/g, '_');
  buildPdfEngineeringReport(site, budget).save(`Dossier_OptiCross_OS2_${cleanCode}.pdf`);
}
