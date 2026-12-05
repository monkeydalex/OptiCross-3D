import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Maximize2,
  Eye,
  EyeOff,
  Cable,
  Sliders,
  Layers,
  FileDown,
  Save,
  Undo2,
  Redo2,
  FolderOpen,
  RotateCcw,
  RefreshCw,
  CircleHelp,
  Sparkles,
  Sun,
  Search,
  Tag,
  ClipboardList,
  Play,
  ChevronLeft,
  ChevronRight,
  Grid3X3,
  Unplug,
  CheckCircle2,
  AlertTriangle,
  X,
} from 'lucide-react';
import {
  INITIAL_TELECOM_SITE,
  syncSitePortStatuses,
} from './data/initialSiteData';
import {
  TelecomSite,
  SelectedEntityRef,
  FiberConnection,
  EndToEndCrossConnect,
  LibraryTemplate,
  Rack,
  Equipment,
  Port,
  PolarityMode,
} from './types/telecom';
import {
  calculateSegmentLossDb,
  buildOpticalBudgetForFibers,
  roomsAlongRoute,
  traceEndToEndChainFromPortOrFiber,
} from './utils/opticalCalculations';
import {
  relocateRackToTile,
  flipRackFrontRearOrientation,
} from './utils/calepinageUtils';
import {
  ThreeSceneViewport,
  CameraPreset,
  RackFocusRequest,
  type FocusInsets,
} from './components/ThreeSceneViewport';
import {
  Interactive2DPlanModal,
  PlanModalTab,
} from './components/Interactive2DPlanModal';
import { PatchingSimulatorDrawer } from './components/PatchingSimulatorDrawer';
import { LibraryInventoryModal } from './components/LibraryInventoryModal';
import { EntityEditorDrawer } from './components/EntityEditorDrawer';
import { HelpModal } from './components/HelpModal';
import { SiteDashboardModal } from './components/SiteDashboardModal';
import { GlobalSearch } from './components/GlobalSearch';
import {
  checkPatch,
  checkPatchSource,
  PATCH_KIND_LABELS,
  portStatusBlockReason,
  ROCADE_STATE_LABELS,
  rocadePortState,
  rocadeStrandsFor,
  rocadeStrandsReleasedBy,
  trunkPeerPort,
} from './utils/patchRules';
import { estimateCableLength, portPoint, suggestPathwayIds } from './utils/cableRouting';
import { IS_TOUCH, UNDO_HINT } from './utils/touch';
import {
  defaultEquipmentCode,
  fiberCodePrefix,
  fitPatchPanelPorts,
  patchPanelPortCount,
  uniqueFiberCode,
} from './utils/siteEditing';
import {
  clearSavedSite,
  downloadSiteFile,
  loadHistoryFromSession,
  loadSavedSite,
  saveHistoryToSession,
  parseSiteFile,
  saveSiteToBrowser,
} from './utils/sitePersistence';
import { useAppUpdate } from './hooks/useAppUpdate';
import { recordChange, redo, undo } from './utils/history';
import { formatBuildDate } from './utils/appVersion';
import {
  EXPORT_UNAVAILABLE_MESSAGE,
  exportCableLabels,
  exportPatchingSheet,
  exportPdfReport,
  exportSvgDiagram,
} from './utils/exportOnDemand';

type ActiveOverlay = 'none' | 'plan_2d' | 'patching' | 'library' | 'editor' | 'export_menu' | 'help' | 'dashboard';

// Visite guidée : la caméra enchaîne les étapes, une légende explique chacune
interface TourStep {
  title: string;
  text: string;
  preset?: CameraPreset;
  rackId?: string;
  trunks?: boolean;
}
const TOUR_STEPS: TourStep[] = [
  { preset: 'site_overview', title: 'Le site', text: 'Trois salles : la salle opérateur, la salle MMR de l’hébergeur et la salle client, reliées par des rocades.' },
  { preset: 'room_operator', title: 'Salle opérateur', text: 'L’opérateur y installe ses équipements actifs et ses tiroirs optiques de départ.' },
  { rackId: 'rack-op-01', title: 'Une baie opérateur', text: 'Les tiroirs reçoivent la rocade à l’arrière et les jarretières à l’avant ; les obturateurs ferment les U libres.' },
  { preset: 'room_mmr', title: 'Salle MMR', text: 'Point de rencontre neutre, réservé à l’hébergeur : chaque côté y arrive par sa propre rocade.' },
  { preset: 'mmr_closeup', title: 'Le cross-connect', text: 'Une jarretière relie la baie opérateur à la baie client : c’est le brassage commandé par le client.' },
  { preset: 'room_client', title: 'Salle client', text: 'Le circuit se termine sur l’équipement du client, ici un switch.' },
  { preset: 'site_overview', trunks: true, title: 'Les rocades', text: 'Câbles multi-fibres entre salles, en aérien ou sous le faux plancher. Le tableau de bord suit leurs brins.' },
];
const TOUR_STEP_MS = 6500;

// L'aide s'ouvre d'elle-même à la toute première visite seulement
const HELP_SEEN_KEY = 'opticross3d.helpSeen';
function isFirstVisit(): boolean {
  try {
    return localStorage.getItem(HELP_SEEN_KEY) === null;
  } catch {
    return false; // stockage indisponible : ne pas imposer l'aide à chaque ouverture
  }
}

// Panneaux d'information superposés à la scène 3D, masquables un par un ou tous
// d'un coup (mode immersif). Le choix est mémorisé dans le navigateur.
type PanelKey = 'info' | 'legend' | 'nav' | 'dock';
type PanelsVisibility = Record<PanelKey, boolean>;
const PANELS_STORAGE_KEY = 'opticross3d.panels';
const GLOW_STORAGE_KEY = 'opticross3d.glow';

