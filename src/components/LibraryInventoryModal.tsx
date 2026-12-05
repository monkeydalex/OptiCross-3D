import React, { useState } from 'react';
import {
  Package,
  Plus,
  Server,
  Box,
  X,
} from 'lucide-react';
import {
  TelecomSite,
  LibraryTemplate,
  Equipment,
  Rack,
  ConnectorType,
  EquipmentCategory,
  Port,
  TrunkCapacityFO,
} from '../types/telecom';
import {
  CALEPINAGE_COLUMNS,
  CALEPINAGE_ROWS,
  tileToWorldPosition,
  worldPositionToTile,
  findTileOccupant,
  rotationForTileRow,
} from '../utils/calepinageUtils';
import { isPortInUse } from '../utils/portFaces';
import { listTrunkCables } from '../utils/siteInsights';
import { patchPanelPortCount } from '../utils/siteEditing';
import { describeRackSlotProblem, findRackSlotProblem, nextFreeU } from '../utils/rackSlots';

interface LibraryInventoryModalProps {
  site: TelecomSite;
  onDeployEquipmentFromLibrary: (
    templateId: string,
    rackId: string,
    uPosition: number,
    customName: string,
    customCode: string
  ) => void;
  onAddLibraryTemplate: (template: LibraryTemplate) => void;
  onRestockTemplate: (templateId: string, delta: number) => void;
  onAddRack: (rack: Rack) => void;
  onClose: () => void;
}

