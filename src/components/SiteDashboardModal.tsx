import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Gauge, X } from 'lucide-react';
import type { SelectedEntityRef, TelecomSite } from '../types/telecom';
import {
  buildSiteSummary,
  FIBER_COLOR_CODE,
  levelForRatio,
  type CircuitSummary,
  type Occupancy,
  type RoomInventory,
  type TrunkCable,
} from '../utils/siteInsights';

interface SiteDashboardModalProps {
  site: TelecomSite;
  onClose: () => void;
  onSelectEntity: (entity: SelectedEntityRef) => void;
}

type DashboardTab = 'overview' | 'rooms' | 'circuits' | 'strands';

const LEVEL_BAR: Record<'ok' | 'warning' | 'critical', string> = {
  ok: 'bg-emerald-500',
  warning: 'bg-amber-400',
  critical: 'bg-rose-500',
};

const percent = (used: number, total: number) => (total ? Math.round((used / total) * 100) : 0);

function Kpi({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl">
      <div className="text-[11px] font-medium text-slate-400">{label}</div>
      <div className="mt-1 text-2xl font-bold text-slate-100">{value}</div>
      <div className="mt-0.5 text-[11px] text-slate-500">{detail}</div>
    </div>
  );
}

function OccupancyList({
  title,
  unit,
  items,
  onPick,
}: {
  title: string;
  unit: string;
  items: Occupancy[];
  onPick: (item: Occupancy) => void;
}) {
  return (
    <section className="p-4 bg-slate-950 border border-slate-800 rounded-xl">
      <h3 className="text-sm font-semibold text-slate-200 mb-3">{title}</h3>
      <ul className="space-y-2">
        {items.map((o) => {
          const level = levelForRatio(o.ratio);
          return (
            <li key={o.id}>
              <button
                onClick={() => onPick(o)}
                className="w-full text-left group"
                title="Sélectionner dans la vue 3D"
              >
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-mono text-slate-300 group-hover:text-white truncate">{o.code}</span>
                  <span className="text-slate-400 shrink-0">
                    {o.used}/{o.total} {unit} · {percent(o.used, o.total)} %
                  </span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${LEVEL_BAR[level]}`}
                    style={{ width: `${Math.max(2, o.ratio * 100)}%` }}
                  />
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TrunkStrandsCard({ cable, onPick }: { cable: TrunkCable; onPick: () => void }) {
  const tubes = new Map<number, TrunkCable['strands']>();
  cable.strands.forEach((s) => tubes.set(s.tube, [...(tubes.get(s.tube) ?? []), s]));
  return (
    <section className="p-4 bg-slate-950 border border-slate-800 rounded-xl">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <button onClick={onPick} className="font-mono text-sm font-semibold text-slate-100 hover:text-amber-300">
            {cable.code}
          </button>
          <div className="text-[11px] text-slate-400">
            {cable.equipmentA.code} ({cable.roomA?.name ?? '?'}) → {cable.equipmentB.code} ({cable.roomB?.name ?? '?'})
          </div>
          <div className="text-[11px] text-slate-500">
            {cable.capacity} brins · {cable.lengthMeters} m · {cable.underfloor ? 'sous faux plancher' : 'aérien'}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-lg font-bold text-slate-100">
            {cable.usedCount}
            <span className="text-sm text-slate-500">/{cable.capacity}</span>
          </div>
          <div className="text-[11px] text-slate-400">brins utilisés</div>
          <div className="text-[11px] text-emerald-300">dont {cable.completeCount} en route complète</div>
        </div>
      </div>
      <div className="space-y-2">
        {[...tubes].map(([tube, strands]) => (
          <div key={tube} className="flex items-center gap-3">
            <div className="flex items-center gap-1.5 w-24 shrink-0 text-[11px] text-slate-400">
              <span
                className="w-3 h-3 rounded-full border border-slate-600"
                style={{ background: strands[0].tubeColor.hex }}
              />
              Tube {tube} {strands[0].tubeColor.name.toLowerCase()}
            </div>
            <div className="flex flex-wrap gap-1">
              {strands.map((s) => (
                <span
                  key={s.number}
                  title={`Brin ${s.number} (${s.fiberColor.name.toLowerCase()}) : ${
                    s.patchedEnds === 2
                      ? 'route optique complète'
                      : s.patchedEnds === 1
                      ? 'à moitié branché (jarretière d’un seul côté)'
                      : 'libre'
                  }${s.circuitReference ? `, circuit ${s.circuitReference}` : ''}`}
                  className={`relative w-6 h-6 rounded-md flex items-center justify-center text-[9px] font-mono font-semibold ${
                    s.patchedEnds === 2
                      ? 'ring-2 ring-emerald-400'
                      : s.patchedEnds === 1
                      ? 'ring-2 ring-amber-400'
                      : 'opacity-35'
                  }`}
                  style={{
                    background: s.fiberColor.hex,
                    color: ['Blanc', 'Jaune', 'Gris', 'Turquoise', 'Rose', 'Orange'].includes(s.fiberColor.name)
                      ? '#0f172a'
                      : '#f8fafc',
                  }}
                >
                  {s.number}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const STATUS_STYLE: Record<CircuitSummary['status'], { label: string; className: string }> = {
  optimal: { label: 'Correct', className: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30' },
  warning: { label: 'À surveiller', className: 'text-amber-300 bg-amber-500/10 border-amber-500/30' },
  critical: { label: 'Insuffisant', className: 'text-rose-300 bg-rose-500/10 border-rose-500/30' },
};

const CATEGORY_LABEL: Record<string, string> = {
  patch_panel: 'Tiroir optique',
  router: 'Routeur',
  switch: 'Switch',
  dwdm: 'DWDM',
  olt: 'OLT',
};

function RoomCard({ inv, onPick }: { inv: RoomInventory; onPick: (entity: SelectedEntityRef) => void }) {
  return (
    <section className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-800"
        style={{ borderLeft: `4px solid ${inv.room.colorHex}` }}
      >
        <div className="min-w-0">
          <button
            onClick={() => onPick({ kind: 'room', id: inv.room.id })}
            className="text-sm font-semibold text-slate-100 hover:text-amber-300 text-left"
          >
            {inv.room.name}
          </button>
          <div className="text-[11px] text-slate-400">{inv.room.accessRestriction}</div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
          <span><strong className="text-slate-200">{inv.racks.length}</strong> baies</span>
          <span><strong className="text-slate-200">{inv.equipmentCount}</strong> équipements</span>
          <span>
            <strong className="text-slate-200">{inv.unitsUsed}</strong>/{inv.unitsTotal} U
          </span>
          <span>
            <strong className="text-slate-200">{inv.portsUsed}</strong>/{inv.portsTotal} ports brassés
          </span>
          <span><strong className="text-slate-200">{inv.powerKw.toLocaleString('fr-FR')}</strong> kW</span>
          <span>
            <strong className="text-slate-200">{inv.circuitReferences.length}</strong> circuits
            {inv.circuitReferences.length > 0 && ` (${inv.circuitReferences.join(', ')})`}
          </span>
        </div>
      </div>
      <div className="grid md:grid-cols-2 gap-3 p-3">
        {inv.racks.map((r) => (
          <div key={r.rack.id} className="p-3 bg-slate-900 border border-slate-800 rounded-lg">
            <div className="flex items-baseline justify-between gap-2">
              <button
                onClick={() => onPick({ kind: 'rack', id: r.rack.id })}
                className="font-mono text-xs font-semibold text-slate-100 hover:text-amber-300"
              >
                {r.rack.code}
              </button>
              <span className="text-[11px] text-slate-400">
                {r.rack.calepinage.tileRangeLabel} · {r.unitsUsed}/{r.rack.uTotal} U · {r.powerKw.toLocaleString('fr-FR')} kW
              </span>
            </div>
            {r.equipments.length === 0 ? (
              <p className="mt-2 text-[11px] text-slate-500">Baie vide.</p>
            ) : (
              <table className="mt-2 w-full text-[11px]">
                <tbody>
                  {r.equipments.map((e) => (
                    <tr
                      key={e.equipment.id}
                      onClick={() => onPick({ kind: 'equipment', id: e.equipment.id })}
                      className="cursor-pointer border-t border-slate-800 hover:bg-slate-800/60"
                      title="Aller à cet équipement"
                    >
                      <td className="py-1 pr-2 font-mono text-slate-500 whitespace-nowrap">U{e.equipment.uPosition}</td>
                      <td className="py-1 pr-2 font-mono text-slate-200">{e.equipment.code}</td>
                      <td className="py-1 pr-2 text-slate-400">{CATEGORY_LABEL[e.equipment.category] ?? e.equipment.category}</td>
                      <td className="py-1 text-right text-slate-400 whitespace-nowrap">
                        {e.portsUsed}/{e.portsTotal} ports
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function CircuitTable({ circuits, onPick }: { circuits: CircuitSummary[]; onPick: (id: string) => void }) {
  return (
    <section className="bg-slate-950 border border-slate-800 rounded-xl overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-[11px] text-slate-400 border-b border-slate-800">
            <th className="px-4 py-2.5 font-medium">Circuit</th>
            <th className="px-3 py-2.5 font-medium">Client</th>
            <th className="px-3 py-2.5 font-medium">Salles traversées</th>
            <th className="px-3 py-2.5 font-medium text-right">Tronçons</th>
            <th className="px-3 py-2.5 font-medium text-right">Longueur</th>
            <th className="px-3 py-2.5 font-medium text-right">Perte</th>
            <th className="px-3 py-2.5 font-medium text-right">Marge</th>
            <th className="px-4 py-2.5 font-medium">Verdict</th>
          </tr>
        </thead>
        <tbody>
          {circuits.map((c) => (
            <tr
              key={c.id}
              onClick={() => onPick(c.id)}
              className="cursor-pointer border-b border-slate-800 last:border-0 hover:bg-slate-900"
              title="Afficher ce circuit dans la vue 3D"
            >
              <td className="px-4 py-2.5">
                <div className="font-mono font-semibold text-slate-100">{c.reference}</div>
                <div className="text-[11px] text-slate-500">
                  {c.polarity}
                  {!c.active && ' · inactif'}
                </div>
              </td>
              <td className="px-3 py-2.5 text-slate-300">{c.clientName}</td>
              <td className="px-3 py-2.5 text-slate-400">{c.roomNames.map((n) => n.split(' (')[0]).join(' → ')}</td>
              <td className="px-3 py-2.5 text-right text-slate-300">{c.hopCount}</td>
              <td className="px-3 py-2.5 text-right text-slate-300 whitespace-nowrap">{c.lengthMeters.toFixed(1)} m</td>
              <td className="px-3 py-2.5 text-right text-slate-300 whitespace-nowrap">{c.lossDb.toFixed(2)} dB</td>
              <td className="px-3 py-2.5 text-right text-slate-300 whitespace-nowrap">{c.marginDb.toFixed(2)} dB</td>
              <td className="px-4 py-2.5">
                <span className={`inline-block px-2 py-0.5 rounded-full border text-[11px] ${STATUS_STYLE[c.status].className}`}>
                  {STATUS_STYLE[c.status].label}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function SiteDashboardModal({ site, onClose, onSelectEntity }: SiteDashboardModalProps) {
  const [tab, setTab] = useState<DashboardTab>('overview');
  const summary = useMemo(() => buildSiteSummary(site), [site]);
  const jumperCount = site.fibers.filter((f) => f.kind !== 'trunk_cable').length;

  const pick = (entity: SelectedEntityRef) => {
    onSelectEntity(entity);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/90 p-4 md:p-6">
      <div className="w-full max-w-[1240px] h-[88vh] bg-slate-900 border border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="relative flex flex-wrap items-center justify-between gap-4 pl-6 pr-16 py-4 bg-slate-950 border-b border-slate-800">
          <button
            onClick={onClose}
            className="absolute top-3 right-3 p-2 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-slate-800 transition-colors"
            aria-label="Fermer"
            title="Fermer (Échap)"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-3">
            <Gauge className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="text-lg font-bold text-slate-100">Tableau de bord du site</h2>
              <p className="text-xs text-slate-400">
                Salles, baies, équipements, circuits, rocades et chemins de câbles : occupation et alertes.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
            {(
              [
                ['overview', 'Vue d’ensemble'],
                ['rooms', 'Salles et baies'],
                ['circuits', 'Circuits'],
                ['strands', 'Rocades et brins'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === id ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-300 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-4">
          {tab === 'overview' ? (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Kpi
                  label="Circuits actifs"
                  value={`${summary.activeCircuits}`}
                  detail={`sur ${summary.circuits} circuits déclarés`}
                />
                <Kpi
                  label="Ports de tiroirs brassés"
                  value={`${percent(summary.panelPorts.used, summary.panelPorts.total)} %`}
                  detail={`${summary.panelPorts.used} sur ${summary.panelPorts.total} ports`}
                />
                <Kpi
                  label="Brins de rocade utilisés"
                  value={`${percent(summary.strands.used, summary.strands.total)} %`}
                  detail={`${summary.strands.used} sur ${summary.strands.total} brins, ${summary.trunkCount} rocades`}
                />
                <Kpi
                  label="Espace en baie"
                  value={`${percent(summary.rackUnits.used, summary.rackUnits.total)} %`}
                  detail={`${summary.rackUnits.used} U sur ${summary.rackUnits.total}, ${summary.racks} baies`}
                />
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Kpi label="Salles" value={`${summary.rooms}`} detail={`${summary.racks} baies au total`} />
                <Kpi
                  label="Équipements"
                  value={`${summary.equipments}`}
                  detail={`dont ${summary.panels.length} tiroirs optiques`}
                />
                <Kpi
                  label="Câbles posés"
                  // Une rocade est un seul câble, quel que soit le nombre de ses brins activés
                  value={`${summary.trunkCount + jumperCount}`}
                  detail={`${summary.trunkCount} rocades, ${jumperCount} jarretières`}
                />
                <Kpi
                  label="Puissance allouée"
                  value={`${summary.powerKw.toLocaleString('fr-FR')} kW`}
                  detail="somme des baies"
                />
              </div>

              <section className="p-4 bg-slate-950 border border-slate-800 rounded-xl">
                <h3 className="text-sm font-semibold text-slate-200 mb-2">Alertes</h3>
                {summary.alerts.length === 0 ? (
                  <p className="flex items-center gap-2 text-xs text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    Aucune alerte : remplissage sous 75 %, aucun port en défaut, marges optiques correctes.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {summary.alerts.map((a) => (
                      <li key={`${a.entity.kind}-${a.entity.id}-${a.message}`}>
                        <button
                          onClick={() => pick(a.entity)}
                          className="w-full flex items-center gap-2 text-left text-xs text-slate-200 hover:text-white"
                        >
                          <AlertTriangle
                            className={`w-4 h-4 shrink-0 ${a.level === 'critical' ? 'text-rose-400' : 'text-amber-400'}`}
                          />
                          {a.message}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
                <OccupancyList
                  title="Tiroirs optiques"
                  unit="ports"
                  items={summary.panels}
                  onPick={(o) => pick({ kind: 'equipment', id: o.id })}
                />
                <OccupancyList
                  title="Baies"
                  unit="U"
                  items={summary.racksOccupancy}
                  onPick={(o) => pick({ kind: 'rack', id: o.id })}
                />
                <OccupancyList
                  title="Chemins de câbles"
                  unit="fibres"
                  items={summary.pathways}
                  onPick={(o) => pick({ kind: 'pathway', id: o.id })}
                />
              </div>
              <p className="text-[11px] text-slate-500">
                Seuils : orange à partir de 75 %, rouge à partir de 90 %.
              </p>
            </>
          ) : tab === 'rooms' ? (
            <div className="space-y-4">
              {summary.roomsInventory.map((inv) => (
                <RoomCard key={inv.room.id} inv={inv} onPick={pick} />
              ))}
            </div>
          ) : tab === 'circuits' ? (
            <CircuitTable circuits={summary.circuitList} onPick={(id) => pick({ kind: 'cross_connect', id })} />
          ) : (
            <>
              <p className="text-xs text-slate-400">
                Chaque rocade est un câble multi-fibres. Le port n d’un tiroir utilise les brins 2n-1 et 2n ; en
                mono-fibre, seul le premier. Entouré en ambre : brin à moitié branché (jarretière d’un seul côté) ; en vert : route optique complète (jarretière des deux côtés). Survolez un brin pour voir son circuit.
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-400">
                {FIBER_COLOR_CODE.map((c, i) => (
                  <span key={c.name} className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full border border-slate-600" style={{ background: c.hex }} />
                    {i + 1} {c.name.toLowerCase()}
                  </span>
                ))}
              </div>
              <div className="grid lg:grid-cols-2 gap-4">
                {summary.trunks.map((cable) => (
                  <TrunkStrandsCard
                    key={cable.key}
                    cable={cable}
                    onPick={() => pick({ kind: 'fiber', id: cable.fiberId })}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
