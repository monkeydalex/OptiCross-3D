import type { TelecomSite } from '../types/telecom';
import { createHistory, type History } from './history';

// Sauvegarde du site : automatique dans le navigateur, et en fichier JSON (export / import).
// Le fichier est enveloppé avec un format et une version pour pouvoir le faire évoluer.
const FORMAT = 'opticross3d-site';
const VERSION = 1;
export const SITE_STORAGE_KEY = 'opticross3d.site';

export type ParseSiteResult = { ok: true; site: TelecomSite } | { ok: false; error: string };

export function serializeSite(site: TelecomSite): string {
  return JSON.stringify(
    { format: FORMAT, version: VERSION, savedAt: new Date().toISOString(), site },
    null,
    2
  );
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// Vérifie la structure et la cohérence des références ; renvoie la première erreur trouvée.
// Ce n'est pas une validation champ par champ : elle garantit que l'application peut
// afficher le site sans planter (listes présentes, identifiants, positions, liens).
function findSiteError(site: unknown): string | null {
  if (!isObj(site)) return 'le contenu « site » est absent';
  const lists = ['rooms', 'racks', 'equipments', 'pathways', 'fibers', 'crossConnects', 'library'];
  for (const key of lists) {
    const list = site[key];
    if (!Array.isArray(list)) return `liste « ${key} » absente`;
    const bad = list.findIndex((item) => !isObj(item) || typeof item.id !== 'string');
    if (bad !== -1) return `élément n°${bad + 1} de « ${key} » sans identifiant`;
  }
  const rooms = site.rooms as Obj[];
  const racks = site.racks as Obj[];
  const equipments = site.equipments as Obj[];
  const fibers = site.fibers as Obj[];
  const crossConnects = site.crossConnects as Obj[];

  for (const room of rooms) {
    const b = room.bounds;
    if (!isObj(b) || ![b.x, b.z, b.width, b.depth].every(isNum)) {
      return `salle « ${room.id} » : dimensions invalides`;
    }
  }
  const roomIds = new Set(rooms.map((r) => r.id));
  for (const rack of racks) {
    if (!roomIds.has(rack.roomId as string)) return `baie « ${rack.id} » : salle « ${rack.roomId} » inconnue`;
    const pos = rack.position3D;
    if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(isNum)) {
      return `baie « ${rack.id} » : position 3D invalide`;
    }
    if (!isNum(rack.uTotal)) return `baie « ${rack.id} » : hauteur en U invalide`;
  }
  const rackIds = new Set(racks.map((r) => r.id));
  const ports = new Map<string, Set<unknown>>();
  for (const eq of equipments) {
    if (!rackIds.has(eq.rackId as string)) return `équipement « ${eq.id} » : baie « ${eq.rackId} » inconnue`;
    if (!isNum(eq.uPosition) || !isNum(eq.uHeight)) return `équipement « ${eq.id} » : position U invalide`;
    if (!Array.isArray(eq.ports) || !eq.ports.every((p) => isObj(p) && typeof p.id === 'string')) {
      return `équipement « ${eq.id} » : ports invalides`;
    }
    ports.set(eq.id as string, new Set(eq.ports.map((p: Obj) => p.id)));
  }
  for (const fiber of fibers) {
    for (const end of ['source', 'target'] as const) {
      const eqId = fiber[`${end}EquipmentId`];
      const portId = fiber[`${end}PortId`];
      const eqPorts = ports.get(eqId as string);
      if (!eqPorts) return `fibre « ${fiber.id} » : équipement « ${eqId} » inconnu`;
      if (!eqPorts.has(portId)) return `fibre « ${fiber.id} » : port « ${portId} » inconnu`;
    }
  }
  const fiberIds = new Set(fibers.map((f) => f.id));
  for (const xc of crossConnects) {
    if (!Array.isArray(xc.fiberIds)) return `cross-connect « ${xc.id} » : liste de fibres absente`;
    const missing = xc.fiberIds.find((id) => !fiberIds.has(id));
    if (missing !== undefined) return `cross-connect « ${xc.id} » : fibre « ${missing} » inconnue`;
  }
  return null;
}