export const LibraryInventoryModal: React.FC<LibraryInventoryModalProps> = ({
  site,
  onDeployEquipmentFromLibrary,
  onAddLibraryTemplate,
  onRestockTemplate,
  onAddRack,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'catalog' | 'inventory' | 'new_model'>('catalog');
  const [selectedRackId, setSelectedRackId] = useState<string>(site.racks[0]?.id);
  // Position proposée : la première libre à partir de U16 (format courant 2U)
  const [uPosition, setUPosition] = useState<number>(
    () => nextFreeU(site, site.racks[0]?.id ?? '', 2, 16) ?? 16
  );
  const [customEqName, setCustomEqName] = useState<string>('');
  const [customEqCode, setCustomEqCode] = useState<string>('');

  // New Rack State
  const [newRackRoomId, setNewRackRoomId] = useState<string>(site.rooms[1].id);
  const [newRackName, setNewRackName] = useState<string>('');
  const [newRackCode, setNewRackCode] = useState<string>('');
  const [newRackCol, setNewRackCol] = useState<string>('E');
  const [newRackRow, setNewRackRow] = useState<number>(3);

  // New Library Model State
  const [modName, setModName] = useState<string>('');
  const [modManufacturer, setModManufacturer] = useState<string>('Corning');
  const [modModel, setModModel] = useState<string>('EDGE 2U 24FO OS2 Monomode');
  const [modCategory, setModCategory] = useState<EquipmentCategory>('patch_panel');
  const [modConnector, setModConnector] = useState<ConnectorType>('LC/APC');
  const [modTrunkCapacity, setModTrunkCapacity] = useState<TrunkCapacityFO>('24FO');
  const [modUHeight, setModUHeight] = useState<number>(2);
  const [modPorts, setModPorts] = useState<number>(12);
  const [modStock, setModStock] = useState<number>(10);

  const totalPorts = site.equipments.reduce((acc, eq) => acc + eq.ports.length, 0);
  const connectedPorts = site.equipments.reduce(
    (acc, eq) => acc + eq.ports.filter((p) => isPortInUse(p)).length,
    0
  );
  const freePorts = totalPorts - connectedPorts;
  // Une rocade est un seul câble : ses brins activés au brassage ne comptent pas à part
  const trunkCablesCount = listTrunkCables(site).length;
  const jarretieresCount = site.fibers.filter((f) => f.kind !== 'trunk_cable').length;

  // Tiroir : un port LC duplex pour 2 fibres de sa capacité ; équipement actif : nombre libre
  const portsForModel = modCategory === 'patch_panel' ? patchPanelPortCount(modTrunkCapacity) : modPorts;

  const handleCreateModel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!modName.trim()) return;
    const newTpl: LibraryTemplate = {
      id: `lib-custom-${Date.now()}`,
      name: modName.trim(),
      category: modCategory,
      manufacturer: modManufacturer,
      model: modModel,
      uHeight: modUHeight,
      defaultPortCount: portsForModel,
      defaultConnector: modConnector,
      defaultRole: modCategory === 'patch_panel' ? 'front_patch' : 'transceiver',
      trunkCapacity: modCategory === 'patch_panel' ? modTrunkCapacity : undefined,
      colorHex: modCategory === 'patch_panel' ? '#1e293b' : '#065f46',
      stockAvailable: modStock,
      powerConsumptionW: modCategory === 'patch_panel' ? 0 : 420,
      description: `Équipement 100% Monomode OS2 (${
        modCategory === 'patch_panel' ? `Tête de câble ${modTrunkCapacity} ` : ''
      }${portsForModel} ports ${modConnector}).`,
    };
    onAddLibraryTemplate(newTpl);
    setModName('');
    setActiveTab('catalog');
  };

  // Une dalle ne porte qu'une baie (la dalle proposée par défaut, MMR E-03, est déjà prise)
  const newRackOccupant = findTileOccupant(site, newRackRoomId, newRackCol, newRackRow);

  const handleAddNewRack = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRackName.trim() || newRackOccupant) return;
    const room = site.rooms.find((r) => r.id === newRackRoomId) || site.rooms[0];
    const pos3D = tileToWorldPosition(room, newRackCol, newRackRow);
    const tileInfo = worldPositionToTile(room, pos3D);

    const newRack: Rack = {
      id: `rack-custom-${Date.now()}`,
      roomId: room.id,
      name: newRackName.trim(),
      code: newRackCode.trim() || `BAIE-${site.racks.length + 1}`,
      uTotal: 42,
      position3D: pos3D,
      // Face avant tournée vers l'allée, comme l'indique la fiche de calepinage
      rotationY: rotationForTileRow(tileInfo.tileRow),
      widthM: 0.6,
      depthM: 0.6,
      heightM: 2.1,
      calepinage: {
        rowLabel: tileInfo.suggestedRowLabel,
        positionInRow: tileInfo.suggestedPosInRow,
        zoneLabel: `Zone ${room.code}`,
        tileColumn: tileInfo.tileColumn,
        tileRow: tileInfo.tileRow,
        tileRangeLabel: tileInfo.tileRangeLabel,
        footprintMm: '600 × 600 mm (1 Dalle entière 60×60 cm — Sans demi-baie)',
        aisleType:
          room.type === 'mmr'
            ? 'Couloir Confiné MMR (Avant Cross-Connect / Arrière Rocades)'
            : 'Allée Centrale de Brassage (Accès Baie Avant)',
        orientationLabel: tileInfo.orientationLabel,
        frontFaceLabel: tileInfo.frontFaceLabel,
        rearFaceLabel: tileInfo.rearFaceLabel,
        maxFloorLoadKg: 1000,
        allocatedPowerKw: 4.5,
      },
      customAttributes: [
        {
          id: `rk-attr-${Date.now()}-1`,
          key: 'Standard Optique',
          value: '100% Monomode OS2',
        },
        {
          id: `rk-attr-${Date.now()}-2`,
          key: 'Calepinage 60×60 cm',
          value: `1 Baie = 1 Dalle entière ${tileInfo.tileRangeLabel} (Zéro demi-baie)`,
        },
      ],
    };
    onAddRack(newRack);
    setSelectedRackId(newRack.id);
    setNewRackName('');
    setNewRackCode('');
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/90 p-4 md:p-6">
      <div className="w-full max-w-[1240px] h-[88vh] bg-slate-900 border border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="relative flex flex-wrap items-center justify-between gap-4 pl-6 pr-16 py-4 bg-slate-950 border-b border-slate-800">
          {/* Croix toujours en haut à droite, même quand l'en-tête passe sur plusieurs lignes */}
          <button
            onClick={onClose}
            className="absolute top-3 right-3 p-2 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-slate-800 transition-colors"
            aria-label="Fermer"
            title="Fermer (Échap)"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-3">
            <Package className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="text-lg font-bold text-slate-100">
                Bibliothèque et inventaire
              </h2>
              <p className="text-xs text-slate-400">
                Installez des tiroirs, routeurs et switchs dans les baies, et suivez l'occupation des ports et des câbles.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
              <button
                onClick={() => setActiveTab('catalog')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'catalog'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Catalogue &amp; Déploiement 3D
              </button>
              <button
                onClick={() => setActiveTab('inventory')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'inventory'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Inventaire Ports &amp; Rocades
              </button>
              <button
                onClick={() => setActiveTab('new_model')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'new_model'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                + Nouveau Modèle / Baie
              </button>
            </div>
          </div>
        </div>

        {/* Top KPI Bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 px-6 py-3.5 bg-slate-950/60 border-b border-slate-800 font-mono tabular-nums">
          <div>
            <div className="text-[11px] text-slate-400">Équipements &amp; Tiroirs OS2</div>
            <div className="text-base font-bold text-slate-100 mt-0.5">
              {site.equipments.length} unités{' '}
              <span className="text-xs text-slate-400">({site.racks.length} baies)</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Occupation des Ports OS2</div>
            <div className="text-base font-bold text-emerald-400 mt-0.5">
              {connectedPorts} / {totalPorts} occupés{' '}
              <span className="text-xs text-slate-400">({freePorts} libres)</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Câbles Rocades vs Jarretières</div>
            <div className="text-base font-bold text-sky-400 mt-0.5">
              {trunkCablesCount} Rocades <span className="text-xs text-amber-400">· {jarretieresCount} Jarretières</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Stock Magasin Disponible</div>
            <div className="text-base font-bold text-amber-400 mt-0.5">
              {site.library.reduce((acc, l) => acc + l.stockAvailable, 0)} châssis en stock
            </div>
          </div>
        </div>

        {/* Main Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'catalog' && (
            <div className="space-y-6">
              <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Baie Télécom Cible (Destination 3D)
                  </label>
                  <select
                    value={selectedRackId}
                    onChange={(e) => {
                      setSelectedRackId(e.target.value);
                      setUPosition(nextFreeU(site, e.target.value, 2, uPosition) ?? uPosition);
                    }}
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  >
                    {site.racks.map((rk) => {
                      const rm = site.rooms.find((r) => r.id === rk.roomId);
                      return (
                        <option key={rk.id} value={rk.id}>
                          [{rm?.code}] {rk.code} — {rk.name}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Hauteur d&apos;Installation (Position U : 1–40)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={uPosition}
                    onChange={(e) => setUPosition(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Nom Personnalisé (Optionnel)
                  </label>
                  <input
                    type="text"
                    placeholder="Ex: Tiroir 24FO Opérateur Extension"
                    value={customEqName}
                    onChange={(e) => setCustomEqName(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Code Technique (Optionnel)
                  </label>
                  <input
                    type="text"
                    placeholder="Par défaut : baie + position, ex. BAIE-OP-01-TIROIR-U16"
                    value={customEqCode}
                    onChange={(e) => setCustomEqCode(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {site.library.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-5 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
                        <span>
                          {tpl.manufacturer} · {tpl.uHeight}U · OS2
                        </span>
                        <span
                          className={
                            tpl.stockAvailable > 0
                              ? 'text-emerald-400 font-semibold'
                              : 'text-rose-400'
                          }
                        >
                          En stock : {tpl.stockAvailable}
                        </span>
                      </div>

                      <h3 className="text-sm font-bold text-slate-100 mt-1.5">{tpl.name}</h3>
                      <p className="text-xs font-mono text-amber-400 mt-0.5">{tpl.model}</p>
                      <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                        {tpl.description}
                      </p>

                      <div className="mt-3 pt-3 border-t border-slate-800/80 flex items-center gap-3 text-xs font-mono text-slate-300">
                        {tpl.trunkCapacity && (
                          <>
                            <span className="text-sky-400 font-semibold">
                              Rocade {tpl.trunkCapacity}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span>{tpl.defaultPortCount} Ports</span>
                        <span aria-hidden="true">·</span>
                        <span>{tpl.defaultConnector}</span>
                      </div>
                    </div>

                    {(() => {
                      const targetRack = site.racks.find((r) => r.id === selectedRackId);
                      const slotProblem = findRackSlotProblem(site, selectedRackId, uPosition, tpl.uHeight);
                      return (
                    <>
                    <div className="mt-4 flex items-center gap-2">
                      <button
                        disabled={tpl.stockAvailable <= 0 || slotProblem !== null}
                        onClick={() => {
                          onDeployEquipmentFromLibrary(
                            tpl.id,
                            selectedRackId,
                            uPosition,
                            customEqName,
                            customEqCode
                          );
                          setCustomEqName('');
                          setCustomEqCode('');
                          // Prochain emplacement libre, pour enchaîner les installations
                          const next = nextFreeU(site, selectedRackId, tpl.uHeight, uPosition + tpl.uHeight, [
                            { uPosition, uHeight: tpl.uHeight },
                          ]);
                          if (next !== null) setUPosition(next);
                        }}
                        className="flex-1 py-2 px-3 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold text-xs rounded-lg transition-colors flex items-center justify-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Installer en Baie (U{uPosition})
                      </button>
                      <button
                        onClick={() => onRestockTemplate(tpl.id, 5)}
                        title="Réapprovisionner +5 unités en stock"
                        className="py-2 px-2.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-mono rounded-lg transition-colors"
                      >
                        +5 Stock
                      </button>
                    </div>
                    {slotProblem && targetRack && (
                      <p className="mt-2 text-[11px] text-rose-300">
                        {describeRackSlotProblem(slotProblem, targetRack.uTotal)}
                      </p>
                    )}
                    </>
                      );
                    })()}
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'inventory' && (
            <div className="space-y-6">
              <h3 className="text-sm font-semibold text-slate-100">
                Inventaire en Temps Réel des Équipements &amp; Tiroirs Optiques (100% Monomode OS2)
              </h3>

              <div className="overflow-x-auto bg-slate-950 border border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-mono text-slate-400 bg-slate-900/60">
                      <th className="py-3 px-4">SALLE / BAIE</th>
                      <th className="py-3 px-4">CODE ÉQUIPEMENT</th>
                      <th className="py-3 px-4">DÉSIGNATION &amp; CAPACITÉ ROCADE</th>
                      <th className="py-3 px-4">POSITION</th>
                      <th className="py-3 px-4">CONNECTIQUE OS2</th>
                      <th className="py-3 px-4 text-right">OCCUPATION PORTS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {site.equipments.map((eq: Equipment) => {
                      const rk = site.racks.find((r) => r.id === eq.rackId);
                      const rm = site.rooms.find((r) => r.id === rk?.roomId);
                      const used = eq.ports.filter((p: Port) => isPortInUse(p)).length;
                      const total = eq.ports.length;
                      const pct = total > 0 ? Math.round((used / total) * 100) : 0;
                      return (
                        <tr key={eq.id} className="hover:bg-slate-900/50">
                          <td className="py-3 px-4 font-mono text-slate-300">
                            {rm?.code} <span aria-hidden="true">·</span>{' '}
                            <span className="text-sky-400 font-semibold">{rk?.code}</span>
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-slate-100">
                            {eq.code}
                          </td>
                          <td className="py-3 px-4 text-slate-200">
                            <div className="font-semibold">{eq.name}</div>
                            <div className="text-[11px] text-slate-400">
                              {eq.manufacturer} {eq.model}{' '}
                              {eq.trunkCapacity ? `· Tête de Câble ${eq.trunkCapacity}` : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-300">
                            U{eq.uPosition} ({eq.uHeight}U)
                          </td>
                          <td className="py-3 px-4 font-mono text-amber-400">
                            {eq.ports[0]?.connector || 'LC/APC'} (OS2)
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-right">
                            <span className="text-slate-100 font-semibold">
                              {used} / {total}
                            </span>{' '}
                            <span className="text-slate-400">({pct}%)</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'new_model' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <form
                onSubmit={handleCreateModel}
                className="bg-slate-950 border border-slate-800 rounded-xl p-5 space-y-4"
              >
                <div className="flex items-center gap-2">
                  <Box className="w-4 h-4 text-amber-400" />
                  <h3 className="text-sm font-bold text-slate-100">
                    Ajouter une Référence Monomode OS2 au Catalogue
                  </h3>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Nom Commercial</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Tiroir Optique 24FO OS2 LC/APC"
                    value={modName}
                    onChange={(e) => setModName(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Constructeur</label>
                    <input
                      type="text"
                      value={modManufacturer}
                      onChange={(e) => setModManufacturer(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Modèle Exact</label>
                    <input
                      type="text"
                      value={modModel}
                      onChange={(e) => setModModel(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Catégorie</label>
                    <select
                      value={modCategory}
                      onChange={(e) => setModCategory(e.target.value as EquipmentCategory)}
                      className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    >
                      <option value="patch_panel">Tiroir Optique</option>
                      <option value="router">Routeur OS2</option>
                      <option value="switch">Switch OS2</option>
                      <option value="dwdm">DWDM OS2</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Connecteur OS2</label>
                    <select
                      value={modConnector}
                      onChange={(e) => setModConnector(e.target.value as ConnectorType)}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    >
                      <option value="LC/APC">LC/APC (Vert)</option>
                      <option value="LC/UPC">LC/UPC (Bleu)</option>
                      <option value="SC/APC">SC/APC (Vert)</option>
                      <option value="SC/UPC">SC/UPC (Bleu)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Rocade Tiroir</label>
                    <select
                      value={modTrunkCapacity}
                      onChange={(e) => setModTrunkCapacity(e.target.value as TrunkCapacityFO)}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-sky-300"
                    >
                      <option value="6FO">6FO</option>
                      <option value="12FO">12FO</option>
                      <option value="24FO">24FO</option>
                      <option value="48FO">48FO</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Hauteur (U)</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={modUHeight}
                      onChange={(e) => setModUHeight(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Nb Ports 3D</label>
                    <input
                      type="number"
                      min={4}
                      max={24}
                      value={portsForModel}
                      disabled={modCategory === 'patch_panel'}
                      title={
                        modCategory === 'patch_panel'
                          ? 'Fixé par la capacité de la rocade : un port duplex pour 2 fibres'
                          : undefined
                      }
                      onChange={(e) => setModPorts(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100 disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Stock Initial</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={modStock}
                      onChange={(e) => setModStock(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="w-full py-2.5 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors"
                >
                  Enregistrer dans la Bibliothèque Dynamique
                </button>
              </form>

              <form
                onSubmit={handleAddNewRack}
                className="bg-slate-950 border border-slate-800 rounded-xl p-5 space-y-4"
              >
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-sky-400" />
                  <h3 className="text-sm font-bold text-slate-100">
                    Implanter une Nouvelle Baie Télécom 42U dans une Salle
                  </h3>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Salle d&apos;Implantation</label>
                  <select
                    value={newRackRoomId}
                    onChange={(e) => setNewRackRoomId(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  >
                    {site.rooms.map((rm) => (
                      <option key={rm.id} value={rm.id}>
                        {rm.name} ({rm.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Nom de la Baie</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Baie Opérateur Extension #02"
                    value={newRackName}
                    onChange={(e) => setNewRackName(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Code Baie</label>
                  <input
                    type="text"
                    placeholder="Ex: BAIE-OP-03"
                    value={newRackCode}
                    onChange={(e) => setNewRackCode(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Calepinage : Colonne Dalle (A..H)
                    </label>
                    <select
                      value={newRackCol}
                      onChange={(e) => setNewRackCol(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-amber-300"
                    >
                      {CALEPINAGE_COLUMNS.map((c) => (
                        <option key={c} value={c}>
                          Colonne {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Calepinage : Ligne Dalle (01..10)
                    </label>
                    <select
                      value={newRackRow}
                      onChange={(e) => setNewRackRow(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-amber-300"
                    >
                      {CALEPINAGE_ROWS.map((r) => (
                        <option key={r} value={r}>
                          Ligne {String(r).padStart(2, '0')}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {newRackOccupant && (
                  <p className="text-[11px] text-rose-300">
                    Dalle {newRackCol}-{String(newRackRow).padStart(2, '0')} déjà occupée par{' '}
                    {newRackOccupant.code}. Choisissez une dalle libre.
                  </p>
                )}
                <button
                  type="submit"
                  disabled={newRackOccupant !== null}
                  className="w-full py-2.5 px-4 bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold text-xs rounded-lg transition-colors"
                >
                  Ajouter la Baie 42U sur la Dalle {newRackCol}-{String(newRackRow).padStart(2, '0')}
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
