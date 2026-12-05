import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  TelecomSite,
  SelectedEntityRef,
  Port,
  Equipment,
  Rack,
  FiberConnection,
} from '../types/telecom';
import { CROSS_CONNECT_HEX, fiberZoneHex } from '../utils/fiberColors';
import { buildRoomCalepinageMatrix, type FloorTileCell } from '../utils/calepinageUtils';
import { checkPatch, checkPatchSource, PATCH_KIND_LABELS, rocadePortState, type PatchCheck } from '../utils/patchRules';
import {
  findPathwayChain,
  isUnderfloorPathway,
  laneForIndex,
  routeCable,
  TrayLane,
  Vec3,
} from '../utils/cableRouting';

export type CameraPreset =
  | 'site_overview'
  | 'room_operator'
  | 'room_mmr'
  | 'room_client'
  | 'mmr_closeup';

export interface RackFocusRequest {
  rackId: string;
  side: 'front' | 'rear';
  timestamp: number;
  // Panneaux ouverts par-dessus la scène (px) : la baie est cadrée dans la partie restée visible
  insets?: FocusInsets;
}

export interface FocusInsets {
  top?: number;
  right?: number;
  bottom?: number;
  // Hauteur (m) à viser au lieu du milieu de la baie : sur petit écran, la baie entière ne
  // tient pas dans la place laissée par les panneaux, on cadre alors l'équipement concerné
  focusY?: number;
}

interface ThreeSceneViewportProps {
  site: TelecomSite;
  selectedEntity: SelectedEntityRef | null;
  onSelectEntity: (entity: SelectedEntityRef | null) => void;
  highlightedFiberIds: string[];
  cameraPreset: CameraPreset;
  cameraPresetNonce: number;
  explodedFactor: number;
  pulseSpeed: number;
  showPathways: boolean;
  showLabels3D: boolean;
  patchingDraftSource: { equipmentId: string; portId: string } | null;
  onPortClickForPatching: (equipmentId: string, portId: string) => void;
  isPatchingMode: boolean;
  rackFocusRequest?: RackFocusRequest | null;
  showLegend: boolean;
  onSetShowLegend: (open: boolean) => void;
  showUnderfloor: boolean;
  showCalepinage: boolean;
  showNavPanel: boolean;
  onSetShowNavPanel: (open: boolean) => void;
  highlightTrunks: boolean;
  glowEffects: boolean;
}

interface HoverTooltip {
  x: number;
  y: number;
  badgeText: string;
  badgeColor: string;
  title: string;
  subtitle: string;
  meta: string;
  accentColor: string;
}

interface PulseRunner {
  curve: THREE.CatmullRomCurve3;
  mesh: THREE.Mesh;
  phase: number;
}

interface ExplodablePart {
  object: THREE.Object3D;
  baseY: number;
  explodeDeltaY: number;
}

// Pre-allocated math helpers at module scope (Zero GC in render loop)
const _vec3A = new THREE.Vector3();
const _forwardVec = new THREE.Vector3();
const _rightVec = new THREE.Vector3();
const _moveVec = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);

const PULSES_PER_FIBER = 3;

// Règle la police pour que le texte tienne dans maxWidth : la taille descend de maxSize à minSize,
// puis, si c'est encore trop large, le texte est raccourci avec « … ». Renvoie le texte à écrire.
// (Avant : taille fixe et coupe à 32 caractères, d'où des titres qui débordaient du panneau.)
function fitTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  weight: string,
  family: string,
  maxSize: number,
  minSize: number
): string {
  for (let size = maxSize; size >= minSize; size--) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return text;
  }
  let shortened = text;
  while (shortened.length > 1 && ctx.measureText(`${shortened}…`).width > maxWidth) {
    shortened = shortened.slice(0, -1);
  }
  return `${shortened.trimEnd()}…`;
}

// Cache des textures dessinées sur canvas : la scène est reconstruite à chaque sélection,
// mais ses panneaux changent rarement. Les recréer (et les renvoyer à la carte graphique)
// coûtait l'essentiel d'une reconstruction. Une texture en cache n'est jamais libérée
// avec les matériaux ; le cache est vidé s'il grossit trop (textes souvent modifiés).
const textureCache = new Map<string, THREE.CanvasTexture>();
const TEXTURE_CACHE_LIMIT = 400;

function cachedTexture(key: string, create: () => THREE.CanvasTexture): THREE.CanvasTexture {
  const hit = textureCache.get(key);
  if (hit) return hit;
  if (textureCache.size >= TEXTURE_CACHE_LIMIT) {
    textureCache.forEach((tex) => tex.dispose());
    textureCache.clear();
  }
  const texture = create();
  texture.userData.cached = true;
  textureCache.set(key, texture);
  return texture;
}

function createLabelCanvasTexture(
  title: string,
  subtitle: string,
  accentHex: string,
  maxAnisotropy: number,
  width = 512,
  height = 128
): THREE.CanvasTexture {
  return cachedTexture(JSON.stringify(['label', title, subtitle, accentHex, maxAnisotropy, width, height]), () =>
    drawLabelCanvasTexture(title, subtitle, accentHex, maxAnisotropy, width, height)
  );
}

function drawLabelCanvasTexture(
  title: string,
  subtitle: string,
  accentHex: string,
  maxAnisotropy: number,
  width: number,
  height: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, width - 6, height - 6);

  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, width, 14);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const maxTextWidth = width - 28; // marge intérieure, cadre compris

  ctx.fillStyle = '#f8fafc';
  ctx.fillText(
    fitTextToWidth(ctx, title, maxTextWidth, 'bold', '"Plus Jakarta Sans", sans-serif', 30, 16),
    width / 2,
    height * 0.44
  );

  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(
    fitTextToWidth(ctx, subtitle, maxTextWidth, '600', '"IBM Plex Mono", monospace', 20, 12),
    width / 2,
    height * 0.78
  );

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  return texture;
}

// Couleur « lumineuse » : au-delà de 1, seule partie de l'image que le halo (bloom) fait rayonner.
// Les textes et surfaces ordinaires restent sous ce seuil et ne bavent pas.
const glowColor = (hex: THREE.ColorRepresentation, intensity: number) =>
  new THREE.Color(hex).multiplyScalar(intensity);

// Fond de scène : dégradé vertical bleu nuit (plus doux qu'un aplat noir)
function createSkyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, '#0c1a3a');
  g.addColorStop(0.55, '#06102a');
  g.addColorStop(1, '#020617');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Sol autour des salles : quadrillage d'un mètre qui s'efface vers l'horizon
function createGroundGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 2048;
  const meters = 60;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#040a18';
  ctx.fillRect(0, 0, size, size);
  const step = size / meters;
  ctx.lineWidth = 2;
  for (let i = 0; i <= meters; i++) {
    const major = i % 5 === 0;
    ctx.strokeStyle = major ? 'rgba(56, 189, 248, 0.22)' : 'rgba(148, 163, 184, 0.09)';
    ctx.beginPath();
    ctx.moveTo(i * step, 0);
    ctx.lineTo(i * step, size);
    ctx.moveTo(0, i * step);
    ctx.lineTo(size, i * step);
    ctx.stroke();
  }
  // Fondu radial vers la couleur du fond
  const fade = ctx.createRadialGradient(size / 2, size / 2, size * 0.12, size / 2, size / 2, size / 2);
  fade.addColorStop(0, 'rgba(4, 10, 24, 0)');
  fade.addColorStop(1, 'rgba(2, 6, 23, 1)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  return texture;
}

// Teinte d'une dalle selon sa zone : couloirs arrière gris, rangées de baies bleues, allée de brassage ambre
const CALEPINAGE_ZONE_HEX: Record<FloorTileCell['zoneType'], string> = {
  rear_corridor: '#64748b',
  rack_row_north: '#38bdf8',
  rack_row_south: '#38bdf8',
  front_aisle: '#f59e0b',
};

function createTileCodeTexture(code: string, accentHex: string, maxAnisotropy: number): THREE.CanvasTexture {
  return cachedTexture(JSON.stringify(['tile-code', code, accentHex, maxAnisotropy]), () => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 72px "IBM Plex Mono", monospace';
    ctx.fillStyle = accentHex;
    ctx.fillText(code, 128, 66);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = maxAnisotropy;
    return texture;
  });
}

// Dessine les 36 dalles d'une salle : cadre, teinte de zone et repère (A-01…F-06).
// Rien n'est cliquable : le calepinage ne doit pas gêner la sélection des baies et câbles.
function addCalepinageTiles(
  group: THREE.Group,
  matrix: FloorTileCell[][],
  roomHex: string,
  maxAnisotropy: number
) {
  const cells = matrix.flat();
  const a = matrix[0]?.[0];
  const stepX = a && matrix[0][1] ? Math.abs(matrix[0][1].worldX - a.worldX) : 0.6;
  const stepZ = a && matrix[1] ? Math.abs(matrix[1][0].worldZ - a.worldZ) : 0.6;
  const cellW = stepX * 0.96;
  const cellD = stepZ * 0.96;
  const cellGeo = new THREE.PlaneGeometry(cellW, cellD);
  const edgeGeo = new THREE.EdgesGeometry(cellGeo);
  const labelW = Math.min(cellW * 0.8, 0.62);
  const labelGeo = new THREE.PlaneGeometry(labelW, labelW / 2);
  for (const cell of cells) {
    const zoneHex = cell.occupyingRack ? roomHex : CALEPINAGE_ZONE_HEX[cell.zoneType];
    const x = cell.worldX;
    const z = cell.worldZ;
    const fill = new THREE.Mesh(
      cellGeo,
      new THREE.MeshBasicMaterial({
        color: zoneHex,
        transparent: true,
        opacity: cell.occupyingRack ? 0.16 : 0.07,
        depthWrite: false,
      })
    );
    fill.rotation.x = -Math.PI / 2;
    fill.position.set(x, 0.006, z);
    group.add(fill);
    const edge = new THREE.LineSegments(
      edgeGeo,
      new THREE.LineBasicMaterial({ color: zoneHex, transparent: true, opacity: 0.55 })
    );
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(x, 0.008, z);
    group.add(edge);
    // Repère lu depuis l'allée centrale ; sous une baie, il glisse vers sa face avant pour rester visible
    const towardAisle = cell.row <= 3 ? 1 : -1;
    const label = new THREE.Mesh(
      labelGeo,
      new THREE.MeshBasicMaterial({
        map: createTileCodeTexture(cell.code, cell.occupyingRack ? '#f8fafc' : zoneHex, maxAnisotropy),
        transparent: true,
        depthWrite: false,
      })
    );
    label.rotation.x = -Math.PI / 2;
    if (cell.occupyingRack) label.scale.setScalar(0.7);
    label.position.set(
      x,
      0.01,
      z + (cell.occupyingRack ? towardAisle * Math.max(0, cellD / 2 - (labelW * 0.7) / 4 - 0.02) : 0)
    );
    group.add(label);
  }
}

function createDatacenterTileTexture(maxAnisotropy: number): THREE.CanvasTexture {
  return cachedTexture(`tile-${maxAnisotropy}`, () => drawDatacenterTileTexture(maxAnisotropy));
}

function drawDatacenterTileTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 252, 252);

  ctx.fillStyle = '#334155';
  const corners = [
    [6, 6],
    [244, 6],
    [6, 244],
    [244, 244],
  ];
  corners.forEach(([cx, cy]) => {
    ctx.fillRect(cx - 3, cy - 3, 6, 6);
  });

  ctx.fillStyle = '#090d16';
  for (let gx = 32; gx <= 224; gx += 16) {
    for (let gy = 32; gy <= 224; gy += 16) {
      ctx.beginPath();
      ctx.arc(gx, gy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(14, 14);
  texture.anisotropy = maxAnisotropy;
  return texture;
}

export const ThreeSceneViewport: React.FC<ThreeSceneViewportProps> = ({
  site,
  selectedEntity,
  onSelectEntity,
  highlightedFiberIds,
  cameraPreset,
  cameraPresetNonce,
  explodedFactor,
  pulseSpeed,
  showPathways,
  showLabels3D,
  patchingDraftSource,
  onPortClickForPatching,
  isPatchingMode,
  rackFocusRequest,
  showLegend,
  onSetShowLegend,
  showUnderfloor,
  showCalepinage,
  showNavPanel,
  onSetShowNavPanel,
  highlightTrunks,
  glowEffects,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltip | null>(null);
  const [webglLost, setWebglLost] = useState(false);
  const [mouseLeftMode, setMouseLeftMode] = useState<'orbit' | 'pan'>('orbit');
  const [viewSide, setViewSide] = useState<'front' | 'rear'>('front');
  const pressedKeysRef = useRef<Set<string>>(new Set());
  // Dernier circuit affiché : un fondu accompagne le passage d'un scénario à l'autre
  const lastHighlightKeyRef = useRef<string | null>(null);

  const stateRef = useRef({
    site,
    selectedEntity,
    onSelectEntity,
    highlightedFiberIds,
    explodedFactor,
    pulseSpeed,
    showPathways,
    showLabels3D,
    patchingDraftSource,
    onPortClickForPatching,
    isPatchingMode,
    showUnderfloor,
    showCalepinage,
    glowEffects,
  });

  useEffect(() => {
    stateRef.current = {
      site,
      selectedEntity,
      onSelectEntity,
      highlightedFiberIds,
      explodedFactor,
      pulseSpeed,
      showPathways,
      showLabels3D,
      patchingDraftSource,
      onPortClickForPatching,
      isPatchingMode,
      showUnderfloor,
      showCalepinage,
      glowEffects,
    };
  }, [
    site,
    selectedEntity,
    onSelectEntity,
    highlightedFiberIds,
    explodedFactor,
    pulseSpeed,
    showPathways,
    showLabels3D,
    patchingDraftSource,
    onPortClickForPatching,
    isPatchingMode,
    showUnderfloor,
    showCalepinage,
    glowEffects,
  ]);

  const cameraGoalRef = useRef<{
    pos: THREE.Vector3;
    target: THREE.Vector3;
    active: boolean;
  }>({
    pos: new THREE.Vector3(0, 7.8, 13.5),
    target: new THREE.Vector3(0, 1.1, 0),
    active: false,
  });

  const sceneObjectsRef = useRef<{
    scene: THREE.Scene | null;
    dynamicRoot: THREE.Group | null;
    renderer: THREE.WebGLRenderer | null;
    camera: THREE.PerspectiveCamera | null;
    controls: OrbitControls | null;
    interactables: THREE.Object3D[];
    pulseRunners: PulseRunner[];
    routeGlowMaterials: THREE.MeshBasicMaterial[];
    routeBeacons: THREE.Object3D[];
    statusLeds: { material: THREE.MeshBasicMaterial; phase: number; speed: number }[];
    explodables: ExplodablePart[];
    pathwayGroup: THREE.Group | null;
    calepinageGroup: THREE.Group | null;
    labelsGroup: THREE.Group | null;
    groundObjects: THREE.Object3D[];
    currentExploded: number;
  }>({
    scene: null,
    dynamicRoot: null,
    renderer: null,
    camera: null,
    controls: null,
    interactables: [],
    pulseRunners: [],
    routeGlowMaterials: [],
    routeBeacons: [],
    statusLeds: [],
    explodables: [],
    pathwayGroup: null,
    calepinageGroup: null,
    labelsGroup: null,
    groundObjects: [],
    currentExploded: 0,
  });

  // Switch left-click between Orbit (Rotate) and Pan (Drag floor)
  useEffect(() => {
    const controls = sceneObjectsRef.current.controls;
    if (!controls) return;
    controls.mouseButtons.LEFT =
      mouseLeftMode === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  }, [mouseLeftMode]);

  // Helper to focus a specific rack on either its Baie Avant ('front') or Baie Arrière ('rear')
  const focusRackSide = (rk: Rack, side: 'front' | 'rear', insets: FocusInsets = {}) => {
    const goal = cameraGoalRef.current;
    const isFlipped = Math.abs(rk.rotationY) > 0.1;
    // Standard rack has Avant at +Z and Arrière at -Z
    const zOffset = (side === 'front' ? 2.6 : -2.6) * (isFlipped ? -1 : 1);
    const focusY = insets.focusY ?? 1.18;
    goal.pos.set(rk.position3D[0], focusY + 0.67, rk.position3D[2] + zOffset);
    goal.target.set(rk.position3D[0], focusY, rk.position3D[2]);
    // Panneaux par-dessus la scène : reculer pour que la baie tienne dans la hauteur restée
    // visible, puis décaler caméra et cible pour la placer au centre de cette partie
    const { camera, renderer } = sceneObjectsRef.current;
    const viewWidth = renderer?.domElement.clientWidth ?? 0;
    const viewHeight = renderer?.domElement.clientHeight ?? 0;
    if (camera && viewWidth > 0 && viewHeight > 0) {
      const fx = (insets.right ?? 0) < viewWidth * 0.6 ? (insets.right ?? 0) / viewWidth : 0;
      const fTop = (insets.top ?? 0) / viewHeight;
      const fBottom = (insets.bottom ?? 0) / viewHeight;
      const visibleHeight = 1 - fTop - fBottom;
      if (visibleHeight > 0.3 && (fx > 0 || fTop > 0 || fBottom > 0)) {
        // Reculer pour que la baie tienne, sauf si l'on vise un équipement : en reculant, la
        // caméra passerait derrière les baies voisines
        if (insets.focusY === undefined) goal.pos.sub(goal.target).multiplyScalar(1 / visibleHeight).add(goal.target);
        const forward = goal.target.clone().sub(goal.pos);
        const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * forward.length();
        const right = forward.clone().cross(camera.up).normalize();
        const up = right.clone().cross(forward).normalize();
        const shift = right
          .multiplyScalar(fx * halfHeight * camera.aspect)
          .addScaledVector(up, (fTop - fBottom) * halfHeight);
        goal.pos.add(shift);
        goal.target.add(shift);
      }
    }
    goal.active = true;
    setViewSide(side);
  };

  // Flip camera between Baie Avant (South/+Z) and Baie Arrière (North/-Z)
  const handleToggleFrontRearSide = (targetSide: 'front' | 'rear') => {
    setViewSide(targetSide);
    const goal = cameraGoalRef.current;
    const { camera, controls } = sceneObjectsRef.current;

    if (selectedEntity?.kind === 'rack') {
      const rk = site.racks.find((r) => r.id === selectedEntity.id);
      if (rk) {
        focusRackSide(rk, targetSide);
        return;
      }
    }

    if (camera && controls) {
      const curTarget = controls.target.clone();
      const distZ = Math.max(3.2, Math.abs(camera.position.z - curTarget.z));
      goal.target.copy(curTarget);
      goal.pos.set(
        camera.position.x,
        Math.max(2.1, camera.position.y),
        curTarget.z + (targetSide === 'front' ? distZ : -distZ)
      );
      goal.active = true;
    }
  };

  // Step-nudge camera from On-Screen 3D D-Pad
  const nudgeCamera3D = (dx: number, dy: number, dz: number, zoomFactor = 1) => {
    const { camera, controls } = sceneObjectsRef.current;
    if (!camera || !controls) return;
    const goal = cameraGoalRef.current;

    camera.getWorldDirection(_forwardVec);
    _forwardVec.y = 0;
    if (_forwardVec.lengthSq() < 0.001) _forwardVec.set(0, 0, -1);
    _forwardVec.normalize();
    _rightVec.crossVectors(_forwardVec, camera.up).normalize();

    _moveVec
      .set(0, 0, 0)
      .addScaledVector(_rightVec, dx)
      .addScaledVector(_forwardVec, -dz);
    _moveVec.y = dy;

    const currentPos = goal.active ? goal.pos : camera.position;
    const currentTarget = goal.active ? goal.target : controls.target;

    goal.pos.copy(currentPos).add(_moveVec);
    goal.target.copy(currentTarget).add(_moveVec);

    if (zoomFactor !== 1) {
      const offset = goal.pos.clone().sub(goal.target).multiplyScalar(zoomFactor);
      if (offset.length() >= 1.1 && offset.length() <= 30) {
        goal.pos.copy(goal.target).add(offset);
      }
    }

    goal.pos.y = Math.max(0.6, Math.min(24, goal.pos.y));
    goal.active = true;
  };

  useEffect(() => {
    if (!rackFocusRequest) return;
    const rk = site.racks.find((r) => r.id === rackFocusRequest.rackId);
    if (rk) {
      focusRackSide(rk, rackFocusRequest.side, rackFocusRequest.insets);
    }
  }, [rackFocusRequest, site.racks]);

  useEffect(() => {
    const goal = cameraGoalRef.current;
    const zSign = viewSide === 'rear' ? -1 : 1;
    if (cameraPreset === 'site_overview') {
      goal.pos.set(0, 7.8, 13.5 * zSign);
      goal.target.set(0, 1.1, 0);
    } else if (cameraPreset === 'room_operator') {
      goal.pos.set(-7.5, 4.0, 6.4 * zSign);
      goal.target.set(-7.5, 1.2, 0);
    } else if (cameraPreset === 'room_mmr') {
      goal.pos.set(0, 3.6, 5.4 * zSign);
      goal.target.set(0, 1.25, -0.4);
    } else if (cameraPreset === 'room_client') {
      goal.pos.set(7.5, 4.0, 6.4 * zSign);
      goal.target.set(7.5, 1.2, 0);
    } else if (cameraPreset === 'mmr_closeup') {
      goal.pos.set(0, 2.0, 2.7 * zSign);
      goal.target.set(0, 1.45, -0.64);
    }
    goal.active = true;
  }, [cameraPreset, cameraPresetNonce]);

  useEffect(() => {
    if (!selectedEntity) return;
    const goal = cameraGoalRef.current;
    if (selectedEntity.kind === 'rack') {
      const rk = site.racks.find((r) => r.id === selectedEntity.id);
      if (rk) {
        focusRackSide(rk, viewSide);
      }
    } else if (selectedEntity.kind === 'room') {
      const rm = site.rooms.find((r) => r.id === selectedEntity.id);
      if (rm) {
        const zSign = viewSide === 'rear' ? -1 : 1;
        goal.pos.set(rm.bounds.x, 4.6, rm.bounds.z + 6.8 * zSign);
        goal.target.set(rm.bounds.x, 1.2, rm.bounds.z);
        goal.active = true;
      }
    }
  }, [selectedEntity, site.racks, site.rooms]);

  // 1. Initialize WebGLRenderer & Scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const isHeadless =
      navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent);

    const scene = new THREE.Scene();
    scene.background = createSkyTexture();
    scene.fog = new THREE.FogExp2(0x040b1c, 0.02);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 150);
    camera.position.set(0, 7.8, 13.5);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isHeadless ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isHeadless;
    renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap a été retiré de three.js

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Halo lumineux (bloom) sur les seules couleurs « lumineuses » (> 1) : câbles en surbrillance,
    // impulsions, voyants, plafonniers. Calculé à mi-résolution pour rester léger.
    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(width / 2, height / 2), 0.6, 0.3, 1.05);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglLost(true);
    };
    const handleContextRestored = () => {
      setWebglLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    const hemiLight = new THREE.HemisphereLight(0xbae6fd, 0x0f172a, 0.85);
    hemiLight.position.set(0, 20, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.2);
    keyLight.position.set(12, 18, 14);
    keyLight.castShadow = !isHeadless;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 45;
    const d = 15;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x38bdf8, 0.9);
    fillLight.position.set(-14, 10, -10);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xf59e0b, 0.75);
    rimLight.position.set(0, 12, -16);
    scene.add(rimLight);

    const baseFloorGeo = new THREE.PlaneGeometry(60, 60);
    const baseFloorMat = new THREE.MeshStandardMaterial({
      map: createGroundGridTexture(renderer.capabilities.getMaxAnisotropy()),
      roughness: 0.85,
      metalness: 0.15,
    });
    const baseFloor = new THREE.Mesh(baseFloorGeo, baseFloorMat);
    baseFloor.rotation.x = -Math.PI / 2;
    baseFloor.position.y = -0.04;
    baseFloor.receiveShadow = true;
    scene.add(baseFloor);

    sceneObjectsRef.current.groundObjects = [baseFloor];

    const dynamicRoot = new THREE.Group();
    scene.add(dynamicRoot);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.screenSpacePanning = true;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controls.minDistance = 0.9;
    controls.maxDistance = 32;
    controls.zoomSpeed = 1.25;
    controls.panSpeed = 1.2;
    controls.target.set(0, 1.1, 0);

    const stopCameraGoal = () => {
      cameraGoalRef.current.active = false;
    };
    controls.addEventListener('start', stopCameraGoal);

    sceneObjectsRef.current.scene = scene;
    sceneObjectsRef.current.dynamicRoot = dynamicRoot;
    sceneObjectsRef.current.renderer = renderer;
    sceneObjectsRef.current.camera = camera;
    sceneObjectsRef.current.controls = controls;

    // Keyboard navigation listeners (ZQSD / WASD / Arrows)
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      // Ctrl+Z / Ctrl+Y (annuler, rétablir) : pas un déplacement ZQSD
      if (e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (
        [
          'arrowup',
          'arrowdown',
          'arrowleft',
          'arrowright',
          'z',
          'w',
          's',
          'q',
          'a',
          'd',
          'pageup',
          'pagedown',
        ].includes(k)
      ) {
        pressedKeysRef.current.add(k);
        cameraGoalRef.current.active = false;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      pressedKeysRef.current.delete(e.key.toLowerCase());
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };
    let lastHoverTime = 0;

    // Port visé : celui touché par le rayon, sinon (en brassage) le port le plus proche du point
    // touché sur la façade de l'équipement, pour qu'un clic un peu à côté ne rate pas sa cible.
    const SNAP_TO_PORT_M = 0.06;
    const pickTarget = (allHits: THREE.Intersection[]): THREE.Object3D => {
      // En brassage, on vise des ports : câbles, chemins de câbles et étiquettes qui passent
      // devant ne bloquent pas le clic
      const aimable = stateRef.current.isPatchingMode
        ? allHits.filter((h) => ['port', 'equipment'].includes(h.object.userData?.entityRef?.kind))
        : allHits;
      const hits = aimable.length > 0 ? aimable : allHits;
      const topDist = hits[0].distance;
      const portHit = hits.find(
        (h) => h.distance <= topDist + 0.14 && h.object.userData?.entityRef?.kind === 'port'
      );
      if (portHit) return portHit.object;
      const top = hits[0];
      const ref = top.object.userData?.entityRef as SelectedEntityRef | undefined;
      if (!stateRef.current.isPatchingMode || ref?.kind !== 'equipment') return top.object;
      let best: THREE.Object3D | null = null;
      let bestDist = SNAP_TO_PORT_M;
      const p = new THREE.Vector3();
      for (const obj of sceneObjectsRef.current.interactables) {
        const r = obj.userData?.entityRef as SelectedEntityRef | undefined;
        if (r?.kind !== 'port' || r.equipmentId !== ref.id) continue;
        const d = obj.getWorldPosition(p).distanceTo(top.point);
        if (d < bestDist) {
          bestDist = d;
          best = obj;
        }
      }
      return best ?? top.object;
    };

    const handlePointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const handlePointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverTime < 40) return;
      lastHoverTime = now;

      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(sceneObjectsRef.current.interactables, false);

      if (hits.length > 0) {
        const ud = pickTarget(hits).userData;
        renderer.domElement.style.cursor = 'pointer';
        setHoverTooltip({
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          badgeText: ud.badgeText || 'COMPOSANT OPTIQUE OS2',
          badgeColor: ud.badgeColor || '#38bdf8',
          title: ud.title || 'Composant Télécom',
          subtitle: ud.subtitle || '',
          meta: ud.meta || '',
          accentColor: ud.accentColor || '#f59e0b',
        });
      } else {
        renderer.domElement.style.cursor = stateRef.current.isPatchingMode ? 'crosshair' : 'grab';
        setHoverTooltip(null);
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (dist > 6) return;

      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(sceneObjectsRef.current.interactables, false);

      if (hits.length > 0) {
        const ud = pickTarget(hits).userData;
        if (ud.entityRef) {
          const ref = ud.entityRef as SelectedEntityRef;
          if (ref.kind === 'port' && ref.equipmentId) {
            stateRef.current.onPortClickForPatching(ref.equipmentId, ref.id);
          } else {
            stateRef.current.onSelectEntity(ref);
          }
        }
      }
    };

    // Double-Click anywhere on a 3D object to smoothly fly/focus the camera onto it
    const handleDoubleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(sceneObjectsRef.current.interactables, false);
      if (hits.length > 0) {
        const pt = hits[0].point;
        const goal = cameraGoalRef.current;
        const dir = camera.position.clone().sub(controls.target).normalize();
        const focusDist = Math.max(2.2, Math.min(4.2, camera.position.distanceTo(pt) * 0.65));
        goal.target.set(pt.x, Math.max(0.8, pt.y), pt.z);
        goal.pos.copy(goal.target).addScaledVector(dir, focusDist);
        goal.pos.y = Math.max(1.2, goal.pos.y);
        goal.active = true;
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    renderer.domElement.addEventListener('dblclick', handleDoubleClick);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer.setSize(w, h);
      bloomPass.resolution.set(w / 2, h / 2);
    };
    window.addEventListener('resize', handleResize);

    const clock = new THREE.Timer(); // THREE.Clock est déprécié
    let animFrameId = 0;

    const animate = () => {
      animFrameId = requestAnimationFrame(animate);
      clock.update();
      const delta = Math.min(clock.getDelta(), 0.1);
      const elapsed = clock.getElapsed();

      // Process smooth keyboard movement (ZQSD / WASD / Arrows)
      const keys = pressedKeysRef.current;
      if (keys.size > 0) {
        const moveSpeed = 6.5 * delta;
        camera.getWorldDirection(_forwardVec);
        _forwardVec.y = 0;
        if (_forwardVec.lengthSq() < 0.001) _forwardVec.set(0, 0, -1);
        _forwardVec.normalize();
        _rightVec.crossVectors(_forwardVec, camera.up).normalize();

        _moveVec.set(0, 0, 0);
        if (keys.has('z') || keys.has('w') || keys.has('arrowup')) {
          _moveVec.addScaledVector(_forwardVec, moveSpeed);
        }
        if (keys.has('s') || keys.has('arrowdown')) {
          _moveVec.addScaledVector(_forwardVec, -moveSpeed);
        }
        if (keys.has('q') || keys.has('a') || keys.has('arrowleft')) {
          _moveVec.addScaledVector(_rightVec, -moveSpeed);
        }
        if (keys.has('d') || keys.has('arrowright')) {
          _moveVec.addScaledVector(_rightVec, moveSpeed);
        }
        if (keys.has('pageup')) {
          _moveVec.y += moveSpeed * 0.7;
        }
        if (keys.has('pagedown')) {
          _moveVec.y -= moveSpeed * 0.7;
        }

        camera.position.add(_moveVec);
        controls.target.add(_moveVec);
        camera.position.y = Math.max(0.5, Math.min(25, camera.position.y));
      }

      const goal = cameraGoalRef.current;
      if (goal.active) {
        camera.position.x = THREE.MathUtils.damp(camera.position.x, goal.pos.x, 4.5, delta);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, goal.pos.y, 4.5, delta);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, goal.pos.z, 4.5, delta);

        controls.target.x = THREE.MathUtils.damp(controls.target.x, goal.target.x, 5.5, delta);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, goal.target.y, 5.5, delta);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, goal.target.z, 5.5, delta);

        if (
          camera.position.distanceToSquared(goal.pos) < 0.002 &&
          controls.target.distanceToSquared(goal.target) < 0.002
        ) {
          goal.active = false;
        }
      }

      controls.update();

      // Pas d'amorti : les fibres sont reconstruites à la valeur exacte du curseur,
      // les équipements doivent donc être au même endroit qu'elles.
      sceneObjectsRef.current.currentExploded = stateRef.current.explodedFactor;
      const curExp = sceneObjectsRef.current.currentExploded;
      const explodables = sceneObjectsRef.current.explodables;
      for (let i = 0; i < explodables.length; i++) {
        const item = explodables[i];
        item.object.position.y = item.baseY + item.explodeDeltaY * curExp;
      }

      if (sceneObjectsRef.current.pathwayGroup) {
        sceneObjectsRef.current.pathwayGroup.visible = stateRef.current.showPathways;
      }
      // Vue sous le faux plancher : le sol général masquerait les chemins sous plancher
      const groundVisible = !stateRef.current.showUnderfloor;
      for (const obj of sceneObjectsRef.current.groundObjects) obj.visible = groundVisible;
      if (sceneObjectsRef.current.labelsGroup) {
        sceneObjectsRef.current.labelsGroup.visible = stateRef.current.showLabels3D;
      }
      if (sceneObjectsRef.current.calepinageGroup) {
        sceneObjectsRef.current.calepinageGroup.visible = stateRef.current.showCalepinage;
      }

      const speed = stateRef.current.pulseSpeed;
      const runners = sceneObjectsRef.current.pulseRunners;
      for (let i = 0; i < runners.length; i++) {
        const runner = runners[i];
        if (speed <= 0.01) {
          runner.mesh.visible = false;
          continue;
        }
        runner.mesh.visible = true;
        const cycle = (elapsed * 0.55 * speed + runner.phase) % 1.0;
        const t = cycle < 0 ? cycle + 1.0 : cycle;
        runner.curve.getPointAt(t, _vec3A);
        runner.mesh.position.copy(_vec3A);
      }

      // Respiration lumineuse de la gaine de la route sélectionnée
      const glowFactor = 0.75 + 0.25 * Math.sin(elapsed * 3.2);
      const glowMats = sceneObjectsRef.current.routeGlowMaterials;
      for (let i = 0; i < glowMats.length; i++) {
        glowMats[i].opacity = glowMats[i].userData.baseOpacity * glowFactor;
      }
      // Voyants d'activité des équipements : clignotement irrégulier, comme sur une vraie baie
      const leds = sceneObjectsRef.current.statusLeds;
      for (let i = 0; i < leds.length; i++) {
        const led = leds[i];
        const wave = Math.sin(elapsed * led.speed + led.phase) + Math.sin(elapsed * led.speed * 2.3 + led.phase);
        led.material.opacity = wave > 0.4 ? 1 : 0.25;
      }
      const beacons = sceneObjectsRef.current.routeBeacons;
      const beaconScale = 1 + 0.35 * Math.sin(elapsed * 4);
      for (let i = 0; i < beacons.length; i++) {
        beacons[i].scale.setScalar(beaconScale);
      }

      if (stateRef.current.glowEffects && !isHeadless) composer.render();
      else renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animFrameId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('dblclick', handleDoubleClick);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      controls.dispose();
      composer.dispose();
      renderer.dispose();
    };
  }, []);

  // 2. Rebuild Dynamic 3D Telecom Infrastructure whenever `site` or selection changes
  useEffect(() => {
    const { scene, dynamicRoot, renderer, camera } = sceneObjectsRef.current;
    if (!scene || !dynamicRoot || !renderer || !camera) return;

    const highlightKey = `${highlightTrunks}|${highlightedFiberIds.join(',')}`;
    if (lastHighlightKeyRef.current !== null && lastHighlightKeyRef.current !== highlightKey) {
      renderer.domElement.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 450, easing: 'ease-out' });
    }
    lastHighlightKeyRef.current = highlightKey;
    // L'infobulle décrit l'ancienne scène (port libre devenu occupé…) : elle revient au prochain survol
    setHoverTooltip(null);

    while (dynamicRoot.children.length > 0) {
      const child = dynamicRoot.children[0];
      dynamicRoot.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          // Les textures (étiquettes dessinées sur canvas, dalles) ne sont pas libérées
          // par material.dispose() : sans cela, chaque reconstruction fuit de la mémoire GPU.
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => {
            const map = (m as THREE.MeshStandardMaterial).map;
            if (map && !map.userData.cached) map.dispose(); // les textures en cache sont réutilisées
            m.dispose();
          });
        }
      });
    }

    const interactables: THREE.Object3D[] = [];
    const pulseRunners: PulseRunner[] = [];
    const explodables: ExplodablePart[] = [];
    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    const tileTexture = createDatacenterTileTexture(maxAnisotropy);

    const highlightedSet = new Set(highlightTrunks ? [] : highlightedFiberIds);
    const statusLeds: { material: THREE.MeshBasicMaterial; phase: number; speed: number }[] = [];
    const ledGeo = new THREE.BoxGeometry(0.014, 0.014, 0.006);
    const hasActiveHighlight = highlightedSet.size > 0;

    const labelsGroup = new THREE.Group();
    dynamicRoot.add(labelsGroup);
    sceneObjectsRef.current.labelsGroup = labelsGroup;

    const pathwayGroup = new THREE.Group();
    dynamicRoot.add(pathwayGroup);
    sceneObjectsRef.current.pathwayGroup = pathwayGroup;

    // Calepinage : dalles repérées lettre + numéro, comme sur le plan des dalles
    const calepinageGroup = new THREE.Group();
    dynamicRoot.add(calepinageGroup);
    sceneObjectsRef.current.calepinageGroup = calepinageGroup;

    const portWorldPositions = new Map<
      string,
      {
        posFront: THREE.Vector3;
        posRear: THREE.Vector3;
        rackPos: THREE.Vector3;
        frontDir: number; // +1 : face avant vers +Z ; -1 : baie retournée

        rackWidth: number;
        rackDepth: number;
        rackId: string;
        roomId: string;
      }
    >();

    // =========================================================================
    // A. BUILD ROOMS (Salle Opérateur, Salle MMR, Salle Client)
    // =========================================================================
    site.rooms.forEach((room) => {
      const roomGroup = new THREE.Group();
      roomGroup.position.set(room.bounds.x, 0, room.bounds.z);
      dynamicRoot.add(roomGroup);

      const isSelected =
        selectedEntity?.kind === 'room' && selectedEntity.id === room.id;
      const roomColor = new THREE.Color(room.colorHex);

      const floorGeo = new THREE.BoxGeometry(room.bounds.width, 0.12, room.bounds.depth);
      const floorMat = new THREE.MeshStandardMaterial({
        map: tileTexture,
        color: isSelected ? 0x1e293b : 0x0f172a,
        roughness: 0.45,
        metalness: 0.3,
        // Vue sous le faux plancher : dalles presque transparentes
        transparent: showUnderfloor,
        opacity: showUnderfloor ? 0.14 : 1,
        depthWrite: !showUnderfloor,
      });
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.position.y = -0.06;
      floorMesh.receiveShadow = true;
      floorMesh.userData = {
        badgeText:
          room.type === 'mmr'
            ? 'ZONE ACCÈS EXCLUSIF HÉBERGEUR TIERS'
            : `SALLE TÉLÉCOM (${room.code})`,
        badgeColor: room.colorHex,
        title: room.name,
        subtitle: `${room.accessRestriction}`,
        meta: room.description,
        accentColor: room.colorHex,
        entityRef: { kind: 'room', id: room.id } as SelectedEntityRef,
      };
      roomGroup.add(floorMesh);
      // Dalles transparentes : elles ne doivent pas intercepter les clics sur les câbles dessous
      if (!showUnderfloor) interactables.push(floorMesh);

      addCalepinageTiles(
        calepinageGroup,
        buildRoomCalepinageMatrix(room, site.racks.filter((rk) => rk.roomId === room.id)),
        room.colorHex,
        maxAnisotropy
      );

      if (showUnderfloor) {
        // Dalle béton du plénum (faux plancher de floorElevationCm, 60 cm)
        const slab = new THREE.Mesh(
          new THREE.BoxGeometry(room.bounds.width, 0.04, room.bounds.depth),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.95 })
        );
        slab.position.y = -(room.floorElevationCm / 100) - 0.02;
        slab.receiveShadow = true;
        roomGroup.add(slab);
      }

      const borderGeo = new THREE.EdgesGeometry(
        new THREE.BoxGeometry(room.bounds.width + 0.04, 0.14, room.bounds.depth + 0.04)
      );
      const borderMat = new THREE.LineBasicMaterial({
        color: roomColor,
        transparent: true,
        opacity: isSelected ? 1.0 : 0.65,
      });
      const borderLines = new THREE.LineSegments(borderGeo, borderMat);
      borderLines.position.y = -0.05;
      roomGroup.add(borderLines);

      const pillarGeo = new THREE.CylinderGeometry(0.06, 0.08, 2.7, 16);
      const pillarMat = new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.25,
        metalness: 0.85,
      });
      const halfW = room.bounds.width / 2 - 0.1;
      const halfD = room.bounds.depth / 2 - 0.1;
      [
        [-halfW, -halfD],
        [halfW, -halfD],
        [-halfW, halfD],
        [halfW, halfD],
      ].forEach(([px, pz]) => {
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.position.set(px, 1.35, pz);
        pillar.castShadow = true;
        roomGroup.add(pillar);
      });

      // Calepinage 6x6 Floor Axis Strip (Colonnes A..F — 1 Dalle 60x60cm = 1 Baie)
      const colAxisTex = createLabelCanvasTexture(
        'Colonnes A   ·   B   ·   C   ·   D   ·   E   ·   F',
        `Dalles 60 × 60 cm · rangées 01 (nord) à 06 (sud)`,
        room.colorHex,
        maxAnisotropy,
        920,
        90
      );
      const colAxisGeo = new THREE.PlaneGeometry(room.bounds.width - 0.5, 0.42);
      const colAxisMat = new THREE.MeshBasicMaterial({
        map: colAxisTex,
        transparent: true,
        opacity: 0.4,
      });
      const colAxisMesh = new THREE.Mesh(colAxisGeo, colAxisMat);
      colAxisMesh.rotation.x = -Math.PI / 2;
      colAxisMesh.position.set(0, 0.006, halfD - 0.28);
      roomGroup.add(colAxisMesh);

      // Central Front Patching Aisle (Allée Centrale Baie Avant) floor strip indicator inside room
      const aisleLabel = room.type === 'mmr' ? 'Allée cross-connect' : 'Allée de brassage';
      const aisleStripTex = createLabelCanvasTexture(
        aisleLabel,
        'Faces avant des baies : ports et jarretières',
        '#f59e0b',
        maxAnisotropy,
        780,
        84
      );
      const aisleStripGeo = new THREE.PlaneGeometry(room.bounds.width - 0.8, 0.52);
      const aisleStripMat = new THREE.MeshBasicMaterial({
        map: aisleStripTex,
        transparent: true,
        opacity: 0.45,
      });
      const aisleStripMesh = new THREE.Mesh(aisleStripGeo, aisleStripMat);
      aisleStripMesh.rotation.x = -Math.PI / 2;
      aisleStripMesh.position.set(0, 0.005, 0.15);
      roomGroup.add(aisleStripMesh);

      const backGlassGeo = new THREE.BoxGeometry(room.bounds.width - 0.2, 2.5, 0.04);
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: roomColor,
        transparent: true,
        opacity: 0.12,
        roughness: 0.1,
        metalness: 0.1,
        clearcoat: 1.0,
        // Reflet atténué : sans cela il dépasse le seuil du halo et la vitre s'illumine
        envMapIntensity: 0.25,
        depthWrite: false,
      });
      const backGlass = new THREE.Mesh(backGlassGeo, glassMat);
      backGlass.position.set(0, 1.25, -halfD);
      backGlass.renderOrder = 2;
      roomGroup.add(backGlass);

      const bannerTitle =
        room.type === 'mmr' ? 'Salle MMR' : room.type === 'operator' ? 'Salle Opérateur' : 'Salle Client';
      const bannerSubtitle =
        room.type === 'mmr'
          ? 'Meet-Me Room · accès réservé à l’hébergeur'
          : room.type === 'operator'
          ? 'POP Opérateur · rocades 24FO vers la MMR'
          : 'Espace privatif · rocades 12FO vers la MMR';

      const bannerTex = createLabelCanvasTexture(
        bannerTitle,
        bannerSubtitle,
        room.colorHex,
        maxAnisotropy,
        720,
        140
      );
      const bannerGeo = new THREE.BoxGeometry(3.8, 0.58, 0.06);
      const bannerSideMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.4,
        metalness: 0.7,
      });
      const bannerFrontMat = new THREE.MeshBasicMaterial({ map: bannerTex });
      const bannerMesh = new THREE.Mesh(bannerGeo, [
        bannerSideMat,
        bannerSideMat,
        bannerSideMat,
        bannerSideMat,
        bannerFrontMat,
        bannerFrontMat,
      ]);
      bannerMesh.position.set(room.bounds.x, 3.15, room.bounds.z - halfD);
      bannerMesh.userData = floorMesh.userData;
      labelsGroup.add(bannerMesh);
      interactables.push(bannerMesh);
      explodables.push({
        object: bannerMesh,
        baseY: 3.15,
        explodeDeltaY: 0.85,
      });
    });

    // =========================================================================
    // B. BUILD RACKS (1:1 DALLE 60x60 CM) WITH BAIE AVANT & BAIE ARRIÈRE PLAQUES
    // =========================================================================
    site.racks.forEach((rack: Rack) => {
      const room = site.rooms.find((r) => r.id === rack.roomId);
      const rackGroup = new THREE.Group();
      rackGroup.position.set(rack.position3D[0], rack.position3D[1], rack.position3D[2]);
      rackGroup.rotation.y = rack.rotationY;
      dynamicRoot.add(rackGroup);
      const rackWorldPos = new THREE.Vector3(...rack.position3D);

      const isRackSelected =
        selectedEntity?.kind === 'rack' && selectedEntity.id === rack.id;

      // Visual 1:1 square proportion for 60x60cm Dalle
      const rw = Math.max(0.68, rack.widthM);
      const rd = Math.max(0.68, rack.depthM);
      const rh = rack.heightM;

      const shadowPlaneGeo = new THREE.PlaneGeometry(rw + 0.3, rd + 0.3);
      const shadowPlaneMat = new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
      });
      const shadowPlane = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
      shadowPlane.rotation.x = -Math.PI / 2;
      shadowPlane.position.y = 0.005;
      rackGroup.add(shadowPlane);

      // Exact 1-Tile 60x60cm Calepinage Floor Footprint Frame
      const footprintEdgeGeo = new THREE.EdgesGeometry(
        new THREE.BoxGeometry(rw + 0.12, 0.02, rd + 0.12)
      );
      const footprintEdgeMat = new THREE.LineBasicMaterial({
        color: isRackSelected ? 0xfacc15 : new THREE.Color(room?.colorHex || '#38bdf8'),
        transparent: true,
        opacity: isRackSelected ? 1.0 : 0.85,
      });
      const footprintEdge = new THREE.LineSegments(footprintEdgeGeo, footprintEdgeMat);
      footprintEdge.position.y = 0.012;
      rackGroup.add(footprintEdge);

      const plinthGeo = new THREE.BoxGeometry(rw, 0.08, rd);
      const frameMat = new THREE.MeshStandardMaterial({
        color: isRackSelected ? 0x334155 : 0x1e293b,
        roughness: 0.35,
        metalness: 0.82,
      });
      const plinthMesh = new THREE.Mesh(plinthGeo, frameMat);
      plinthMesh.position.y = 0.04;
      plinthMesh.castShadow = true;
      plinthMesh.receiveShadow = true;
      plinthMesh.userData = {
        badgeText: `BAIE ${rack.uTotal}U (${rack.code}) · ${rack.calepinage.tileRangeLabel.toUpperCase()}`,
        badgeColor: room?.colorHex || '#38bdf8',
        title: `${rack.name} (1 Baie = 1 Dalle 60×60 cm)`,
        subtitle: `▼ ${rack.calepinage.frontFaceLabel}`,
        meta: `▲ ${rack.calepinage.rearFaceLabel} · Double-cliquez pour zoomer`,
        accentColor: room?.colorHex || '#38bdf8',
        entityRef: { kind: 'rack', id: rack.id } as SelectedEntityRef,
      };
      rackGroup.add(plinthMesh);
      interactables.push(plinthMesh);

      // 1. FRONT FLOOR PLAQUE ("BAIE AVANT — JARRETIÈRES")
      const frontPlaqueTex = createLabelCanvasTexture(
        '▼ Face avant',
        'Ports et jarretières',
        '#f59e0b',
        maxAnisotropy,
        460,
        96
      );
      const frontPlaqueGeo = new THREE.PlaneGeometry(rw + 0.18, 0.24);
      const frontPlaqueMat = new THREE.MeshBasicMaterial({
        map: frontPlaqueTex,
      });
      const frontPlaqueMesh = new THREE.Mesh(frontPlaqueGeo, frontPlaqueMat);
      frontPlaqueMesh.rotation.x = -Math.PI / 2;
      frontPlaqueMesh.position.set(0, 0.011, rd / 2 + 0.2);
      frontPlaqueMesh.userData = plinthMesh.userData;
      rackGroup.add(frontPlaqueMesh);
      interactables.push(frontPlaqueMesh);

      // 2. REAR FLOOR PLAQUE ("BAIE ARRIÈRE — ARRIVÉE ROCADES 24FO/12FO")
      const rearPlaqueTex = createLabelCanvasTexture(
        '▲ Face arrière',
        'Arrivée des rocades',
        '#0284c7',
        maxAnisotropy,
        460,
        96
      );
      const rearPlaqueGeo = new THREE.PlaneGeometry(rw + 0.18, 0.24);
      const rearPlaqueMat = new THREE.MeshBasicMaterial({
        map: rearPlaqueTex,
      });
      const rearPlaqueMesh = new THREE.Mesh(rearPlaqueGeo, rearPlaqueMat);
      rearPlaqueMesh.rotation.x = -Math.PI / 2;
      rearPlaqueMesh.rotation.z = Math.PI;
      rearPlaqueMesh.position.set(0, 0.011, -rd / 2 - 0.2);
      rearPlaqueMesh.userData = plinthMesh.userData;
      rackGroup.add(rearPlaqueMesh);
      interactables.push(rearPlaqueMesh);

      const postGeo = new THREE.BoxGeometry(0.045, rh - 0.14, 0.045);
      const postOffsets = [
        [-rw / 2 + 0.03, -rd / 2 + 0.03],
        [rw / 2 - 0.03, -rd / 2 + 0.03],
        [-rw / 2 + 0.03, rd / 2 - 0.03],
        [rw / 2 - 0.03, rd / 2 - 0.03],
      ];
      postOffsets.forEach(([px, pz]) => {
        const post = new THREE.Mesh(postGeo, frameMat);
        post.position.set(px, rh / 2, pz);
        post.castShadow = true;
        post.userData = plinthMesh.userData;
        rackGroup.add(post);
        interactables.push(post);
      });

      const roofGeo = new THREE.BoxGeometry(rw, 0.06, rd);
      const roofMesh = new THREE.Mesh(roofGeo, frameMat);
      roofMesh.position.y = rh - 0.03;
      roofMesh.castShadow = true;
      roofMesh.userData = plinthMesh.userData;
      rackGroup.add(roofMesh);
      interactables.push(roofMesh);

      // Panneaux latéraux en verre fumé : la baie se lit comme une armoire, sans masquer les ports
      const sidePanelMat = new THREE.MeshStandardMaterial({
        color: 0x0b1220,
        roughness: 0.15,
        metalness: 0.6,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const sidePanelGeo = new THREE.PlaneGeometry(rd - 0.08, rh - 0.2);
      [-rw / 2 + 0.005, rw / 2 - 0.005].forEach((sx) => {
        const panel = new THREE.Mesh(sidePanelGeo, sidePanelMat);
        panel.rotation.y = Math.PI / 2;
        panel.position.set(sx, rh / 2, 0);
        panel.renderOrder = 1;
        rackGroup.add(panel);
      });
      const rackAccent = isRackSelected ? 0xfacc15 : new THREE.Color(room?.colorHex || '#38bdf8');
      const accentMat = new THREE.MeshBasicMaterial({ color: glowColor(rackAccent, 1.8), toneMapped: false });
      const accentBar = new THREE.Mesh(new THREE.BoxGeometry(rw - 0.02, 0.018, 0.012), accentMat);
      accentBar.position.set(0, rh - 0.075, rd / 2 + 0.002);
      rackGroup.add(accentBar);
      const baseAccent = new THREE.Mesh(new THREE.BoxGeometry(rw - 0.02, 0.012, 0.012), accentMat);
      baseAccent.position.set(0, 0.085, rd / 2 + 0.002);
      rackGroup.add(baseAccent);

      // Front yellow cable entry funnel (for intra-room Jarretières)
      const funnelGeo = new THREE.BoxGeometry(0.18, 0.16, 0.18);
      const funnelMat = new THREE.MeshStandardMaterial({
        color: 0xeab308,
        roughness: 0.3,
        metalness: 0.4,
      });
      const funnelMesh = new THREE.Mesh(funnelGeo, funnelMat);
      funnelMesh.position.set(rw / 2 - 0.08, rh + 0.08, rd / 4);
      rackGroup.add(funnelMesh);

      // Rear blue/slate gland entry on rack roof (for Multi-Fiber Trunk Cables 12FO/24FO)
      const rearGlandGeo = new THREE.CylinderGeometry(0.08, 0.09, 0.18, 16);
      const rearGlandMat = new THREE.MeshStandardMaterial({
        color: 0x0284c7,
        roughness: 0.3,
        metalness: 0.7,
      });
      const rearGland = new THREE.Mesh(rearGlandGeo, rearGlandMat);
      rearGland.position.set(0, rh + 0.09, -rd / 2 + 0.14);
      rackGroup.add(rearGland);

      const goulotteGeo = new THREE.BoxGeometry(0.07, rh - 0.16, 0.12);
      const goulotteMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.6,
        metalness: 0.5,
      });
      [-rw / 2 - 0.04, rw / 2 + 0.04].forEach((gx) => {
        const goulotte = new THREE.Mesh(goulotteGeo, goulotteMat);
        goulotte.position.set(gx, rh / 2, rd / 2 - 0.08);
        rackGroup.add(goulotte);
      });

      const rackLabelTex = createLabelCanvasTexture(
        rack.code,
        `Dalle ${rack.calepinage.tileColumn}-${String(rack.calepinage.tileRow).padStart(2, '0')}`,
        room?.colorHex || '#38bdf8',
        maxAnisotropy,
        460,
        104
      );
      const rackSignGeo = new THREE.PlaneGeometry(rw * 0.98, 0.25);
      const rackSignMat = new THREE.MeshBasicMaterial({
        map: rackLabelTex,
        side: THREE.DoubleSide,
      });
      const rackSign = new THREE.Mesh(rackSignGeo, rackSignMat);
      rackSign.position.set(0, rh + 0.25, rd / 2);
      rackSign.userData = plinthMesh.userData;
      rackGroup.add(rackSign);
      interactables.push(rackSign);

      // Equipments & Tiroirs Optiques inside this Rack
      const rackEquipments = site.equipments.filter((eq) => eq.rackId === rack.id);

      rackEquipments.forEach((eq: Equipment) => {
        const eqGroup = new THREE.Group();
        const uUnitHeightM = (rh - 0.26) / rack.uTotal;
        const eqHeightM = Math.max(0.085, eq.uHeight * uUnitHeightM * 0.92);
        const baseY = 0.12 + (eq.uPosition - 1) * uUnitHeightM;

        eqGroup.position.set(0, baseY, 0);
        rackGroup.add(eqGroup);

        const eqExplodeDeltaY = (eq.uPosition / 42) * 0.35;
        const eqExplodeY = eqExplodeDeltaY * explodedFactor;
        explodables.push({
          object: eqGroup,
          baseY,
          explodeDeltaY: eqExplodeDeltaY,
        });

        const isEqSelected =
          selectedEntity?.kind === 'equipment' && selectedEntity.id === eq.id;

        const chassisW = rw - 0.09;
        const chassisD = rd - 0.12;
        const chassisGeo = new THREE.BoxGeometry(chassisW, eqHeightM, chassisD);
        const chassisMat = new THREE.MeshStandardMaterial({
          color: isEqSelected ? 0x38bdf8 : new THREE.Color(eq.colorHex),
          roughness: 0.28,
          metalness: 0.78,
        });
        const chassisMesh = new THREE.Mesh(chassisGeo, chassisMat);
        chassisMesh.castShadow = true;
        chassisMesh.receiveShadow = true;
        chassisMesh.userData = {
          badgeText:
            eq.category === 'patch_panel'
              ? `TIROIR OPTIQUE ${eq.trunkCapacity || 'OS2'}`
              : 'ÉQUIPEMENT ACTIF MONOMODE OS2',
          badgeColor: eq.category === 'patch_panel' ? '#0284c7' : '#10b981',
          title: `${eq.name}`,
          subtitle: `Code: ${eq.code} · Position U${eq.uPosition} (${eq.uHeight}U) · 100% OS2 Monomode`,
          meta:
            eq.category === 'patch_panel'
              ? `Face Arrière : Câble Rocade ${eq.trunkCapacity || 'Multi-FO'} (Hébergeur) · Face Avant : Ports Jarretières`
              : `${eq.manufacturer} ${eq.model} · Raccordé par Jarretière Optique OS2`,
          accentColor: eq.category === 'patch_panel' ? '#f59e0b' : '#10b981',
          entityRef: { kind: 'equipment', id: eq.id } as SelectedEntityRef,
        };
        eqGroup.add(chassisMesh);
        interactables.push(chassisMesh);

        // If this is a Patch Panel (Tiroir Optique 24FO / 12FO), add a Rear Breakout Box (Boîtier d'épanouissement arrière pour Câble Rocade)
        if (eq.category === 'patch_panel') {
          const rearBreakoutGeo = new THREE.BoxGeometry(0.18, eqHeightM * 0.85, 0.1);
          // Couleur de la rocade raccordée à l'arrière (bleu opérateur / vert client)
          const rearTrunk = site.fibers.find(
            (f) =>
              f.kind === 'trunk_cable' &&
              (f.sourceEquipmentId === eq.id || f.targetEquipmentId === eq.id)
          );
          const rearBreakoutMat = new THREE.MeshStandardMaterial({
            color: new THREE.Color(rearTrunk?.JacketColorHex ?? '#0284c7'),
            roughness: 0.35,
            metalness: 0.7,
          });
          const rearBreakout = new THREE.Mesh(rearBreakoutGeo, rearBreakoutMat);
          rearBreakout.position.set(0, 0, -chassisD / 2 - 0.05);
          rearBreakout.userData = chassisMesh.userData;
          eqGroup.add(rearBreakout);
        }

        // Front Faceplate Bezel
        const bezelGeo = new THREE.BoxGeometry(chassisW + 0.02, eqHeightM * 0.92, 0.025);
        const bezelMat = new THREE.MeshStandardMaterial({
          color: eq.category === 'patch_panel' ? 0x090d16 : 0x0f172a,
          roughness: 0.4,
          metalness: 0.65,
        });
        const bezelMesh = new THREE.Mesh(bezelGeo, bezelMat);
        bezelMesh.position.z = chassisD / 2 + 0.01;
        bezelMesh.userData = chassisMesh.userData;
        eqGroup.add(bezelMesh);
        interactables.push(bezelMesh);

        // Voyants en façade des équipements actifs : alimentation fixe, activité qui clignote
        if (eq.category !== 'patch_panel') {
          [0x22c55e, 0x22c55e, 0x38bdf8].forEach((ledHex, li) => {
            const ledMat = new THREE.MeshBasicMaterial({ color: glowColor(ledHex, 4), transparent: true, toneMapped: false });
            const led = new THREE.Mesh(ledGeo, ledMat);
            led.position.set(-chassisW / 2 + 0.03 + li * 0.024, eqHeightM * 0.3, chassisD / 2 + 0.025);
            eqGroup.add(led);
            if (li > 0) statusLeds.push({ material: ledMat, phase: li * 1.7 + eq.uPosition, speed: 3 + li * 1.3 });
          });
        }

        // Individual 3D Optical Ports along the Front Faceplate (Enlarged for easy 3D picking)
        // Au-delà de 12 ports (tiroir 48FO, 72FO), la façade passe sur plusieurs rangées de 12
        const PORTS_PER_ROW = 12;
        const portCount = eq.ports.length;
        const portRows = Math.max(1, Math.ceil(portCount / PORTS_PER_ROW));
        const portsInRow = Math.min(portCount, PORTS_PER_ROW);
        const rowPitch = (eqHeightM * 0.8) / portRows;
        const portSpanW = chassisW * 0.85;
        const portGeo = new THREE.BoxGeometry(
          isPatchingMode ? 0.048 : 0.042,
          Math.min(isPatchingMode ? 0.048 : 0.04, eqHeightM * 0.65, rowPitch * 0.85),
          isPatchingMode ? 0.062 : 0.048
        );

        eq.ports.forEach((port: Port, pIdx: number) => {
          const col = pIdx % PORTS_PER_ROW;
          const row = Math.floor(pIdx / PORTS_PER_ROW);
          const px =
            portsInRow > 1
              ? -portSpanW / 2 + (col / (portsInRow - 1)) * portSpanW
              : 0;
          const py = -eqHeightM * 0.06 + ((portRows - 1) / 2 - row) * rowPitch;
          const pzFront = chassisD / 2 + (isPatchingMode ? 0.04 : 0.032);
          const pzRear = -chassisD / 2 - 0.08;

          const isPartOfHighlightedChain =
            (port.connectedFiberId && highlightedSet.has(port.connectedFiberId)) ||
            (port.rearConnectedFiberId && highlightedSet.has(port.rearConnectedFiberId));
          const isPatchDraftSource =
            patchingDraftSource?.equipmentId === eq.id &&
            patchingDraftSource?.portId === port.id;
          const isPortSelected =
            selectedEntity?.kind === 'port' && selectedEntity.id === port.id;

          const connectedFib = port.connectedFiberId
            ? site.fibers.find((f) => f.id === port.connectedFiberId)
            : undefined;

          // En brassage, chaque port dit s'il peut être cliqué maintenant (départ, puis arrivée)
          // et sinon pourquoi : vert = possible, gris = refusé, avec la raison dans l'infobulle.
          const portRef = { equipmentId: eq.id, portId: port.id };
          const patchCheck: PatchCheck | null =
            !isPatchingMode || isPatchDraftSource
              ? null
              : patchingDraftSource
              ? checkPatch(site, patchingDraftSource, portRef)
              : checkPatchSource(site, portRef);

          let portHex = 0x64748b;
          let emissiveHex = 0x000000;
          let emissiveInt = 0;

          if (patchCheck) {
            if (patchCheck.ok) {
              portHex = patchingDraftSource ? 0x22c55e : 0x38bdf8;
              emissiveHex = portHex;
              emissiveInt = 0.55;
            } else {
              portHex = port.status === 'fault' ? 0x7f1d1d : 0x1e293b;
            }
          } else if (isPatchDraftSource || isPortSelected) {
            portHex = 0xf43f5e; // Rose/Magenta: Selected Source Port
            emissiveHex = 0xf43f5e;
            emissiveInt = 0.85;
          } else if (port.status === 'connected') {
            portHex = isPartOfHighlightedChain
              ? 0xf59e0b
              : port.connector.includes('APC')
              ? 0x10b981
              : 0x3b82f6;
            emissiveHex = isPartOfHighlightedChain ? 0xf59e0b : 0x000000;
            emissiveInt = isPartOfHighlightedChain ? 0.65 : 0;
          } else if (port.status === 'fault') {
            portHex = 0xb91c1c;
          }

          const portMat = new THREE.MeshStandardMaterial({
            color: portHex,
            emissive: emissiveHex,
            emissiveIntensity: emissiveInt,
            roughness: 0.22,
            metalness: 0.45,
          });

          const portMesh = new THREE.Mesh(portGeo, portMat);
          portMesh.position.set(px, py, pzFront);
          const rearFib = port.rearConnectedFiberId
            ? site.fibers.find((f) => f.id === port.rearConnectedFiberId)
            : undefined;
          const usage = [
            connectedFib ? `devant : ${connectedFib.code}` : null,
            rearFib ? `derrière : ${rearFib.code}` : null,
          ].filter(Boolean);
          const rocade =
            eq.category === 'patch_panel' ? rocadePortState(site, { equipmentId: eq.id, portId: port.id }) : null;
          const tip = isPatchDraftSource
            ? {
                badge: 'PORT DE DÉPART',
                color: '#f43f5e',
                meta: 'Cliquez sur un port vert pour le relier, ou de nouveau ici pour annuler le départ.',
              }
            : patchCheck && !patchCheck.ok
            ? { badge: 'BRANCHEMENT IMPOSSIBLE', color: '#f43f5e', meta: patchCheck.reason }
            : patchCheck && patchingDraftSource
            ? {
                badge: `ARRIVÉE POSSIBLE · ${PATCH_KIND_LABELS[patchCheck.kind].toUpperCase()}`,
                color: '#22c55e',
                meta: `Cliquez pour poser une ${PATCH_KIND_LABELS[patchCheck.kind]} depuis le port de départ.`,
              }
            : patchCheck
            ? { badge: 'DÉPART POSSIBLE', color: '#38bdf8', meta: 'Cliquez pour choisir ce port comme départ.' }
            : port.status !== 'fault' && rocade && rocade.state !== 'idle'
            ? rocade.state === 'complete'
              ? {
                  badge: 'ROUTE OPTIQUE COMPLÈTE',
                  color: '#22c55e',
                  meta: `Jarretière des deux côtés de la rocade, jusqu'à ${rocade.peer.eq.code} ${rocade.peer.port.label}. Cliquez pour ouvrir la fiche du port.`,
                }
              : {
                  badge: 'ROCADE À MOITIÉ BRANCHÉE',
                  color: '#f59e0b',
                  meta: `Jarretière d'un seul côté : ${
                    port.connectedFiberId ? `l'autre bout (${rocade.peer.eq.code} ${rocade.peer.port.label}) attend la sienne` : `branchée de l'autre côté, sur ${rocade.peer.eq.code} ${rocade.peer.port.label}`
                  }. Cliquez pour ouvrir la fiche du port.`,
                }
            : {
                badge: port.status === 'fault' ? 'PORT EN DÉFAUT' : usage.length ? 'PORT OCCUPÉ' : 'PORT LIBRE',
                color: port.status === 'fault' ? '#f43f5e' : usage.length ? '#f59e0b' : '#94a3b8',
                meta: 'Cliquez pour ouvrir la fiche du port : brancher, débrancher, tracer la liaison.',
              };
          portMesh.userData = {
            badgeText: `${tip.badge} · ${port.connector}`,
            badgeColor: tip.color,
            title: `${rack.code} · ${eq.code} · ${port.label}`,
            subtitle: usage.length ? `Relié ${usage.join(' · ')}` : 'Aucun câble branché',
            meta: tip.meta,
            accentColor: tip.color,
            entityRef: {
              kind: 'port',
              id: port.id,
              equipmentId: eq.id,
            } as SelectedEntityRef,
          };

          eqGroup.add(portMesh);
          interactables.push(portMesh);

          // If this port is the active Patching Source (Extrémité A), render a glowing beacon ring in 3D
          if (isPatchDraftSource) {
            const ringMarkerGeo = new THREE.RingGeometry(0.035, 0.052, 20);
            const ringMarkerMat = new THREE.MeshBasicMaterial({
              color: 0xf43f5e,
              side: THREE.DoubleSide,
            });
            const ringMarker = new THREE.Mesh(ringMarkerGeo, ringMarkerMat);
            ringMarker.position.set(px, py, pzFront + 0.036);
            eqGroup.add(ringMarker);
          }

          // Positions monde : tiennent compte de la rotation de la baie (orientation inversée)
          // et de la vue éclatée, pour que les fibres restent accrochées aux ports.
          const eqY = baseY + eqExplodeY;
          const worldPosFront = new THREE.Vector3(px, eqY + py, pzFront)
            .applyAxisAngle(_yAxis, rack.rotationY)
            .add(rackWorldPos);
          const worldPosRear = new THREE.Vector3(px * 0.25, eqY + py, pzRear)
            .applyAxisAngle(_yAxis, rack.rotationY)
            .add(rackWorldPos);

          // Clé équipement + port : deux équipements peuvent porter des ports de même id
          portWorldPositions.set(`${eq.id}/${port.id}`, {
            posFront: worldPosFront,
            posRear: worldPosRear,
            rackPos: rackWorldPos,
            frontDir: Math.cos(rack.rotationY),
            rackWidth: rw,
            rackDepth: rd,
            rackId: rack.id,
            roomId: rack.roomId,
          });
        });
      });

      // Obturateurs sur les U libres (face avant), comme dans une vraie baie.
      // En vue éclatée, les équipements montent : on les retire pour ne pas les chevaucher.
      if (explodedFactor === 0) {
        const uUnit = (rh - 0.26) / rack.uTotal;
        const used = new Set<number>();
        rackEquipments.forEach((eq) => {
          for (let u = eq.uPosition; u < eq.uPosition + eq.uHeight; u++) used.add(u);
        });
        const blankMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.6, metalness: 0.5 });
        let runStart = 0;
        for (let u = 1; u <= rack.uTotal + 1; u++) {
          const free = u <= rack.uTotal && !used.has(u);
          if (free && runStart === 0) runStart = u;
          if (!free && runStart !== 0) {
            const count = u - runStart;
            const blank = new THREE.Mesh(
              new THREE.BoxGeometry(rw - 0.09, count * uUnit - 0.004, 0.008),
              blankMat
            );
            blank.position.set(0, 0.12 + (runStart - 1) * uUnit + (count * uUnit) / 2, (rd - 0.12) / 2 + 0.004);
            blank.userData = plinthMesh.userData;
            rackGroup.add(blank);
            runStart = 0;
          }
        }
      }
    });

    // =========================================================================
    // C. BUILD OVERHEAD CABLE PATHWAYS (Chemins de câblage FiberRunner)
    // =========================================================================
    site.pathways.forEach((pathway) => {
      if (pathway.waypoints.length < 2) return;
      const pwSubGroup = new THREE.Group();
      pathwayGroup.add(pwSubGroup);

      const isPwSelected =
        selectedEntity?.kind === 'pathway' && selectedEntity.id === pathway.id;
      const pwColor = new THREE.Color(pathway.colorHex);

      const trayMat = new THREE.MeshPhysicalMaterial({
        color: isPwSelected ? 0xfef08a : pwColor,
        roughness: 0.3,
        metalness: 0.2,
        clearcoat: 0.6,
        transparent: true,
        // Atténués quand une route est mise en évidence, pour qu'elle ressorte
        opacity: hasActiveHighlight && !isPwSelected ? 0.3 : 0.72,
        depthWrite: !hasActiveHighlight,
      });

      for (let i = 0; i < pathway.waypoints.length - 1; i++) {
        const pA = new THREE.Vector3(...pathway.waypoints[i]);
        const pB = new THREE.Vector3(...pathway.waypoints[i + 1]);
        const segLen = pA.distanceTo(pB);
        const mid = pA.clone().add(pB).multiplyScalar(0.5);

        const segGroup = new THREE.Group();
        segGroup.position.copy(mid);
        segGroup.lookAt(pB);

        const wM = pathway.widthCm / 100;
        const hM = pathway.heightCm / 100;

        const bottomGeo = new THREE.BoxGeometry(wM, 0.02, segLen + wM * 0.4);
        const bottomMesh = new THREE.Mesh(bottomGeo, trayMat);
        bottomMesh.userData = {
          badgeText: 'CHEMIN DE CÂBLAGE OPTIQUE',
          badgeColor: pathway.colorHex,
          title: pathway.name,
          subtitle: `Code: ${pathway.code} · Goulotte ${pathway.widthCm}x${pathway.heightCm} cm`,
          meta: pathway.customAttributes[0]?.value || `Capacité: ${pathway.capacityFibers} fibres`,
          accentColor: pathway.colorHex,
          entityRef: { kind: 'pathway', id: pathway.id } as SelectedEntityRef,
        };
        segGroup.add(bottomMesh);
        interactables.push(bottomMesh);

        const wallGeo = new THREE.BoxGeometry(0.02, hM, segLen + wM * 0.4);
        [-wM / 2 + 0.01, wM / 2 - 0.01].forEach((wx) => {
          const wall = new THREE.Mesh(wallGeo, trayMat);
          wall.position.set(wx, hM / 2, 0);
          wall.userData = bottomMesh.userData;
          segGroup.add(wall);
        });

        pwSubGroup.add(segGroup);
      }

      explodables.push({
        object: pwSubGroup,
        baseY: 0,
        // Les chemins sous plancher restent sous les dalles en vue éclatée
        explodeDeltaY: isUnderfloorPathway(pathway) ? 0 : 0.65,
      });
    });

    // =========================================================================
    // D. BUILD DYNAMIC 3D CÂBLES ROCADES (24FO / 12FO) VS JARRETIÈRES (1FO / 2FO)
    // =========================================================================
    const pulseSphereGeo = new THREE.SphereGeometry(0.035, 12, 12);
    const renderedTrunkBadges = new Set<string>();

    const pathwayExplodeY = 0.65 * explodedFactor;
    const routeGlowMaterials: THREE.MeshBasicMaterial[] = [];

    // Routage par les chemins de câbles : chemins (décalés en vue éclatée pour les aériens)
    // et voie de chaque câble dans chaque chemin, pour les ranger côte à côte.
    const routedPathways = new Map(
      site.pathways.map((pw) => [
        pw.id,
        isUnderfloorPathway(pw) || pathwayExplodeY === 0
          ? pw
          : {
              ...pw,
              waypoints: pw.waypoints.map(
                ([x, y, z]) => [x, y + pathwayExplodeY, z] as [number, number, number]
              ),
            },
      ])
    );
    const rackOfEquipment = new Map(site.equipments.map((eq) => [eq.id, eq.rackId]));
    const fibersByPathway = new Map<string, string[]>();
    // Les brins d'une même rocade (un enregistrement par port utilisé) forment un seul câble :
    // ils partagent la même file dans le chemin de câbles au lieu de s'aligner côte à côte.
    const laneKey = (f: FiberConnection) =>
      f.kind === 'trunk_cable' ? `trunk:${[f.sourceEquipmentId, f.targetEquipmentId].sort().join('|')}` : f.id;
    site.fibers.forEach((f) => {
      // Une jarretière dans une même baie reste dans la goulotte de la baie
      if (rackOfEquipment.get(f.sourceEquipmentId) === rackOfEquipment.get(f.targetEquipmentId)) return;
      f.pathwayIds.forEach((pid) => {
        const users = fibersByPathway.get(pid) ?? [];
        if (!users.includes(laneKey(f))) fibersByPathway.set(pid, [...users, laneKey(f)]);
      });
    });
    const cableRadius = (f: FiberConnection) => (f.kind === 'trunk_cable' ? 0.045 : 0.03);
    const lanesFor = (f: FiberConnection) => {
      const lanes = new Map<string, TrayLane>();
      f.pathwayIds.forEach((pid) => {
        const users = fibersByPathway.get(pid) ?? [];
        const pw = routedPathways.get(pid);
        if (!pw) return;
        lanes.set(pid, {
          lateral: laneForIndex(users.indexOf(laneKey(f)), users.length, pw.widthCm / 100, cableRadius(f)),
          lift: 0,
        });
      });
      return lanes;
    };
    const toVec = (v: THREE.Vector3): Vec3 => [v.x, v.y, v.z];
    const routeBeacons: THREE.Object3D[] = [];

    site.fibers.forEach((fiber: FiberConnection, fibIdx: number) => {
      const srcInfo = portWorldPositions.get(`${fiber.sourceEquipmentId}/${fiber.sourcePortId}`);
      const dstInfo = portWorldPositions.get(`${fiber.targetEquipmentId}/${fiber.targetPortId}`);
      if (!srcInfo || !dstInfo) return;

      const isTrunkCable = fiber.kind === 'trunk_cable';
      // Mode « Rocades en surbrillance » : il remplace la mise en évidence du circuit.
      // Toutes les rocades ressortent, les jarretières s'estompent.
      const trunkFocus = highlightTrunks && isTrunkCable;
      // Pendant un brassage, le circuit affiché n'est plus mis en valeur : halo, gaine lumineuse
      // et impulsions cachaient les ports à viser
      const isHighlighted = !highlightTrunks && !isPatchingMode && highlightedSet.has(fiber.id);
      const isSelected =
        selectedEntity?.kind === 'fiber' && selectedEntity.id === fiber.id;
      const dimmed = highlightTrunks
        ? !isTrunkCable && !isSelected
        : hasActiveHighlight && !isHighlighted && !isSelected;
      const emphasized = isHighlighted || isSelected || trunkFocus;
      const isBiFibre = fiber.polarity === 'Bi-Fibre (2FO Duplex)';

      const curvePoints: THREE.Vector3[] = [];

      // Trajet par les chemins de câbles de la fibre (aériens ou sous faux plancher) :
      // la rocade sort par l'arrière de la baie, la jarretière par l'avant.
      const pathwayChain =
        srcInfo.rackId !== dstInfo.rackId && fiber.pathwayIds.length > 0
          ? (() => {
              const exitOf = (info: typeof srcInfo, port: THREE.Vector3): Vec3 => {
                const side = isTrunkCable ? -1 : 1;
                return [port.x, 0, info.rackPos.z + side * info.frontDir * (info.rackDepth / 2 + 0.12)];
              };
              const portA = isTrunkCable ? srcInfo.posRear : srcInfo.posFront;
              const portB = isTrunkCable ? dstInfo.posRear : dstInfo.posFront;
              const candidates = fiber.pathwayIds
                .map((pid) => routedPathways.get(pid))
                .filter((pw): pw is NonNullable<typeof pw> => pw !== undefined);
              const exitA = exitOf(srcInfo, portA);
              const exitB = exitOf(dstInfo, portB);
              const chain = findPathwayChain(candidates, exitA, exitB);
              return chain
                ? routeCable(
                    { port: toVec(portA), exit: exitA },
                    { port: toVec(portB), exit: exitB },
                    chain,
                    lanesFor(fiber),
                    cableRadius(fiber)
                  )
                : null;
            })()
          : null;

      if (pathwayChain) {
        pathwayChain.points.forEach(([x, y, z]) => curvePoints.push(new THREE.Vector3(x, y, z)));
      } else if (isTrunkCable) {
        // =====================================================================
        // CÂBLE FIBRE OPTIQUE ROCADE (6FO, 12FO, 24FO, 48FO) — INTER-SALLES
        // Part de l'ARRIÈRE du tiroir optique (Baie Opérateur ou Baie Client) et va
        // vers l'ARRIÈRE du tiroir en Salle MMR via le chemin de câbles haut.
        // =====================================================================
        const pStart = srcInfo.posRear.clone();
        const pEnd = dstInfo.posRear.clone();
        const trunkTrayY = 2.52 + pathwayExplodeY;
        const zSpine = -0.18;
        // Côté arrière de chaque baie (inversé si la baie est retournée)
        const srcRearZ = srcInfo.rackPos.z - srcInfo.frontDir * (srcInfo.rackDepth / 2 + 0.14);
        const dstRearZ = dstInfo.rackPos.z - dstInfo.frontDir * (dstInfo.rackDepth / 2 + 0.14);

        curvePoints.push(
          pStart,
          new THREE.Vector3(pStart.x, pStart.y, srcRearZ),
          new THREE.Vector3(srcInfo.rackPos.x, 2.28 + pathwayExplodeY, srcRearZ),
          new THREE.Vector3(srcInfo.rackPos.x, trunkTrayY, zSpine),
          new THREE.Vector3((srcInfo.rackPos.x + dstInfo.rackPos.x) / 2, trunkTrayY, zSpine),
          new THREE.Vector3(dstInfo.rackPos.x, trunkTrayY, zSpine),
          new THREE.Vector3(dstInfo.rackPos.x, 2.28 + pathwayExplodeY, dstRearZ),
          new THREE.Vector3(pEnd.x, pEnd.y, dstRearZ),
          pEnd
        );
      } else {
        // =====================================================================
        // JARRETIÈRE OPTIQUE SOUPLE (Intra-salle ou Cross-Connect MMR)
        // Branchée en FACE AVANT des équipements/tiroirs dans la même salle
        // =====================================================================
        const pStart = srcInfo.posFront.clone();
        const pEnd = dstInfo.posFront.clone();
        const laneOffset = ((fibIdx % 5) - 2) * 0.025;
        const sDir = srcInfo.frontDir;
        const dDir = dstInfo.frontDir;

        curvePoints.push(pStart);
        curvePoints.push(pStart.clone().add(new THREE.Vector3(0, 0, 0.11 * sDir)));

        if (srcInfo.rackId === dstInfo.rackId) {
          // Jarretière dans la même baie (ex: Routeur opérateur -> Tiroir opérateur 24FO, ou Tiroir Client 12FO -> Routeur Client)
          const goulotteX = srcInfo.rackPos.x + srcInfo.rackWidth / 2 + 0.05;
          curvePoints.push(
            new THREE.Vector3(goulotteX, pStart.y, pStart.z + 0.13 * sDir),
            new THREE.Vector3(
              goulotteX + 0.04,
              (pStart.y + pEnd.y) / 2,
              srcInfo.rackPos.z + sDir * (srcInfo.rackDepth / 2 + 0.1)
            ),
            new THREE.Vector3(goulotteX, pEnd.y, pEnd.z + 0.13 * sDir)
          );
        } else {
          // Jarretière entre 2 baies de la MÊME SALLE (ex: Cross-Connect MMR entre Baie MMR-OP et Baie MMR-CLI)
          const goulotteXA = srcInfo.rackPos.x + srcInfo.rackWidth / 2 + 0.04;
          const goulotteXB = dstInfo.rackPos.x - dstInfo.rackWidth / 2 - 0.04;
          const trayY = 2.42 + laneOffset * 0.5 + pathwayExplodeY;

          curvePoints.push(
            new THREE.Vector3(goulotteXA, pStart.y, pStart.z + 0.12 * sDir),
            new THREE.Vector3(goulotteXA, 2.22 + pathwayExplodeY, srcInfo.rackPos.z + 0.25 * sDir),
            new THREE.Vector3(srcInfo.rackPos.x, trayY, 0.05 + laneOffset),
            new THREE.Vector3((srcInfo.rackPos.x + dstInfo.rackPos.x) / 2, trayY + 0.04, 0.05 + laneOffset),
            new THREE.Vector3(dstInfo.rackPos.x, trayY, 0.05 + laneOffset),
            new THREE.Vector3(goulotteXB, 2.22 + pathwayExplodeY, dstInfo.rackPos.z + 0.25 * dDir),
            new THREE.Vector3(goulotteXB, pEnd.y, pEnd.z + 0.12 * dDir)
          );
        }

        curvePoints.push(pEnd.clone().add(new THREE.Vector3(0, 0, 0.11 * dDir)));
        curvePoints.push(pEnd);
      }

      const curve = new THREE.CatmullRomCurve3(curvePoints, false, 'centripetal', 0.25);
      const tubeSegments = Math.min(400, Math.max(72, curvePoints.length * 10));
      const baseColor = new THREE.Color(fiber.JacketColorHex);

      const userDataPayload = {
        badgeText: isTrunkCable
          ? `CÂBLE FIBRE ROCADE ${fiber.trunkCapacity || '24FO'} (INTER-SALLES)`
          : fiber.kind === 'cross_connect_jumper'
          ? `JARRETIÈRE CROSS-CONNECT MMR (${fiber.polarity})`
          : `JARRETIÈRE OPTIQUE INTRA-SALLE (${fiber.polarity})`,
        badgeColor: isTrunkCable ? fiber.JacketColorHex : '#eab308',
        title: fiber.name,
        subtitle: `${fiber.code} · Monomode OS2 · ${fiber.polarity} · ${fiber.lengthMeters} m · -${fiber.attenuationDb} dB`,
        meta: `Responsabilité : ${fiber.responsibility}${
          fiber.activeStrandsUsed ? ` · ${fiber.activeStrandsUsed}` : ''
        }`,
        accentColor: fiber.JacketColorHex,
        entityRef: { kind: 'fiber', id: fiber.id } as SelectedEntityRef,
      };

      if (isTrunkCable) {
        // Thick Armored Multi-Fiber Trunk Cable (6FO / 12FO / 24FO / 48FO)
        const trunkRadius = emphasized ? 0.042 : 0.032;
        const tubeGeo = new THREE.TubeGeometry(curve, tubeSegments, trunkRadius, 14, false);
        const tubeMat = new THREE.MeshStandardMaterial({
          color: baseColor,
          emissive: emphasized ? baseColor : new THREE.Color(0x000000),
          emissiveIntensity: trunkFocus ? 0.7 : emphasized ? 0.45 : 0,
          roughness: 0.35,
          metalness: 0.4,
          transparent: dimmed,
          opacity: dimmed ? 0.16 : 1.0,
          depthWrite: !dimmed,
        });
        const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
        tubeMesh.castShadow = !dimmed;
        tubeMesh.userData = userDataPayload;
        dynamicRoot.add(tubeMesh);
        interactables.push(tubeMesh);

        // Add yellow identification rings along the trunk cable so it looks unmistakably like an armored multi-FO cable
        const ringGeo = new THREE.CylinderGeometry(
          trunkRadius * 1.18,
          trunkRadius * 1.18,
          0.08,
          14
        );
        const ringMat = new THREE.MeshStandardMaterial({
          color: 0xfacc15,
          roughness: 0.3,
          metalness: 0.3,
          transparent: dimmed,
          opacity: dimmed ? 0.16 : 1.0,
          depthWrite: !dimmed,
        });
        [0.25, 0.5, 0.75].forEach((tPos) => {
          const pt = curve.getPointAt(tPos);
          const tangent = curve.getTangentAt(tPos);
          const ring = new THREE.Mesh(ringGeo, ringMat);
          ring.position.copy(pt);
          ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent.normalize());
          ring.userData = userDataPayload;
          dynamicRoot.add(ring);
        });

        // Add a 3D floating callout label above each unique inter-room trunk span (Baie Opérateur 24FO & Baie Client 12FO)
        const spanKey = fiber.code;
        if (!renderedTrunkBadges.has(spanKey)) {
          renderedTrunkBadges.add(spanKey);
          const midPt = curve.getPointAt(0.5);
          const passesUnderfloor = fiber.pathwayIds.some((pid) => {
            const pw = site.pathways.find((p) => p.id === pid);
            return pw !== undefined && isUnderfloorPathway(pw);
          });
          const labelTex = createLabelCanvasTexture(
            `Rocade ${fiber.trunkCapacity || '24FO'}`,
            `${passesUnderfloor ? 'Sous faux plancher' : 'Aérien'} · ${fiber.lengthMeters} m · ${fiber.code}`,
            fiber.JacketColorHex,
            maxAnisotropy,
            520,
            115
          );
          const signGeo = new THREE.PlaneGeometry(2.35, 0.46);
          const signMat = new THREE.MeshBasicMaterial({
            map: labelTex,
            side: THREE.DoubleSide,
          });
          const signMesh = new THREE.Mesh(signGeo, signMat);
          // Câble sous le faux plancher : le panneau flotte au-dessus des dalles, à l'aplomb du
          // câble (sinon il tombe à moitié dans le plancher) et ne monte pas en vue éclatée.
          const underfloorSpan = midPt.y < 0;
          const signY = underfloorSpan ? 0.5 : midPt.y + 0.38;
          signMesh.position.set(midPt.x, signY, midPt.z);
          signMesh.userData = userDataPayload;
          labelsGroup.add(signMesh);
          interactables.push(signMesh);
          explodables.push({
            object: signMesh,
            baseY: underfloorSpan ? signY : signY - pathwayExplodeY, // midPt inclut déjà l'éclatement
            explodeDeltaY: underfloorSpan ? 0 : 0.65,
          });
        }
      } else {
        // Thin Flexible Yellow OS2 Jarretière (Simplex 1FO or Duplex 2FO)
        const jarRadius = isHighlighted || isSelected ? 0.015 : 0.011;
        const tubeMat = new THREE.MeshStandardMaterial({
          color: baseColor,
          emissive: isHighlighted || isSelected ? baseColor : new THREE.Color(0x000000),
          emissiveIntensity: isHighlighted || isSelected ? 0.6 : 0,
          roughness: 0.25,
          metalness: 0.15,
          transparent: dimmed,
          opacity: dimmed ? 0.14 : 1.0,
          depthWrite: !dimmed,
        });

        if (isBiFibre) {
          // Bi-Fibre (2FO Duplex) -> Render twin parallel zipcord strands (Strand A TX + Strand B RX)
          [-0.012, 0.012].forEach((offsetX) => {
            const offsetPts = curvePoints.map(
              (pt) => new THREE.Vector3(pt.x + offsetX, pt.y, pt.z)
            );
            const subCurve = new THREE.CatmullRomCurve3(offsetPts, false, 'centripetal', 0.25);
            const subGeo = new THREE.TubeGeometry(subCurve, tubeSegments, jarRadius, 8, false);
            const subMesh = new THREE.Mesh(subGeo, tubeMat);
            subMesh.castShadow = !dimmed;
            subMesh.userData = userDataPayload;
            dynamicRoot.add(subMesh);
            interactables.push(subMesh);
          });
        } else {
          // Mono-Fibre (1FO Simplex BiDi) -> Single strand
          const singleGeo = new THREE.TubeGeometry(curve, tubeSegments, jarRadius * 1.15, 8, false);
          const singleMesh = new THREE.Mesh(singleGeo, tubeMat);
          singleMesh.castShadow = !dimmed;
          singleMesh.userData = userDataPayload;
          dynamicRoot.add(singleMesh);
          interactables.push(singleMesh);
        }
      }

      // Route sélectionnée : gaine lumineuse + tracé "rayons X" visible à travers baies
      // et chemins de câbles, puis impulsions lumineuses. La couleur suit la zone traversée
      // (bleu opérateur → ambre cross-connect MMR → vert client) pour lire le parcours.
      const zoneColor = new THREE.Color(fiberZoneHex(site, fiber));
      const isCrossConnect = fiber.kind === 'cross_connect_jumper';
      if (emphasized) {
        const coreRadius = isTrunkCable ? 0.042 : isCrossConnect ? 0.04 : 0.03;
        const glowMat = new THREE.MeshBasicMaterial({
          color: zoneColor.clone().multiplyScalar(1.5),
          transparent: true,
          opacity: isSelected || isCrossConnect || trunkFocus ? 0.5 : 0.32,
          // Mélange normal et sans tone mapping : la teinte de la zone reste franche
          // (le mélange additif la blanchissait, le vert virait au cyan).
          toneMapped: false,
          depthWrite: false,
        });
        glowMat.userData.baseOpacity = glowMat.opacity;
        const glowMesh = new THREE.Mesh(
          new THREE.TubeGeometry(curve, tubeSegments, coreRadius * 2.4, 10, false),
          glowMat
        );
        glowMesh.renderOrder = 2;
        dynamicRoot.add(glowMesh);
        routeGlowMaterials.push(glowMat);

        const xrayMat = new THREE.MeshBasicMaterial({
          color: zoneColor,
          transparent: true,
          opacity: isCrossConnect || trunkFocus ? 0.5 : 0.3,
          toneMapped: false,
          depthTest: false,
          depthWrite: false,
        });
        const xrayMesh = new THREE.Mesh(
          new THREE.TubeGeometry(curve, tubeSegments, coreRadius * 0.6, 8, false),
          xrayMat
        );
        xrayMesh.renderOrder = 3;
        dynamicRoot.add(xrayMesh);
      }

      // Interconnexion en salle MMR : c'est le cœur du cross-connect. Balises ambre sur les
      // deux tiroirs reliés et panneau flottant au-dessus de la jarretière.
      if (isCrossConnect && isHighlighted) {
        const beaconGeo = new THREE.TorusGeometry(0.07, 0.012, 10, 28);
        [srcInfo.posFront, dstInfo.posFront].forEach((pt, i) => {
          const beacon = new THREE.Mesh(
            beaconGeo,
            new THREE.MeshBasicMaterial({ color: glowColor(CROSS_CONNECT_HEX, 3), depthTest: false })
          );
          beacon.position.copy(pt);
          beacon.position.z += 0.02 * (i === 0 ? srcInfo.frontDir : dstInfo.frontDir);
          beacon.renderOrder = 4;
          dynamicRoot.add(beacon);
          routeBeacons.push(beacon);
        });

        const xc = site.crossConnects.find((c) => c.fiberIds.includes(fiber.id));
        const topPt = curve.getPointAt(0.5);
        const xcTex = createLabelCanvasTexture(
          'Cross-connect',
          `${xc?.reference ?? fiber.code} · Opérateur ↔ Client`,
          CROSS_CONNECT_HEX,
          maxAnisotropy,
          520,
          115
        );
        const xcSign = new THREE.Mesh(
          new THREE.PlaneGeometry(1.6, 0.36),
          new THREE.MeshBasicMaterial({ map: xcTex, side: THREE.DoubleSide, depthTest: false })
        );
        xcSign.position.set(topPt.x, topPt.y + 0.42, topPt.z);
        xcSign.renderOrder = 5;
        xcSign.userData = userDataPayload;
        labelsGroup.add(xcSign);
        interactables.push(xcSign);
      }

      if (isHighlighted || trunkFocus) {
        const hopIndex = Math.max(0, highlightedFiberIds.indexOf(fiber.id));
        for (let k = 0; k < PULSES_PER_FIBER; k++) {
          const pulseMesh = new THREE.Mesh(
            pulseSphereGeo,
            new THREE.MeshBasicMaterial({ color: glowColor(0xffffff, 3), depthTest: false })
          );
          const haloMesh = new THREE.Mesh(
            new THREE.SphereGeometry(0.075, 12, 12),
            new THREE.MeshBasicMaterial({
              color: zoneColor,
              transparent: true,
              opacity: 0.55,
              blending: THREE.AdditiveBlending,
              depthTest: false,
              depthWrite: false,
            })
          );
          pulseMesh.renderOrder = 4;
          haloMesh.renderOrder = 4;
          pulseMesh.add(haloMesh);
          dynamicRoot.add(pulseMesh);
          pulseRunners.push({
            curve,
            mesh: pulseMesh,
            phase: k / PULSES_PER_FIBER - hopIndex * 0.25,
          });
        }
      }
    });

    sceneObjectsRef.current.interactables = interactables;
    sceneObjectsRef.current.pulseRunners = pulseRunners;
    sceneObjectsRef.current.explodables = explodables;
    sceneObjectsRef.current.routeGlowMaterials = routeGlowMaterials;
    sceneObjectsRef.current.routeBeacons = routeBeacons;
    sceneObjectsRef.current.statusLeds = statusLeds;

    renderer.compile(scene, camera);
  }, [site, highlightedFiberIds, selectedEntity, patchingDraftSource, isPatchingMode, explodedFactor, showUnderfloor, highlightTrunks]);

  return (
    <div className="relative w-full h-full overflow-hidden bg-slate-950">
      <div ref={mountRef} className="w-full h-full" />

      {webglLost && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/95 z-30 p-6 text-center">
          <p className="text-lg font-semibold text-slate-100 mb-2">
            Contexte graphique 3D temporairement suspendu
          </p>
          <p className="text-sm text-slate-400 max-w-md">
            Le moteur WebGL restaure les ressources matérielles ou vous pouvez basculer sur le Plan 2D &amp; Schéma Logique interactif.
          </p>
        </div>
      )}

      {/* Visual Legend differentiating Jarretière (Baie Avant) vs Câble Rocade (Baie Arrière) in Top-Right corner */}
      {!showLegend && (
        <button
          onClick={() => onSetShowLegend(true)}
          title="Afficher la légende (touche L)"
          className="pointer-events-auto absolute top-4 right-6 z-20 hidden md:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl text-xs font-semibold text-slate-200 hover:text-white"
        >
          <span className="flex gap-0.5">
            <span className="w-2 h-2 rounded-full bg-sky-500" />
            <span className="w-2 h-2 rounded-full bg-amber-400" />
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
          </span>
          Légende
        </button>
      )}
      {showLegend && (
      <div className="pointer-events-auto absolute top-4 right-6 z-20 hidden md:block bg-slate-900/95 border border-slate-800 rounded-xl px-4 py-3 shadow-xl max-w-xs space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-100">
            Baie Avant vs Baie Arrière (Dalles 60×60 cm)
          </span>
          <button
            onClick={() => onSetShowLegend(false)}
            title="Masquer la légende (touche L)"
            aria-label="Masquer la légende"
            className="w-5 h-5 shrink-0 flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-slate-800"
          >
            ✕
          </button>
        </div>
        <div className="space-y-1.5 text-[11px]">
          <div className="flex items-start gap-2">
            <span className="w-3.5 h-2 rounded-xs bg-amber-400 mt-1 shrink-0" />
            <div>
              <span className="font-semibold text-amber-300">
                Baie AVANT : Jarretières OS2 (1FO / 2FO)
              </span>
              <p className="text-slate-400 leading-tight">
                Façade ports optiques · Brassage intra-salle et Cross-Connect MMR.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2 pt-1 border-t border-slate-800/80">
            <span className="w-3.5 h-2.5 rounded-xs bg-sky-600 mt-1 shrink-0" />
            <div>
              <span className="font-semibold text-sky-400">
                Baie ARRIÈRE : Rocade 24FO côté Opérateur
              </span>
              <p className="text-slate-400 leading-tight">
                Câble inter-salles Salle Opérateur → MMR (Hébergeur Tiers).
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-3.5 h-2.5 rounded-xs bg-emerald-600 mt-1 shrink-0" />
            <div>
              <span className="font-semibold text-emerald-400">
                Baie ARRIÈRE : Rocade 12FO côté Client
              </span>
              <p className="text-slate-400 leading-tight">
                Câble inter-salles Salle Client → MMR (Hébergeur Tiers).
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2 pt-1 border-t border-slate-800/80">
            <span className="w-3.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-amber-400/40 mt-1 shrink-0" />
            <div>
              <span className="font-semibold text-amber-300">
                Salle MMR : Interconnexion Cross-Connect
              </span>
              <p className="text-slate-400 leading-tight">
                Jarretière posée par l&apos;Hébergeur entre la baie Opérateur et la baie Client.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2 pt-1 border-t border-slate-800/80">
            <span className="w-3.5 h-2.5 rounded-xs border border-dashed border-slate-400 mt-1 shrink-0" />
            <div>
              <span className="font-semibold text-slate-200">Passage sous faux plancher</span>
              <p className="text-slate-400 leading-tight">
                Certains câbles descendent sous les dalles du sol. Bouton « Sous faux plancher » (en bas) pour les
                voir.
              </p>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* ===================================================================== */}
      {/* FLOATING 3D NAVIGATION CONTROLLER (D-PAD + AVANT/ARRIÈRE + ORBIT/PAN) */}
      {/* ===================================================================== */}
      {!showNavPanel && (
        <button
          onClick={() => onSetShowNavPanel(true)}
          className="pointer-events-auto absolute bottom-56 right-6 z-20 hidden md:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl text-xs font-semibold text-slate-200 hover:text-white"
        >
          <span className="text-amber-400">✥</span>
          Pilotage 3D
        </button>
      )}
      {showNavPanel && (
      <div className="pointer-events-auto absolute bottom-56 right-6 z-20 hidden md:block bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-xl p-3 shadow-2xl w-64 space-y-2.5">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
          <span className="text-xs font-bold text-slate-100">
            Pilotage Navigation 3D
          </span>
          <span className="text-[10px] font-mono text-amber-400 ml-auto">
            Clavier ZQSD / Flèches
          </span>
          <button
            onClick={() => onSetShowNavPanel(false)}
            title="Masquer le panneau de pilotage"
            aria-label="Masquer le panneau de pilotage"
            className="w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-slate-800"
          >
            ✕
          </button>
        </div>

        {/* 1-Click Switch: Vue Baie AVANT vs Vue Baie ARRIÈRE */}
        <div className="grid grid-cols-2 gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800">
          <button
            onClick={() => handleToggleFrontRearSide('front')}
            className={`px-2 py-1.5 text-[11px] font-semibold rounded transition-colors ${
              viewSide === 'front'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            ▼ Vue Baie AVANT
          </button>
          <button
            onClick={() => handleToggleFrontRearSide('rear')}
            className={`px-2 py-1.5 text-[11px] font-semibold rounded transition-colors ${
              viewSide === 'rear'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            ▲ Vue Baie ARRIÈRE
          </button>
        </div>

        {/* Mouse Left-Click Mode Toggle: Orbit vs Pan (Great for Trackpads!) */}
        <div className="grid grid-cols-2 gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800">
          <button
            onClick={() => setMouseLeftMode('orbit')}
            className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
              mouseLeftMode === 'orbit'
                ? 'bg-slate-800 text-amber-300 border border-amber-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Clic G : Tourner
          </button>
          <button
            onClick={() => setMouseLeftMode('pan')}
            className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
              mouseLeftMode === 'pan'
                ? 'bg-slate-800 text-sky-300 border border-sky-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Clic G : Glisser
          </button>
        </div>

        {/* Directional Pad (Avancer / Reculer / Gauche / Droite / Zoom) */}
        <div className="grid grid-cols-3 gap-1 text-xs font-mono">
          <button
            onClick={() => nudgeCamera3D(0, 0, 0, 0.8)}
            className="py-1.5 bg-slate-800 hover:bg-slate-700 text-sky-300 rounded border border-slate-700 font-bold"
            title="Zoomer +"
          >
            Zoom +
          </button>
          <button
            onClick={() => nudgeCamera3D(0, 0, -2.2)}
            className="py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded border border-slate-700 font-bold"
            title="Avancer (Z / Flèche Haut)"
          >
            ↑ Avancer
          </button>
          <button
            onClick={() => nudgeCamera3D(0, 0, 0, 1.25)}
            className="py-1.5 bg-slate-800 hover:bg-slate-700 text-sky-300 rounded border border-slate-700 font-bold"
            title="Dézoomer -"
          >
            Zoom -
          </button>

          <button
            onClick={() => nudgeCamera3D(-2.4, 0, 0)}
            className="py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded border border-slate-700 font-bold"
            title="Déplacer à gauche (Q / Flèche Gauche)"
          >
            ← Gauche
          </button>
          <button
            onClick={() => {
              const goal = cameraGoalRef.current;
              goal.pos.set(0, 7.8, viewSide === 'rear' ? -13.5 : 13.5);
              goal.target.set(0, 1.1, 0);
              goal.active = true;
            }}
            className="py-1.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 rounded border border-amber-500/40 font-bold"
            title="Recentrer sur le site"
          >
            ⌖ Site
          </button>
          <button
            onClick={() => nudgeCamera3D(2.4, 0, 0)}
            className="py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded border border-slate-700 font-bold"
            title="Déplacer à droite (D / Flèche Droite)"
          >
            Droite →
          </button>

          <button
            onClick={() => nudgeCamera3D(0, 1.2, 0)}
            className="py-1 bg-slate-950 hover:bg-slate-800 text-slate-300 rounded border border-slate-800 text-[10px]"
          >
            Monter ↑
          </button>
          <button
            onClick={() => nudgeCamera3D(0, 0, 2.2)}
            className="py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded border border-slate-700 font-bold"
            title="Reculer (S / Flèche Bas)"
          >
            ↓ Reculer
          </button>
          <button
            onClick={() => nudgeCamera3D(0, -1.2, 0)}
            className="py-1 bg-slate-950 hover:bg-slate-800 text-slate-300 rounded border border-slate-800 text-[10px]"
          >
            Descendre ↓
          </button>
        </div>

        <div className="text-[10px] text-slate-400 text-center leading-tight pt-0.5">
          Astuce : <strong>Double-cliquez</strong> sur une baie ou un tiroir 3D pour y voler directement.
        </div>
      </div>
      )}

      {/* Raycast Hover Tooltip */}
      {hoverTooltip && (
        <div
          className="pointer-events-none absolute z-20 px-3.5 py-2.5 rounded-lg bg-slate-900 border border-slate-700 shadow-xl max-w-sm"
          style={{
            left: Math.min(hoverTooltip.x + 16, window.innerWidth - 360),
            top: Math.max(hoverTooltip.y - 88, 16),
          }}
        >
          <div
            className="text-[10px] font-mono font-bold uppercase tracking-wider mb-0.5"
            style={{ color: hoverTooltip.badgeColor }}
          >
            {hoverTooltip.badgeText}
          </div>
          <div className="text-xs font-bold text-slate-100">{hoverTooltip.title}</div>
          {hoverTooltip.subtitle && (
            <p className="text-[11px] font-mono text-amber-400 tabular-nums leading-snug mt-0.5">
              {hoverTooltip.subtitle}
            </p>
          )}
          {hoverTooltip.meta && (
            <p className="text-[11px] text-slate-300 mt-1 leading-tight">
              {hoverTooltip.meta}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