export function parseSiteFile(text: string): ParseSiteResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: 'Ce fichier est illisible : ce n’est pas une sauvegarde OptiCross, ou il est abîmé (format JSON invalide).',
    };
  }
  if (!isObj(data) || data.format !== FORMAT) {
    return {
      ok: false,
      error: 'Ce fichier n’est pas une sauvegarde OptiCross 3D. Choisissez un fichier créé par « Enregistrer le site (.json) ».',
    };
  }
  if (!isNum(data.version) || data.version > VERSION) {
    return {
      ok: false,
      error: `Ce fichier a été créé par une version plus récente de l’application : mettez-la à jour pour l’ouvrir (version du fichier ${String(data.version)}, de l’application ${VERSION}).`,
    };
  }
  const error = findSiteError(data.site);
  if (error) {
    return {
      ok: false,
      error: `Ce fichier est incomplet ou abîmé, il ne peut pas être ouvert (détail : ${error}).`,
    };
  }
  return { ok: true, site: data.site as TelecomSite };
}

// Lecture de la sauvegarde automatique ; null si absente ou illisible
export function loadSavedSite(): TelecomSite | null {
  let text: string | null;
  try {
    text = localStorage.getItem(SITE_STORAGE_KEY);
  } catch (err) {
    console.warn('Sauvegarde automatique inaccessible :', err);
    return null;
  }
  if (!text) return null;
  const result = parseSiteFile(text);
  if (!result.ok) {
    console.warn('Sauvegarde automatique ignorée :', result.error);
    return null;
  }
  return result.site;
}

export function saveSiteToBrowser(site: TelecomSite): void {
  try {
    localStorage.setItem(SITE_STORAGE_KEY, serializeSite(site));
  } catch (err) {
    // Navigation privée ou quota dépassé : on continue, le travail n'est simplement pas mémorisé
    console.warn('Sauvegarde automatique impossible :', err);
  }
}

export function clearSavedSite(): void {
  try {
    localStorage.removeItem(SITE_STORAGE_KEY);
  } catch (err) {
    console.warn('Effacement de la sauvegarde impossible :', err);
  }
}

// Téléchargement du site au format JSON (bouton « Enregistrer le site »)
export function downloadSiteFile(site: TelecomSite): void {
  const blob = new Blob([serializeSite(site)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `OptiCross_${site.code.replace(/[^A-Za-z0-9_-]/g, '_')}_${new Date()
    .toISOString()
    .slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Historique Annuler / Rétablir, gardé pour l'onglet (sessionStorage) : il survit au
// rechargement de la page. Il n'est repris que s'il correspond au site rechargé.
// ---------------------------------------------------------------------------
const HISTORY_STORAGE_KEY = 'opticross3d.history';
const HISTORY_PERSISTED_STEPS = 15;

// Empreinte d'un état du site, pour vérifier que l'historique enregistré part bien de lui
function fingerprint(site: TelecomSite): string {
  const text = JSON.stringify(site);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return `${text.length}:${hash}`;
}

export function encodeHistory(history: History<TelecomSite>, current: TelecomSite): string {
  return JSON.stringify({
    current: fingerprint(current),
    past: history.past.slice(-HISTORY_PERSISTED_STEPS),
    future: history.future.slice(0, HISTORY_PERSISTED_STEPS),
  });
}

export function decodeHistory(text: string, current: TelecomSite): History<TelecomSite> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return createHistory<TelecomSite>();
  }
  if (!isObj(data) || data.current !== fingerprint(current)) return createHistory<TelecomSite>();
  const sites = (value: unknown): TelecomSite[] | null =>
    Array.isArray(value) && value.every((s) => findSiteError(s) === null) ? (value as TelecomSite[]) : null;
  const past = sites(data.past);
  const future = sites(data.future);
  return past && future ? { past, future } : createHistory<TelecomSite>();
}

export function loadHistoryFromSession(current: TelecomSite): History<TelecomSite> {
  try {
    const text = sessionStorage.getItem(HISTORY_STORAGE_KEY);
    return text ? decodeHistory(text, current) : createHistory<TelecomSite>();
  } catch (err) {
    console.warn('Historique d’annulation inaccessible :', err);
    return createHistory<TelecomSite>();
  }
}

export function saveHistoryToSession(history: History<TelecomSite>, current: TelecomSite): void {
  try {
    sessionStorage.setItem(HISTORY_STORAGE_KEY, encodeHistory(history, current));
  } catch (err) {
    // Quota dépassé : l'historique reste utilisable, il ne survivra simplement pas au rechargement
    console.warn('Historique d’annulation non conservé :', err);
  }
}