function loadPanelsVisibility(): PanelsVisibility {
  // Sur petit écran, le bandeau du circuit masquerait la scène : replié par défaut
  const isWide = window.innerWidth >= 768;
  const defaults: PanelsVisibility = {
    info: isWide,
    legend: true,
    nav: true,
    dock: isWide,
  };
  try {
    const raw = localStorage.getItem(PANELS_STORAGE_KEY);
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch {
    return defaults;
  }
}

export default function App() {
  // Au démarrage : le travail sauvegardé dans le navigateur, sinon le site d'exemple
  const [site, setSite] = useState<TelecomSite>(() =>
    syncSitePortStatuses(fitPatchPanelPorts(loadSavedSite() ?? INITIAL_TELECOM_SITE))
  );

  // Sauvegarde automatique à chaque modification du site
  useEffect(() => {
    saveSiteToBrowser(site);
  }, [site]);

  // Annuler / Rétablir : chaque nouvel état du site garde le précédent dans l'historique,
  // sauf quand il vient lui-même d'une annulation ou d'un rétablissement. L'historique est
  // gardé pour l'onglet : il survit au rechargement de la page.
  const [initialHistory] = useState(() => loadHistoryFromSession(site));
  const historyRef = useRef(initialHistory);
  const previousSiteRef = useRef(site);
  const restoringRef = useRef(false);
  const [, setHistoryVersion] = useState(0);
  useEffect(() => {
    if (previousSiteRef.current === site) return;
    if (restoringRef.current) restoringRef.current = false;
    else historyRef.current = recordChange(historyRef.current, previousSiteRef.current);
    previousSiteRef.current = site;
    setHistoryVersion((v) => v + 1); // rafraîchit l'état des boutons
    // Enregistrement différé : une rafale de modifications n'écrit qu'une fois
    const timer = window.setTimeout(() => saveHistoryToSession(historyRef.current, site), 400);
    return () => window.clearTimeout(timer);
  }, [site]);
  const canUndo = historyRef.current.past.length > 0;
  const canRedo = historyRef.current.future.length > 0;
  const handleUndo = () => {
    const step = undo(historyRef.current, site);
    if (!step) return;
    historyRef.current = step.history;
    restoringRef.current = true;
    setSite(step.value);
  };
  const handleRedo = () => {
    const step = redo(historyRef.current, site);
    if (!step) return;
    historyRef.current = step.history;
    restoringRef.current = true;
    setSite(step.value);
  };

  const [selectedEntity, setSelectedEntity] = useState<SelectedEntityRef | null>(
    null
  );

  const [selectedCrossConnectId, setSelectedCrossConnectId] = useState<string>(
    () => site.crossConnects[0]?.id ?? ''
  );

  const [customTracedFiberIds, setCustomTracedFiberIds] = useState<
    string[] | null
  >(null);

  const [cameraPreset, setCameraPresetState] =
    useState<CameraPreset>('site_overview');
  // Incrémenté à chaque clic : recliquer sur la vue déjà active recadre la caméra
  const [cameraPresetNonce, setCameraPresetNonce] = useState(0);
  const setCameraPreset = (preset: CameraPreset) => {
    setCameraPresetState(preset);
    setCameraPresetNonce((n) => n + 1);
  };
  const [explodedFactor, setExplodedFactor] = useState<number>(0);
  const [pulseSpeed, setPulseSpeed] = useState<number>(1.2);
  const [showPathways, setShowPathways] = useState<boolean>(true);
  const [showUnderfloor, setShowUnderfloor] = useState<boolean>(false);
  const [showCalepinage, setShowCalepinage] = useState<boolean>(false);
  // Rocades en surbrillance : toutes les rocades inter-salles ressortent, le reste s'estompe
  const [highlightTrunks, setHighlightTrunks] = useState<boolean>(false);
  // Halo lumineux de la scène 3D : désactivable sur un ordinateur peu puissant, choix mémorisé
  const [glowEffects, setGlowEffects] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GLOW_STORAGE_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(GLOW_STORAGE_KEY, glowEffects ? 'on' : 'off');
    } catch {
      // Navigation privée : le choix n'est simplement pas mémorisé
    }
  }, [glowEffects]);
  const [showLabels3D, setShowLabels3D] = useState<boolean>(true);
  const [panels, setPanels] = useState<PanelsVisibility>(loadPanelsVisibility);
  const setPanel = (key: PanelKey, open: boolean) =>
    setPanels((prev) => ({ ...prev, [key]: open }));
  // Le dock fait partie des panneaux mémorisés (replié par défaut sur petit écran)
  const dockCollapsed = !panels.dock;
  const setDockCollapsed = (update: boolean | ((prev: boolean) => boolean)) =>
    setPanels((prev) => ({
      ...prev,
      dock: !(typeof update === 'function' ? update(!prev.dock) : update),
    }));
  // Mode immersif : masque tout ce qui recouvre la scène, ou réaffiche tout
  const toggleImmersive = () =>
    setPanels((prev) => {
      const show = !(prev.info || prev.legend || prev.nav || prev.dock);
      return { info: show, legend: show, nav: show, dock: show };
    });

  useEffect(() => {
    try {
      localStorage.setItem(PANELS_STORAGE_KEY, JSON.stringify(panels));
    } catch {
      // stockage indisponible (navigation privée) : le choix n'est simplement pas mémorisé
    }
  }, [panels]);

  const [activeOverlay, setActiveOverlay] = useState<ActiveOverlay>(() =>
    isFirstVisit() ? 'help' : 'none'
  );
  useEffect(() => {
    if (activeOverlay !== 'help') return;
    try {
      localStorage.setItem(HELP_SEEN_KEY, '1');
    } catch {
      // stockage indisponible : l'aide se rouvrira simplement à la prochaine visite
    }
  }, [activeOverlay]);
  const [planModalTab, setPlanModalTab] = useState<PlanModalTab>('logical_physical');

  const [isPatchingMode, setIsPatchingMode] = useState<boolean>(false);
  const [patchPolarity, setPatchPolarity] = useState<PolarityMode>('Bi-Fibre (2FO Duplex)');
  const [patchingDraftSource, setPatchingDraftSource] = useState<{
    equipmentId: string;
    portId: string;
  } | null>(null);
  const [inspectedPort3D, setInspectedPort3D] = useState<{
    equipmentId: string;
    portId: string;
  } | null>(null);
  const [patchingBannerMsg, setPatchingBannerMsg] = useState<{
    text: string;
    tone: 'success' | 'warning';
  } | null>(null);
  const [rackFocusRequest, setRackFocusRequest] =
    useState<RackFocusRequest | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tourStep, setTourStep] = useState<number | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+K : recherche globale, même depuis un champ de saisie
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (searchOpen) return; // la palette gère elle-même ses touches
      if (e.key === 'Escape' && tourStep !== null) {
        stopTour();
        return;
      }
      // Échap : ferme la fenêtre ouverte, sinon abandonne le brassage en cours, sinon la fiche du port
      if (e.key === 'Escape') {
        if (activeOverlay !== 'none') setActiveOverlay('none');
        else if (isPatchingMode || patchingDraftSource) {
          setIsPatchingMode(false);
          setPatchingDraftSource(null);
          setPatchingBannerMsg(null);
        } else if (inspectedPort3D) setInspectedPort3D(null);
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return; // dans un champ, Ctrl+Z reste l'annulation de la saisie
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          handleRedo();
        }
        return;
      }
      if (e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'h') {
        setDockCollapsed((prev) => !prev);
      } else if (key === 'i') {
        toggleImmersive();
      } else if (e.key === '?') {
        setActiveOverlay('help');
      } else if (key === 'r') {
        setHighlightTrunks((prev) => !prev);
      } else if (key === 'b') {
        setActiveOverlay(activeOverlay === 'dashboard' ? 'none' : 'dashboard');
      } else if (key === 'l') {
        setPanels((prev) => ({ ...prev, legend: !prev.legend }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const highlightedFiberIds = useMemo(() => {
    if (customTracedFiberIds && customTracedFiberIds.length > 0) {
      return customTracedFiberIds;
    }
    const xc = site.crossConnects.find((c) => c.id === selectedCrossConnectId);
    return xc ? xc.fiberIds : [];
  }, [site.crossConnects, selectedCrossConnectId, customTracedFiberIds]);

  const activeOpticalBudget = useMemo(() => {
    const xc = site.crossConnects.find((c) => c.id === selectedCrossConnectId);
    const title = customTracedFiberIds
      ? 'Parcours Optique Monomode OS2 Tracé Dynamiquement'
      : xc
      ? `${xc.reference} — ${xc.name}`
      : 'Liaison Cross-Connect Monomode OS2';
    return buildOpticalBudgetForFibers(
      site,
      highlightedFiberIds,
      title,
      xc?.reference
    );
  }, [site, highlightedFiberIds, selectedCrossConnectId, customTracedFiberIds]);

  const handleSelectEntity = (entity: SelectedEntityRef | null) => {
    setSelectedEntity(entity);
    if (!entity) return;

    if (entity.kind === 'fiber') {
      const chain = traceEndToEndChainFromPortOrFiber(site, entity.id);
      if (chain.length > 0) {
        const matchingXc = site.crossConnects.find((xc) =>
          xc.fiberIds.includes(entity.id)
        );
        if (matchingXc) {
          setCustomTracedFiberIds(null);
          setSelectedCrossConnectId(matchingXc.id);
        } else {
          setCustomTracedFiberIds(chain);
        }
      }
    }

    if (activeOverlay === 'none') {
      setActiveOverlay('editor');
    }
  };

  // Clic sur un port en 3D. Hors brassage : ouvre la fiche du port (rien ne se branche
  // par surprise). En brassage : 1er clic = départ, 2e clic = arrivée ; toute erreur est
  // refusée avec sa raison et le départ reste choisi pour réessayer.
  const portDisplayName = (ref: { equipmentId: string; portId: string }) => {
    const eq = site.equipments.find((e) => e.id === ref.equipmentId);
    const port = eq?.ports.find((p) => p.id === ref.portId);
    return eq && port ? `${eq.code} ${port.label}` : ref.portId;
  };

  // Renvoie false (avec la raison affichée) si le port ne peut pas servir de départ
  const startPatchFrom = (ref: { equipmentId: string; portId: string }): boolean => {
    const check = checkPatchSource(site, ref);
    if (!check.ok) {
      setPatchingBannerMsg({ text: check.reason, tone: 'warning' });
      return false;
    }
    setInspectedPort3D(null);
    setIsPatchingMode(true);
    setPatchingDraftSource(ref);
    framePatchSource(ref, activeOverlay === 'patching');
    setPatchingBannerMsg({
      text: `Départ : ${portDisplayName(ref)}. ${IS_TOUCH ? 'Touchez' : 'Cliquez sur'} un port vert de la même salle pour le relier.`,
      tone: 'success',
    });
    return true;
  };

  const handlePortClickForPatching = (equipmentId: string, portId: string) => {
    const clickedEq = site.equipments.find((e) => e.id === equipmentId);
    const clickedPort = clickedEq?.ports.find((p) => p.id === portId);
    if (!clickedEq || !clickedPort) return;

    if (!isPatchingMode && !patchingDraftSource) {
      setInspectedPort3D({ equipmentId, portId });
      setSelectedEntity({ kind: 'port', id: portId, equipmentId });
      return;
    }

    // Port refusé mais déjà utilisé : sa fiche s'ouvre pour pouvoir le débrancher
    const showCardIfInUse = () => {
      if (clickedPort.connectedFiberId || clickedPort.rearConnectedFiberId) {
        setInspectedPort3D({ equipmentId, portId });
        setSelectedEntity({ kind: 'port', id: portId, equipmentId });
      }
    };

    if (!patchingDraftSource) {
      if (!checkPatchSource(site, { equipmentId, portId }).ok) showCardIfInUse();
      startPatchFrom({ equipmentId, portId });
      return;
    }

    // Nouveau clic sur le départ : on l'abandonne
    if (patchingDraftSource.equipmentId === equipmentId && patchingDraftSource.portId === portId) {
      setPatchingDraftSource(null);
      setPatchingBannerMsg({ text: 'Départ annulé. Cliquez sur un port bleu pour en choisir un autre.', tone: 'success' });
      return;
    }

    const check = checkPatch(site, patchingDraftSource, { equipmentId, portId });
    if (!check.ok) {
      setPatchingBannerMsg({ text: `Branchement refusé : ${check.reason}`, tone: 'warning' });
      showCardIfInUse();
      return;
    }
    const kind = check.kind;
    // checkPatch refuse tout changement de salle : le brassage 3D ne pose jamais de rocade
    // (elles sont pré-câblées ou posées depuis l'atelier)
    if (kind === 'trunk_cable') return;

    const srcEq = site.equipments.find(
      (e) => e.id === patchingDraftSource.equipmentId
    );
    const dstEq = clickedEq;
    if (!srcEq || !dstEq) return;

    const srcRack = site.racks.find((r) => r.id === srcEq.rackId);
    const dstRack = site.racks.find((r) => r.id === dstEq.rackId);
    const srcRoom = site.rooms.find((rm) => rm.id === srcRack?.roomId);
    const dstRoom = site.rooms.find((rm) => rm.id === dstRack?.roomId);

    const srcPort = srcEq.ports.find((p) => p.id === patchingDraftSource.portId);
    const dstPort = clickedPort;
    if (!srcPort || !dstPort) return;

    const isMmr = srcRoom?.type === 'mmr' && dstRoom?.type === 'mmr';
    // Même nommage que l'atelier, numéro libre (la capacité ne sert qu'aux rocades)
    const code = uniqueFiberCode(site, fiberCodePrefix(kind, patchPolarity, srcRoom?.type, '24FO'));

    // Chemins, longueur et perte calculés d'après le trajet réel (au lieu de valeurs fixes)
    const pathwayIds =
      srcRack && dstRack
        ? suggestPathwayIds(site.pathways, 'overhead', srcRack, dstRack, 'front')
        : [];
    const spliceCount = 0;
    const lengthMeters =
      srcRack && dstRack
        ? estimateCableLength(
            site.pathways,
            { rack: srcRack, uPosition: srcEq.uPosition, uHeight: srcEq.uHeight },
            { rack: dstRack, uPosition: dstEq.uPosition, uHeight: dstEq.uHeight },
            kind,
            pathwayIds
          )
        : 2.5;

    const polarityShort = patchPolarity === 'Mono-Fibre (1FO Simplex)' ? 'Mono-Fibre' : 'Bi-Fibre';
    const newFiber: FiberConnection = {
      id: `fib-3d-${Date.now()}`,
      name:
        kind === 'cross_connect_jumper'
          ? `Jarretière Cross-Connect MMR ${polarityShort} (${srcEq.code} ${srcPort.label} ↔ ${dstEq.code} ${dstPort.label})`
          : `Jarretière Optique Intra-Salle ${polarityShort} (${srcEq.code} ${srcPort.label} → ${dstEq.code} ${dstPort.label})`,
      code,
      kind,
      sourceEquipmentId: srcEq.id,
      sourcePortId: srcPort.id,
      targetEquipmentId: dstEq.id,
      targetPortId: dstPort.id,
      fiberMode: 'OS2',
      polarity: patchPolarity,
      responsibility:
        isMmr
          ? 'Hébergeur Tiers (Accès Exclusif MMR)'
          : srcRoom?.type === 'operator'
          ? 'Opérateur Télécom'
          : 'Client Final (Baie Client)',
      connectorA: srcPort.connector,
      connectorB: dstPort.connector,
      JacketColorHex:
        kind === 'cross_connect_jumper'
          ? '#f59e0b'
          : '#facc15',
      lengthMeters,
      pathwayIds,
      attenuationDb: calculateSegmentLossDb(
        'OS2',
        1310,
        lengthMeters,
        srcPort.connector,
        dstPort.connector,
        spliceCount
      ),
      spliceCount,
      installedDate: new Date().toISOString().slice(0, 10),
      customAttributes: [
        {
          id: `attr-${Date.now()}`,
          key: 'Mode de création',
          value: 'Brassage interactif direct 3D (100% OS2 Monomode)',
        },
      ],
    };

    // Le brassage direct en 3D crée une liaison indépendante : l'ajouter d'office au
    // cross-connect affiché faussait son parcours et son bilan optique.
    const strands = rocadeStrandsFor(site, newFiber);
    handleAddFiber(newFiber);
    setPatchingDraftSource(null);
    const continuation = strands
      .map((strand) => {
        const peer = [
          { equipmentId: strand.sourceEquipmentId, portId: strand.sourcePortId },
          { equipmentId: strand.targetEquipmentId, portId: strand.targetPortId },
        ].find((ref) => ref.equipmentId !== srcEq.id && ref.equipmentId !== dstEq.id);
        return peer ? ` La rocade ${strand.code} prolonge jusqu'à ${portDisplayName(peer)}.` : '';
      })
      .join('');
    setPatchingBannerMsg({
      text: `${PATCH_KIND_LABELS[kind][0].toUpperCase()}${PATCH_KIND_LABELS[kind].slice(1)} ${newFiber.code} posée : ${srcEq.code} ${srcPort.label} → ${dstEq.code} ${dstPort.label}.${continuation} ${UNDO_HINT}`,
      tone: 'success',
    });
  };

  const siteFileInputRef = useRef<HTMLInputElement | null>(null);
  const appUpdate = useAppUpdate();

  const handleCheckForUpdate = async () => {
    const result = await appUpdate.checkNow();
    if (result === 'up-to-date') {
      setPatchingBannerMsg({ text: 'Vous utilisez la dernière version.', tone: 'success' });
    } else if (result === 'unreachable') {
      setPatchingBannerMsg({
        text: 'Vérification impossible : pas de connexion. La mise à jour se fera à la prochaine connexion.',
        tone: 'warning',
      });
    }
    else setPatchingBannerMsg(null); // 'available' : le bandeau de mise à jour prend le relais
  };

  // Remplace le site affiché (fichier ouvert ou site d'exemple) et repart d'une sélection neutre
  const replaceSite = (next: TelecomSite) => {
    setSite(syncSitePortStatuses(fitPatchPanelPorts(next)));
    setSelectedCrossConnectId(next.crossConnects[0]?.id ?? '');
    setCustomTracedFiberIds(null);
    setSelectedEntity(null);
    setInspectedPort3D(null);
    setPatchingDraftSource(null);
  };

  const handleOpenSiteFile = async (file: File) => {
    const result = parseSiteFile(await file.text());
    if (!result.ok) {
      setPatchingBannerMsg({ text: `Ouverture impossible (${file.name}) : ${result.error}`, tone: 'warning' });
      return;
    }
    replaceSite(result.site);
    setPatchingBannerMsg({ text: `Site ouvert depuis ${file.name}.`, tone: 'success' });
  };

  const handleResetToExample = () => {
    const confirmed = window.confirm(
      "Revenir au site d'exemple ? Toutes vos modifications seront perdues. " +
        'Pensez à les enregistrer en fichier (.json) avant si vous voulez les garder.'
    );
    if (!confirmed) return;
    clearSavedSite();
    replaceSite(INITIAL_TELECOM_SITE);
    setPatchingBannerMsg({ text: "Site d'exemple rétabli.", tone: 'success' });
  };

  const handleAddFiber = (
    newFiber: FiberConnection,
    attachToCrossConnectId?: string
  ) => {
    // Jarretière posée sur un tiroir de rocade : la rocade prolonge la liaison, port de même
    // numéro, jusqu'à l'autre baie (ses brins sont ajoutés avec la jarretière)
    const added = [newFiber, ...rocadeStrandsFor(site, newFiber)];
    setSite((prev) => {
      const updatedFibers = [...prev.fibers, ...added];
      const updatedXcs = attachToCrossConnectId
        ? prev.crossConnects.map((xc) =>
            xc.id === attachToCrossConnectId
              ? { ...xc, fiberIds: [...xc.fiberIds, ...added.map((f) => f.id)] }
              : xc
          )
        : prev.crossConnects;

      return syncSitePortStatuses({
        ...prev,
        fibers: updatedFibers,
        crossConnects: updatedXcs,
      });
    });

    if (attachToCrossConnectId) {
      setCustomTracedFiberIds(null);
      setSelectedCrossConnectId(attachToCrossConnectId);
    } else {
      // Afficher le parcours que la nouvelle fibre prolonge (ex. jarretière + rocade
      // sur le même port de tiroir), pas seulement la fibre seule
      const chain = traceEndToEndChainFromPortOrFiber(
        { ...site, fibers: [...site.fibers, ...added] },
        newFiber.id
      );
      setCustomTracedFiberIds(chain.length > 0 ? chain : [newFiber.id]);
    }
  };

  const handleRemoveFiber = (fiberId: string) => {
    const removedFib = site.fibers.find((f) => f.id === fiberId);
    const cutCircuits = site.crossConnects.filter((xc) => xc.fiberIds.includes(fiberId)).map((xc) => xc.reference);
    if (
      removedFib &&
      cutCircuits.length > 0 &&
      !window.confirm(
        `Débrancher ${removedFib.code} interrompt le circuit ${cutCircuits.join(', ')}. Continuer ?`
      )
    ) {
      return;
    }
    const removedIds = [fiberId, ...(removedFib ? rocadeStrandsReleasedBy(site, removedFib) : [])];
    setSite((prev) => {
      const updatedFibers = prev.fibers.filter((f) => !removedIds.includes(f.id));
      const updatedXcs = prev.crossConnects.map((xc) => ({
        ...xc,
        fiberIds: xc.fiberIds.filter((id) => !removedIds.includes(id)),
      }));
      return syncSitePortStatuses({
        ...prev,
        fibers: updatedFibers,
        crossConnects: updatedXcs,
      });
    });
    setInspectedPort3D(null);
    if (removedFib) {
      setPatchingBannerMsg({
        text: `${removedFib.code} débranché : ses deux extrémités sont libres.${
          cutCircuits.length ? ` Le circuit ${cutCircuits.join(', ')} est interrompu.` : ''
        } ${UNDO_HINT}`,
        tone: cutCircuits.length ? 'warning' : 'success',
      });
    }
  };

  const handleAddCrossConnect = (newXc: EndToEndCrossConnect) => {
    setSite((prev) => ({
      ...prev,
      crossConnects: [...prev.crossConnects, newXc],
    }));
  };

  const handleDeployEquipmentFromLibrary = (
    templateId: string,
    rackId: string,
    uPosition: number,
    customName: string,
    customCode: string
  ) => {
    setSite((prev) => {
      const tpl = prev.library.find((l) => l.id === templateId);
      if (!tpl || tpl.stockAvailable <= 0) return prev;

      const rack = prev.racks.find((r) => r.id === rackId);
      if (!rack) return prev;
      const eqCode =
        customCode.trim() || defaultEquipmentCode(prev, rack.code, tpl.category, uPosition);
      const eqId = `eq-deployed-${Date.now()}`;

      const ports: Port[] = [];
      // Tiroir : un port duplex pour 2 fibres de sa capacité
      const portCount =
        tpl.category === 'patch_panel' && tpl.trunkCapacity
          ? patchPanelPortCount(tpl.trunkCapacity)
          : tpl.defaultPortCount;
      for (let i = 1; i <= portCount; i++) {
        const pStr = String(i).padStart(2, '0');
        ports.push({
          id: `${eqCode}-P${pStr}`,
          number: i,
          label: `Port ${pStr}`,
          connector: tpl.defaultConnector,
          status: 'free',
          role: tpl.defaultRole,
          wavelengthNm: 1310,
          customAttributes: [
            {
              id: `${eqId}-p${i}-a1`,
              key: 'Standard Optique',
              value: 'OS2 Monomode 9/125µm (1310/1550nm)',
            },
          ],
        });
      }

      const newEquipment: Equipment = {
        id: eqId,
        rackId,
        name: customName.trim() || tpl.name,
        code: eqCode,
        category: tpl.category,
        manufacturer: tpl.manufacturer,
        model: tpl.model,
        uPosition,
        uHeight: tpl.uHeight,
        trunkCapacity: tpl.trunkCapacity,
        colorHex: tpl.colorHex,
        ports,
        customAttributes: [
          {
            id: `${eqId}-attr1`,
            key: 'Date Déploiement',
            value: new Date().toLocaleDateString('fr-FR'),
          },
          {
            id: `${eqId}-attr2`,
            key: 'Fibre Supportée',
            value: '100% Monomode OS2',
          },
        ],
      };

      return {
        ...prev,
        equipments: [...prev.equipments, newEquipment],
        library: prev.library.map((l) =>
          l.id === templateId
            ? { ...l, stockAvailable: Math.max(0, l.stockAvailable - 1) }
            : l
        ),
      };
    });
  };

  const handleAddLibraryTemplate = (template: LibraryTemplate) => {
    setSite((prev) => ({
      ...prev,
      library: [template, ...prev.library],
    }));
  };

  const handleRestockTemplate = (templateId: string, delta: number) => {
    setSite((prev) => ({
      ...prev,
      library: prev.library.map((l) =>
        l.id === templateId
          ? { ...l, stockAvailable: l.stockAvailable + delta }
          : l
      ),
    }));
  };

  const handleAddRack = (newRack: Rack) => {
    setSite((prev) => ({
      ...prev,
      racks: [...prev.racks, newRack],
    }));
  };

  const handleRelocateRack = (
    rackId: string,
    tileColumn: string,
    tileRow: number
  ) => {
    setSite((prev) => {
      const targetRack = prev.racks.find((r) => r.id === rackId);
      if (!targetRack) return prev;
      const room = prev.rooms.find((rm) => rm.id === targetRack.roomId);
      if (!room) return prev;

      return {
        ...prev,
        racks: prev.racks.map((rk) =>
          rk.id === rackId
            ? relocateRackToTile(rk, room, tileColumn, tileRow)
            : rk
        ),
      };
    });
  };

  const handleFlipRackOrientation = (rackId: string) => {
    setSite((prev) => ({
      ...prev,
      racks: prev.racks.map((rk) =>
        rk.id === rackId ? flipRackFrontRearOrientation(rk) : rk
      ),
    }));
  };

  const handleFocusRack3D = (rackId: string, side: 'front' | 'rear', insets?: FocusInsets) => {
    setRackFocusRequest({ rackId, side, timestamp: Date.now(), insets });
  };

  // Brassage : cadrer la baie du port de départ dans la partie de la scène que les panneaux
  // laissent visible (assistant en haut à gauche sur bureau, en bas sur téléphone ; atelier à droite)
  const framePatchSource = (ref: { equipmentId: string }, atelierOpen: boolean) => {
    const eq = site.equipments.find((e) => e.id === ref.equipmentId);
    const rack = site.racks.find((r) => r.id === eq?.rackId);
    if (!eq || !rack) return;
    const narrow = window.innerWidth < 768;
    handleFocusRack3D(rack.id, 'front', {
      top: narrow ? 0 : 220,
      bottom: narrow ? Math.round(window.innerHeight * 0.45) + 48 : 0,
      right: atelierOpen && !narrow ? Math.min(window.innerWidth, 510) : 0,
      // Petit écran : viser juste au-dessus de l'équipement de départ plutôt que toute la baie ;
      // il reste visible en bas, avec les équipements placés au-dessus (souvent les tiroirs)
      focusY: narrow ? portPoint(rack, eq.uPosition, eq.uHeight, 'front')[1] + 0.35 : undefined,
    });
  };

  // L'atelier s'ouvre ou se ferme pendant un brassage : recadrer la baie de départ (seul le
  // changement de panneau déclenche ce recadrage)
  useEffect(() => {
    if (isPatchingMode && patchingDraftSource) framePatchSource(patchingDraftSource, activeOverlay === 'patching');
  }, [activeOverlay]);

  // Depuis la recherche ou le tableau de bord : sélectionne l'élément, ouvre sa fiche
  // et amène la caméra dessus (la baie qui le contient pour un équipement ou un port)
  const goToEntity = (entity: SelectedEntityRef) => {
    setActiveOverlay('editor');
    if (entity.kind === 'cross_connect') {
      setCustomTracedFiberIds(null);
      setSelectedCrossConnectId(entity.id);
      setSelectedEntity(entity);
      setCameraPreset('site_overview');
      return;
    }
    handleSelectEntity(entity);
    const equipmentId = entity.kind === 'equipment' ? entity.id : entity.kind === 'port' ? entity.equipmentId : undefined;
    const rackId = site.equipments.find((eq) => eq.id === equipmentId)?.rackId;
    // L'éditeur (460 px au plus) s'ouvre à droite par-dessus la scène
    if (rackId) handleFocusRack3D(rackId, 'front', { right: Math.min(window.innerWidth, 460) });
    else if (entity.kind === 'fiber' || entity.kind === 'pathway') setCameraPreset('site_overview');
  };

  // Visite guidée : chaque étape cadre la caméra puis passe à la suivante après un délai
  useEffect(() => {
    if (tourStep === null) return;
    const step = TOUR_STEPS[tourStep];
    if (step.rackId && site.racks.some((r) => r.id === step.rackId)) handleFocusRack3D(step.rackId, 'front');
    else setCameraPreset(step.preset ?? 'site_overview');
    setHighlightTrunks(Boolean(step.trunks));
    const timer = window.setTimeout(() => {
      if (tourStep + 1 < TOUR_STEPS.length) setTourStep(tourStep + 1);
      else stopTour();
    }, TOUR_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [tourStep]);
  const startTour = () => {
    setActiveOverlay('none');
    setTourStep(0);
  };
  const stopTour = () => {
    setTourStep(null);
    setHighlightTrunks(false);
  };

  const navItems: { overlay: ActiveOverlay; href: string; label: string }[] = [
    { overlay: 'none', href: '#vue-3d', label: 'Vue 3D' },
    { overlay: 'plan_2d', href: '#plan-2d', label: 'Plan 2D' },
    { overlay: 'patching', href: '#brassage', label: 'Brassage' },
    { overlay: 'library', href: '#bibliotheque', label: 'Bibliothèque' },
    { overlay: 'dashboard', href: '#tableau-de-bord', label: 'Tableau de bord' },
    { overlay: 'editor', href: '#editeur', label: 'Éditeur' },
  ];
  const navLinks = navItems.map((item) => (
    <a
      key={item.href}
      href={item.href}
      onClick={(e) => {
        e.preventDefault();
        if (item.overlay === 'plan_2d') setPlanModalTab('logical_physical');
        setActiveOverlay(
          item.overlay !== 'none' && activeOverlay === item.overlay ? 'none' : item.overlay
        );
      }}
      className={`hover:text-white transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 ${
        activeOverlay === item.overlay
          ? 'border-amber-400 text-white'
          : 'border-transparent'
      }`}
    >
      {item.label}
    </a>
  ));

  return (
    <div className="relative w-screen h-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden select-none">
      {/* ===================================================================== */}
      {/* TOP BAR CONTRACT: Strictly 3 Zones separated by gap-8                 */}
      {/* ===================================================================== */}
      <header className="h-14 flex items-center justify-between gap-3 md:gap-8 px-3 md:px-6 bg-slate-950 border-b border-slate-800 z-30 shrink-0">
        {/* Zone 1: Single text element wordmark */}
        <a
          href="#top"
          aria-label="OptiCross 3D : retour à la vue d'ensemble"
          onClick={(e) => {
            e.preventDefault();
            setActiveOverlay('none');
            setCameraPreset('site_overview');
          }}
          className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          <img
            src={`${import.meta.env.BASE_URL}icon-192.png`}
            alt=""
            width={28}
            height={28}
            className="w-7 h-7 rounded-md"
          />
          {/* Sur téléphone, le logo seul : le nom ferait sortir les boutons de l'écran */}
          <span className="hidden sm:inline">OptiCross 3D</span>
        </a>

        {/* Zone 2: 5 concise single-line text navigation links */}
        <nav className="hidden lg:flex items-center gap-4 xl:gap-6 text-sm font-medium text-slate-300">
          {navLinks}
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="relative flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setSearchOpen(true)}
            title="Rechercher un port, un câble, une baie, un circuit (Ctrl+K)"
            aria-label="Rechercher"
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            onClick={() => setActiveOverlay(activeOverlay === 'help' ? 'none' : 'help')}
            title="Aide : à quoi sert l'application, glossaire, raccourcis (touche ?)"
            aria-label="Aide"
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
          >
            <CircleHelp className="w-4 h-4" />
          </button>
          <button
            onClick={handleUndo}
            disabled={!canUndo}
            title="Annuler la dernière modification (Ctrl+Z)"
            aria-label="Annuler"
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 disabled:text-slate-700 disabled:hover:bg-transparent"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            onClick={handleRedo}
            disabled={!canRedo}
            title="Rétablir (Ctrl+Y)"
            aria-label="Rétablir"
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 disabled:text-slate-700 disabled:hover:bg-transparent"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            onClick={() =>
              setActiveOverlay(
                activeOverlay === 'export_menu' ? 'none' : 'export_menu'
              )
            }
            className="px-3 md:px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {/* Sur téléphone, libellé court pour ne pas sortir de l'écran */}
            <span className="md:hidden">Fichier</span>
            <span className="hidden md:inline">Fichier &amp; Export</span>
          </button>

          {activeOverlay === 'export_menu' && (
            <div className="absolute right-0 top-11 w-64 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-2 z-50 space-y-1">
              <button
                onClick={() => {
                  exportPdfReport(site, activeOpticalBudget).catch(() =>
                    setPatchingBannerMsg({ text: EXPORT_UNAVAILABLE_MESSAGE, tone: 'warning' })
                  );
                  setActiveOverlay('none');
                }}
                className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between"
              >
                <span>Dossier Technique Complet (.PDF)</span>
                <FileDown className="w-4 h-4 text-amber-400" />
              </button>
              <button
                onClick={() => {
                  exportSvgDiagram(site, activeOpticalBudget).catch(() =>
                    setPatchingBannerMsg({ text: EXPORT_UNAVAILABLE_MESSAGE, tone: 'warning' })
                  );
                  setActiveOverlay('none');
                }}
                className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between"
              >
                <span>Schéma Vectoriel Logique/2D (.SVG)</span>
                <Layers className="w-4 h-4 text-sky-400" />
              </button>
              <button
                onClick={() => setActiveOverlay('plan_2d')}
                className="w-full text-left px-3 py-2 text-xs text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg"
              >
                Prévisualiser le schéma 2D avant export →
              </button>

              <div className="pt-1 mt-1 border-t border-slate-800">
                <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Pour le terrain
                </div>
                <button
                  onClick={() => {
                    exportCableLabels(site).catch(() =>
                      setPatchingBannerMsg({ text: EXPORT_UNAVAILABLE_MESSAGE, tone: 'warning' })
                    );
                    setActiveOverlay('none');
                  }}
                  className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between"
                >
                  <span>Étiquettes de câbles à QR code (.PDF)</span>
                  <Tag className="w-4 h-4 text-amber-400" />
                </button>
                <button
                  onClick={() => {
                    exportPatchingSheet(site, activeOpticalBudget).catch(() =>
                      setPatchingBannerMsg({ text: EXPORT_UNAVAILABLE_MESSAGE, tone: 'warning' })
                    );
                    setActiveOverlay('none');
                  }}
                  disabled={activeOpticalBudget.hops.length === 0}
                  className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between disabled:text-slate-600 disabled:hover:bg-transparent"
                >
                  <span>Fiche de brassage du circuit (.PDF)</span>
                  <ClipboardList className="w-4 h-4 text-sky-400" />
                </button>
              </div>

              <div className="pt-1 mt-1 border-t border-slate-800">
                <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Sauvegarde (automatique dans ce navigateur)
                </div>
                <button
                  onClick={() => {
                    downloadSiteFile(site);
                    setActiveOverlay('none');
                  }}
                  className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between"
                >
                  <span>Enregistrer le site (.json)</span>
                  <Save className="w-4 h-4 text-emerald-400" />
                </button>
                <button
                  onClick={() => {
                    siteFileInputRef.current?.click();
                    setActiveOverlay('none');
                  }}
                  className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between"
                >
                  <span>Ouvrir un site (.json)…</span>
                  <FolderOpen className="w-4 h-4 text-sky-400" />
                </button>
                <button
                  onClick={() => {
                    setActiveOverlay('none');
                    handleResetToExample();
                  }}
                  className="w-full text-left px-3 py-2.5 text-xs font-medium text-rose-300 hover:bg-slate-800 rounded-lg flex items-center justify-between"
                >
                  <span>Réinitialiser le site d&apos;exemple</span>
                  <RotateCcw className="w-4 h-4 text-rose-400" />
                </button>
              </div>

              <div className="pt-1 mt-1 border-t border-slate-800">
                <button
                  onClick={() => {
                    setActiveOverlay('none');
                    void handleCheckForUpdate();
                  }}
                  className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 rounded-lg flex items-center justify-between"
                >
                  <span>Vérifier les mises à jour</span>
                  <RefreshCw className="w-4 h-4 text-slate-400" />
                </button>
                <div className="px-3 pb-1.5 text-[10px] font-mono text-slate-500">
                  Version du {formatBuildDate(appUpdate.current.builtAt)} ({appUpdate.current.version})
                  {!navigator.onLine && <span className="text-amber-400"> · Hors ligne</span>}
                </div>
              </div>
            </div>
          )}
          <input
            ref={siteFileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // pour pouvoir rouvrir le même fichier
              if (file) void handleOpenSiteFile(file);
            }}
          />
        </div>
      </header>

      {/* Nouvelle version publiée : proposer de recharger (le travail est sauvegardé automatiquement) */}
      {appUpdate.showBanner && appUpdate.latest && (
        <div
          role="status"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100%-2rem)] flex flex-wrap items-center gap-3 px-4 py-2.5 bg-sky-950/95 border border-sky-500/60 rounded-xl shadow-2xl text-xs text-sky-100"
        >
          <RefreshCw className="w-4 h-4 text-sky-300 shrink-0" />
          <span>
            Nouvelle version disponible (du {formatBuildDate(appUpdate.latest.builtAt)}). Votre travail est
            sauvegardé.
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => window.location.reload()}
              className="px-3 py-1 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold rounded-lg"
            >
              Mettre à jour
            </button>
            <button onClick={appUpdate.dismiss} className="px-2 py-1 text-sky-200 hover:text-white">
              Plus tard
            </button>
          </div>
        </div>
      )}

      {/* Navigation sur petit écran : la barre du haut masque les liens sous 1024 px */}
      {/* Onglets coupés sur téléphone : un fondu à droite signale qu'ils défilent */}
      <nav className="lg:hidden flex items-center gap-5 overflow-x-auto pl-4 pr-20 py-2 [mask-image:linear-gradient(to_right,black_80%,transparent)] text-xs font-medium text-slate-300 bg-slate-950 border-b border-slate-800 z-30 shrink-0">
        {navLinks}
      </nav>

      {/* ===================================================================== */}
      {/* MAIN 3D SPATIAL VIEWPORT                                              */}
      {/* ===================================================================== */}
      {/* overflow-clip : la zone 3D ne défile jamais, même quand le clavier y déplace le focus */}
      <main className="relative flex-1 w-full h-full overflow-clip">
        <ThreeSceneViewport
          site={site}
          selectedEntity={selectedEntity}
          onSelectEntity={handleSelectEntity}
          highlightedFiberIds={highlightedFiberIds}
          cameraPreset={cameraPreset}
          cameraPresetNonce={cameraPresetNonce}
          explodedFactor={explodedFactor}
          pulseSpeed={pulseSpeed}
          showPathways={showPathways}
          showLabels3D={showLabels3D}
          patchingDraftSource={patchingDraftSource}
          onPortClickForPatching={handlePortClickForPatching}
          isPatchingMode={isPatchingMode}
          rackFocusRequest={rackFocusRequest}
          showLegend={panels.legend}
          onSetShowLegend={(open) => setPanel('legend', open)}
          showNavPanel={panels.nav}
          showUnderfloor={showUnderfloor}
          showCalepinage={showCalepinage}
          highlightTrunks={highlightTrunks}
          glowEffects={glowEffects}
          onSetShowNavPanel={(open) => setPanel('nav', open)}
        />

        {/* Top-Left Spec, 3D Patching Assistant & Quick Port Disconnect Card */}
        {/* Replié : une pastille résume le circuit. L'assistant de brassage et les messages
            restent affichés même replié, pour ne jamais perdre une action en cours. */}
        {!panels.info && !inspectedPort3D && !isPatchingMode && !patchingBannerMsg ? (
          <button
            onClick={() => setPanel('info', true)}
            title="Afficher le détail du circuit"
            className="pointer-events-auto absolute top-4 left-6 z-20 max-w-[calc(100%-3rem)] md:max-w-md flex items-center gap-2 px-3 py-1.5 bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl text-xs font-mono tabular-nums text-slate-200 hover:text-white"
          >
            <ChevronDown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate text-amber-300 font-semibold">
              {activeOpticalBudget.title.split(' — ')[0]}
            </span>
            <span className="text-slate-500 shrink-0">·</span>
            <span className="shrink-0">
              -{activeOpticalBudget.totalAttenuationDb.toFixed(2)} dB
            </span>
          </button>
        ) : (
        <div
          className={`pointer-events-auto absolute left-2 right-2 md:left-6 md:right-auto z-20 bg-slate-900/95 border border-slate-800 rounded-xl px-4 py-3 shadow-xl max-w-xl space-y-2 ${
            // Téléphone, en brassage ou sur une fiche de port : le panneau descend en bas de l'écran
            // pour laisser voir le haut de la baie, où sont les tiroirs
            isPatchingMode || inspectedPort3D
              ? 'bottom-12 max-h-[45vh] overflow-y-auto md:bottom-auto md:top-4 md:max-h-none md:overflow-visible'
              : 'top-4'
          }`}
        >
          {panels.info && (
          <>
          <button
            onClick={() => setPanel('info', false)}
            title="Replier le bandeau du circuit"
            aria-label="Replier le bandeau du circuit"
            className="float-right -mr-1 -mt-0.5 ml-2 w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          {/* Salles traversées par le parcours affiché, dans leur couleur (tirées des données) */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            {roomsAlongRoute(activeOpticalBudget.hops).map((room, idx) => (
              <React.Fragment key={`${room.id}-${idx}`}>
                {idx > 0 && <span aria-hidden="true">→</span>}
                <span className="font-semibold" style={{ color: room.colorHex }}>
                  {room.name.split(' (')[0]}
                </span>
              </React.Fragment>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
            <span className="text-amber-400 font-semibold">
              {activeOpticalBudget.title}
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span className="text-slate-300">
              {activeOpticalBudget.totalLengthMeters} m (100% OS2)
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span
              className="text-amber-300"
              title="Perte : affaiblissement de la lumière sur tout le parcours (longueur, connecteurs, soudures). Plus c'est petit, mieux c'est."
            >
              Perte -{activeOpticalBudget.totalAttenuationDb.toFixed(2)} dB
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span
              className="text-emerald-400"
              title="Signal reçu (RX) : puissance de lumière qui arrive au bout du parcours."
            >
              RX {activeOpticalBudget.rxPowerDbm.toFixed(2)} dBm
            </span>
            {activeOpticalBudget.hops.length > 0 && (
              <span
                title={`Marge de ${activeOpticalBudget.opticalMarginDb.toFixed(2)} dB au-dessus du minimum que le récepteur sait capter (correct à partir de 4,5 dB, insuffisant sous 1,5 dB).`}
                className={`px-1.5 py-0.5 rounded font-sans font-semibold ${
                  activeOpticalBudget.status === 'optimal'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : activeOpticalBudget.status === 'warning'
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {activeOpticalBudget.status === 'optimal'
                  ? 'Signal correct ✓'
                  : activeOpticalBudget.status === 'warning'
                  ? 'Signal à surveiller'
                  : 'Signal insuffisant'}
              </span>
            )}
          </div>
          </>
          )}

          {/* Fiche du port cliqué en 3D : ce qui est branché sur chaque face, débrancher, brancher */}
          {inspectedPort3D && (() => {
            const eq = site.equipments.find((e) => e.id === inspectedPort3D.equipmentId);
            const port = eq?.ports.find((p) => p.id === inspectedPort3D.portId);
            if (!eq || !port) return null;
            const isPanel = eq.category === 'patch_panel';
            const fiberById = (id?: string) => (id ? site.fibers.find((f) => f.id === id) : undefined);
            const faces = [{ label: isPanel ? 'Devant' : 'Branchement', fib: fiberById(port.connectedFiberId) }];
            // Arrière d'un tiroir : sa rocade, fixe, qui arrive sur le même numéro de port en face
            const trunkPeer = isPanel ? trunkPeerPort(site, inspectedPort3D) : null;
            const peerRack = trunkPeer ? site.racks.find((r) => r.id === trunkPeer.eq.rackId) : undefined;
            const rocadeState = isPanel ? rocadePortState(site, inspectedPort3D)?.state : undefined;
            const statusNote = portStatusBlockReason(eq, port);
            const canStart = checkPatchSource(site, inspectedPort3D).ok;

            return (
              <div className="pt-2 border-t border-slate-800 bg-slate-950/60 -mx-2 px-3 py-2.5 rounded-lg border border-slate-700 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-100">
                    Port {eq.code} · {port.label}
                  </div>
                  <button
                    onClick={() => setInspectedPort3D(null)}
                    aria-label="Fermer la fiche du port"
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {statusNote && <div className="text-[11px] text-rose-300">{statusNote}</div>}
                {faces.map((face) => {
                  const circuits = face.fib
                    ? site.crossConnects.filter((xc) => face.fib && xc.fiberIds.includes(face.fib.id))
                    : [];
                  return (
                    <div key={face.label} className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                      <span className="w-20 shrink-0 text-slate-400">{face.label} :</span>
                      {face.fib ? (
                        <>
                          <strong className="text-white font-mono">{face.fib.code}</strong>
                          <span className="text-slate-400">({PATCH_KIND_LABELS[face.fib.kind]})</span>
                          {circuits.length > 0 && (
                            <span className="text-amber-300">
                              circuit {circuits.map((xc) => xc.reference).join(', ')}
                            </span>
                          )}
                          <button
                            onClick={() => {
                              if (face.fib) handleRemoveFiber(face.fib.id);
                            }}
                            className="ml-auto px-2 py-1 bg-rose-600 hover:bg-rose-500 text-white font-semibold rounded flex items-center gap-1"
                          >
                            <Unplug className="w-3 h-3" />
                            Débrancher
                          </button>
                          <button
                            onClick={() => {
                              if (!face.fib) return;
                              const chain = traceEndToEndChainFromPortOrFiber(site, face.fib.id, port.id);
                              if (chain.length > 0) setCustomTracedFiberIds(chain);
                            }}
                            className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-sky-300 rounded border border-slate-700"
                          >
                            Tracer
                          </button>
                        </>
                      ) : (
                        <span className="text-emerald-300">libre</span>
                      )}
                    </div>
                  );
                })}
                {isPanel && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                    <span className="w-20 shrink-0 text-slate-400">Derrière :</span>
                    {trunkPeer ? (
                      <>
                        <span>
                          rocade <strong className="text-white font-mono">{trunkPeer.link.cable.code}</strong> →{' '}
                          <span className="font-mono">
                            {trunkPeer.eq.code} {trunkPeer.port.label}
                          </span>{' '}
                          <span className="text-slate-400">({peerRack?.code})</span>
                        </span>
                        <button
                          onClick={() => {
                            handleFocusRack3D(trunkPeer.eq.rackId, 'front');
                            setInspectedPort3D({ equipmentId: trunkPeer.eq.id, portId: trunkPeer.port.id });
                            setSelectedEntity({ kind: 'port', id: trunkPeer.port.id, equipmentId: trunkPeer.eq.id });
                          }}
                          className="ml-auto px-2 py-1 bg-slate-800 hover:bg-slate-700 text-sky-300 rounded border border-slate-700"
                        >
                          Voir l&apos;autre bout
                        </button>
                      </>
                    ) : (
                      <span className="text-slate-400">aucune rocade : ce tiroir ne sort pas de la salle</span>
                    )}
                  </div>
                )}
                {rocadeState && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="w-20 shrink-0 text-slate-400">Rocade :</span>
                    <span
                      className={`px-2 py-0.5 rounded border font-semibold ${
                        rocadeState === 'complete'
                          ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                          : rocadeState === 'half'
                          ? 'text-amber-300 bg-amber-500/10 border-amber-500/30'
                          : 'text-slate-300 bg-slate-800 border-slate-700'
                      }`}
                    >
                      {ROCADE_STATE_LABELS[rocadeState]}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {canStart && (
                    <button
                      onClick={() => startPatchFrom(inspectedPort3D)}
                      className="px-3 py-1.5 bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
                    >
                      <Cable className="w-3.5 h-3.5" />
                      Brancher depuis ce port
                    </button>
                  )}
                  <button
                    onClick={() => setActiveOverlay('patching')}
                    className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-lg border border-slate-700"
                  >
                    Ouvrir l&apos;Atelier de Brassage
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Interactive 3D Patching Step-by-Step Assistant */}
          {isPatchingMode && (
            <div className="pt-2 border-t border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-amber-400">
                  {patchingDraftSource
                    ? `Brassage 3D · étape 2/2 — départ : ${portDisplayName(patchingDraftSource)}`
                    : 'Brassage 3D · étape 1/2 — choisissez le port de départ'}
                </span>
                <div className="flex items-center gap-2">
                  {patchingDraftSource && (
                    <button
                      onClick={() => setPatchingDraftSource(null)}
                      className="text-rose-400 hover:underline text-[11px]"
                    >
                      Changer départ
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setIsPatchingMode(false);
                      setPatchingDraftSource(null);
                      setPatchingBannerMsg(null);
                    }}
                    className="text-slate-400 hover:text-white underline text-[11px]"
                  >
                    Quitter
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="text-slate-400">Jarretière :</span>
                {(['Bi-Fibre (2FO Duplex)', 'Mono-Fibre (1FO Simplex)'] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPatchPolarity(p)}
                    className={`px-2 py-0.5 rounded border ${
                      patchPolarity === p
                        ? 'bg-amber-500/20 border-amber-500/60 text-amber-200'
                        : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {p === 'Bi-Fibre (2FO Duplex)' ? 'Bi-fibre (2 FO)' : 'Mono-fibre (1 FO)'}
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                {patchingDraftSource ? (
                  <>
                    <span>
                      <span className="inline-block w-2 h-2 rounded-sm bg-rose-500 mr-1" />départ
                    </span>
                    <span>
                      <span className="inline-block w-2 h-2 rounded-sm bg-green-500 mr-1" />arrivée possible
                    </span>
                    <span>
                      <span className="inline-block w-2 h-2 rounded-sm bg-slate-700 mr-1" />impossible ({IS_TOUCH ? 'touchez' : 'survolez'}-le pour savoir
                      pourquoi)
                    </span>
                  </>
                ) : (
                  <>
                    <span>
                      <span className="inline-block w-2 h-2 rounded-sm bg-sky-400 mr-1" />départ possible
                    </span>
                    <span>
                      <span className="inline-block w-2 h-2 rounded-sm bg-slate-700 mr-1" />occupé, en défaut ou réservé
                    </span>
                  </>
                )}
                <span className="text-slate-500">
                  Jarretière dans la salle (25 m au plus). Pour changer de salle, branchez sur un tiroir de rocade : la
                  rocade prolonge d&apos;office.{IS_TOUCH ? '' : ' Échap pour quitter.'}
                </span>
              </div>
            </div>
          )}

          {/* Feedback Toast inside Top-Left Card */}
          {patchingBannerMsg && (
            <div
              className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                patchingBannerMsg.tone === 'warning'
                  ? 'bg-rose-950/60 border-rose-500/60 text-rose-200'
                  : 'bg-emerald-950/50 border-emerald-500/50 text-emerald-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {patchingBannerMsg.tone === 'warning' ? (
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                <span>{patchingBannerMsg.text}</span>
              </div>
              <button
                onClick={() => setPatchingBannerMsg(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        )}

        {/* =================================================================== */}
        {/* UNIFIED COLLAPSIBLE BOTTOM CONTROL DOCK                             */}
        {/* =================================================================== */}
        <div
          className={`pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center px-2 md:px-6 transition-[transform,padding] duration-200 ${
            dockCollapsed ? 'translate-y-[calc(100%-24px)]' : 'translate-y-0'
          } ${
            // Panneau latéral ouvert (atelier, éditeur) : le dock se décale pour rester entièrement visible
            activeOverlay === 'patching' ? 'lg:pr-[530px]' : activeOverlay === 'editor' ? 'lg:pr-[480px]' : ''
          }`}
        >
          <div className="pointer-events-auto w-full max-w-5xl">
            <div className="flex justify-center">
              <button
                onClick={() => setDockCollapsed(!dockCollapsed)}
                className="px-4 py-1 bg-slate-900 border border-b-0 border-slate-700 rounded-t-lg text-xs font-medium text-slate-300 hover:text-white flex items-center gap-1.5 shadow-lg"
              >
                {dockCollapsed ? (
                  <>
                    <ChevronUp className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      Afficher les contrôles
                      <span className="hidden md:inline"> (H) · Tout réafficher (I)</span>
                    </span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    <span>
                      Masquer les contrôles
                      <span className="hidden md:inline"> (touche H)</span>
                    </span>
                  </>
                )}
              </button>
            </div>

            {/* Sur téléphone, le dock ne dépasse pas la moitié de l'écran et défile.
                Replié, il est inerte : la touche Tab ne va plus chercher ses boutons cachés. */}
            <div
              inert={dockCollapsed}
              className="bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-xl p-3.5 shadow-2xl space-y-3 max-h-[45vh] overflow-y-auto md:max-h-none md:overflow-visible">
              {/* Row 1: Camera View Presets & End-to-End Cross-Connect Selector */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 overflow-x-auto max-w-full">
                  {[
                    { id: 'site_overview', label: 'Vue Globale Site' },
                    { id: 'room_operator', label: 'Salle Opérateur' },
                    { id: 'room_mmr', label: 'Salle MMR (Hébergeur)' },
                    { id: 'mmr_closeup', label: 'Zoom Cross-Connect MMR' },
                    { id: 'room_client', label: 'Salle Client (Baie Client)' },
                  ].map((cam) => (
                    <button
                      key={cam.id}
                      onClick={() => setCameraPreset(cam.id as CameraPreset)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        cameraPreset === cam.id
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {cam.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto max-w-full">
                  <label
                    title="Choisissez le parcours (circuit) à mettre en évidence dans la scène et à analyser dans le bandeau" className="hidden sm:inline text-xs text-slate-400 whitespace-nowrap shrink-0">
                    Scénario :
                  </label>
                  <select
                    value={selectedCrossConnectId}
                    onChange={(e) => {
                      setCustomTracedFiberIds(null);
                      setSelectedCrossConnectId(e.target.value);
                    }}
                    aria-label="Scénario (circuit) à mettre en évidence"
                    className="w-full sm:w-auto px-3 py-1.5 text-xs font-mono bg-slate-950 border border-slate-700 rounded-lg text-amber-300 max-w-full truncate"
                  >
                    {site.crossConnects.map((xc) => (
                      <option key={xc.id} value={xc.id}>
                        {xc.reference} · {xc.polarity} — {xc.name.slice(0, 34)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Row 2: Sliders & Action Toggles */}
              <div className="pt-2.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-5">
                  <div className="flex items-center gap-2.5">
                    <span
                    title="Écarte verticalement les équipements et les chemins de câbles pour mieux voir l'intérieur des baies" className="text-xs text-slate-300 whitespace-nowrap">
                      Vue Éclatée 3D :
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={explodedFactor}
                      onChange={(e) => setExplodedFactor(Number(e.target.value))}
                      className="w-24 accent-amber-500 cursor-pointer"
                    />
                    <span className="text-xs font-mono tabular-nums text-slate-400 w-9">
                      {Math.round(explodedFactor * 100)}%
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <span
                    title="Vitesse des points lumineux qui parcourent le câble sélectionné (0 pour les arrêter)" className="text-xs text-slate-300 whitespace-nowrap">
                      Flux Optique :
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={2.5}
                      step={0.1}
                      value={pulseSpeed}
                      onChange={(e) => setPulseSpeed(Number(e.target.value))}
                      className="w-24 accent-amber-500 cursor-pointer"
                    />
                    <span className="text-xs font-mono tabular-nums text-slate-400 w-9">
                      {pulseSpeed.toFixed(1)}x
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    title="Afficher ou masquer les chemins de câbles (goulottes au-dessus des baies et sous le plancher)"
                    onClick={() => setShowPathways(!showPathways)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      showPathways
                        ? 'bg-slate-800 text-amber-300 border-slate-700'
                        : 'bg-slate-950 text-slate-500 border-slate-800'
                    }`}
                  >
                    {showPathways ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" />
                    )}
                    Chemins de Câblage
                  </button>

                  <button
                    onClick={() => setShowUnderfloor(!showUnderfloor)}
                    title="Rendre les dalles transparentes pour voir les câbles sous le faux plancher"
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      showUnderfloor
                        ? 'bg-slate-800 text-emerald-300 border-emerald-500/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Sous faux plancher
                  </button>

                  <button
                    onClick={() => setShowCalepinage(!showCalepinage)}
                    aria-pressed={showCalepinage}
                    title="Afficher au sol le calepinage : chaque dalle de 60 × 60 cm avec son repère (lettre de colonne + numéro de rangée)"
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      showCalepinage
                        ? 'bg-slate-800 text-amber-300 border-amber-500/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800'
                    }`}
                  >
                    <Grid3X3 className="w-3.5 h-3.5" />
                    Repères des dalles
                  </button>

                  <button
                    onClick={() => setHighlightTrunks(!highlightTrunks)}
                    aria-pressed={highlightTrunks}
                    title="Mettre en surbrillance toutes les rocades (gros câbles entre les salles), visibles même à travers le sol et les baies (touche R)"
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      highlightTrunks
                        ? 'bg-slate-800 text-sky-300 border-sky-500/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Rocades en surbrillance
                  </button>

                  <button
                    onClick={() => setGlowEffects(!glowEffects)}
                    aria-pressed={glowEffects}
                    title="Halo lumineux autour des câbles en surbrillance, des voyants et des éclairages (à désactiver si l'animation est saccadée)"
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      glowEffects
                        ? 'bg-slate-800 text-amber-200 border-slate-700'
                        : 'bg-slate-950 text-slate-500 border-slate-800'
                    }`}
                  >
                    <Sun className="w-3.5 h-3.5" />
                    Effets lumineux
                  </button>

                  <button
                    title="Afficher ou masquer les panneaux de texte dans la scène (noms des salles, baies, câbles)"
                    onClick={() => setShowLabels3D(!showLabels3D)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      showLabels3D
                        ? 'bg-slate-800 text-sky-300 border-slate-700'
                        : 'bg-slate-950 text-slate-500 border-slate-800'
                    }`}
                  >
                    Étiquettes 3D
                  </button>

                  <button
                    title="Ouvrir le plan des dalles du sol pour voir ou déplacer les baies (une baie par dalle de 60 × 60 cm)"
                    onClick={() => {
                      setPlanModalTab('calepinage_grid');
                      setActiveOverlay('plan_2d');
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Grid3X3 className="w-3.5 h-3.5 text-amber-400" />
                    Calepinage
                  </button>

                  <button
                    title="Poser ou retirer un câble : cliquez ensuite sur deux ports libres dans la scène, ou utilisez l'atelier de brassage"
                    onClick={() => {
                      setIsPatchingMode(!isPatchingMode);
                      if (!isPatchingMode) setActiveOverlay('patching');
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                      isPatchingMode
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    <Cable className="w-3.5 h-3.5" />
                    Jarretière / Rocade
                  </button>

                  <button
                    title="Ouvrir l'éditeur pour modifier le nom, la position ou les caractéristiques de l'élément sélectionné"
                    onClick={() =>
                      setActiveOverlay(
                        activeOverlay === 'editor' ? 'none' : 'editor'
                      )
                    }
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Sliders className="w-3.5 h-3.5 text-amber-400" />
                    Attributs
                  </button>

                  <button
                    onClick={toggleImmersive}
                    title="Masquer ou réafficher tous les panneaux (touche I)"
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Maximize2 className="w-3.5 h-3.5 text-sky-400" />
                    Mode immersif (I)
                  </button>

                  <button
                    onClick={startTour}
                    title="Visite guidée du site, pour une présentation (Échap pour arrêter)"
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5 text-emerald-400" />
                    Visite guidée
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* =================================================================== */}
        {/* OVERLAY MODALS & DRAWERS                                            */}
        {/* =================================================================== */}
        {activeOverlay === 'plan_2d' && (
          <Interactive2DPlanModal
            site={site}
            budget={activeOpticalBudget}
            highlightedFiberIds={highlightedFiberIds}
            selectedCrossConnectId={selectedCrossConnectId}
            initialTab={planModalTab}
            onSelectCrossConnect={(xcId) => {
              setCustomTracedFiberIds(null);
              setSelectedCrossConnectId(xcId);
            }}
            onSelectEntity={(ent) => {
              setSelectedEntity(ent);
              setActiveOverlay('editor');
            }}
            onRelocateRack={handleRelocateRack}
            onFlipRackOrientation={handleFlipRackOrientation}
            onFocusRack3D={handleFocusRack3D}
            onClose={() => setActiveOverlay('none')}
          />
        )}

        {activeOverlay === 'patching' && (
          <PatchingSimulatorDrawer
            site={site}
            onAddFiber={handleAddFiber}
            onRemoveFiber={handleRemoveFiber}
            onAddCrossConnect={handleAddCrossConnect}
            patchingDraftSource={patchingDraftSource}
            onSetDraftSource={setPatchingDraftSource}
            isPatchingMode={isPatchingMode}
            onTogglePatchingMode={setIsPatchingMode}
            selectedCrossConnectId={selectedCrossConnectId}
            onSelectCrossConnect={(xcId) => {
              setCustomTracedFiberIds(null);
              setSelectedCrossConnectId(xcId);
            }}
            onClose={() => setActiveOverlay('none')}
          />
        )}

        {activeOverlay === 'library' && (
          <LibraryInventoryModal
            site={site}
            onDeployEquipmentFromLibrary={handleDeployEquipmentFromLibrary}
            onAddLibraryTemplate={handleAddLibraryTemplate}
            onRestockTemplate={handleRestockTemplate}
            onAddRack={handleAddRack}
            onClose={() => setActiveOverlay('none')}
          />
        )}

        {activeOverlay === 'help' && <HelpModal onClose={() => setActiveOverlay('none')} />}

        {activeOverlay === 'dashboard' && (
          <SiteDashboardModal
            site={site}
            onClose={() => setActiveOverlay('none')}
            onSelectEntity={goToEntity}
          />
        )}

        {searchOpen && (
          <GlobalSearch site={site} onClose={() => setSearchOpen(false)} onPick={(r) => goToEntity(r.entity)} />
        )}

        {tourStep !== null && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 w-[min(92vw,520px)] p-4 bg-slate-900/95 border border-slate-700 rounded-xl shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <div className="text-[11px] font-medium text-amber-400">
                Visite guidée · {tourStep + 1}/{TOUR_STEPS.length}
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setTourStep(Math.max(0, tourStep - 1))}
                  disabled={tourStep === 0}
                  aria-label="Étape précédente"
                  className="p-1 rounded text-slate-300 hover:text-white hover:bg-slate-800 disabled:text-slate-700"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={() => (tourStep + 1 < TOUR_STEPS.length ? setTourStep(tourStep + 1) : stopTour())}
                  aria-label="Étape suivante"
                  className="p-1 rounded text-slate-300 hover:text-white hover:bg-slate-800"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  onClick={stopTour}
                  aria-label="Arrêter la visite"
                  title="Arrêter (Échap)"
                  className="p-1 rounded text-slate-300 hover:text-white hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="mt-1 text-sm font-semibold text-slate-100">{TOUR_STEPS[tourStep].title}</div>
            <p className="mt-0.5 text-xs text-slate-300">{TOUR_STEPS[tourStep].text}</p>
            <div className="mt-3 h-0.5 bg-slate-800 rounded-full overflow-hidden">
              <div
                key={tourStep}
                className="h-full bg-amber-400 origin-left"
                style={{ animation: `oc-tour ${TOUR_STEP_MS}ms linear forwards` }}
              />
            </div>
            <style>{'@keyframes oc-tour{from{transform:scaleX(0)}to{transform:scaleX(1)}}'}</style>
          </div>
        )}

        {activeOverlay === 'editor' && (
          <EntityEditorDrawer
            site={site}
            onRemoveFiber={handleRemoveFiber}
            selectedEntity={selectedEntity}
            onSelectEntity={setSelectedEntity}
            onUpdateSite={(updater) =>
              setSite((prev) => syncSitePortStatuses(updater(prev)))
            }
            onTraceFromPortOrFiber={(fiberId, portId) => {
              const chain = traceEndToEndChainFromPortOrFiber(
                site,
                fiberId,
                portId
              );
              if (chain.length > 0) {
                setCustomTracedFiberIds(chain);
              }
            }}
            onStartPatchFromPort={(equipmentId, portId) => {
              // Mêmes contrôles qu'en 3D : un port en défaut, réservé ou plein est refusé
              // Petit écran : l'atelier recouvrirait toute la scène, on brasse directement en 3D
              if (startPatchFrom({ equipmentId, portId })) setActiveOverlay(window.innerWidth >= 1024 ? 'patching' : 'none');
            }}
            onClose={() => setActiveOverlay('none')}
          />
        )}
      </main>
    </div>
  );
};
