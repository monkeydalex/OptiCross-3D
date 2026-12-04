import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { TelecomSite } from '../types/telecom';
import { searchSite, type SearchResult } from '../utils/siteInsights';

interface GlobalSearchProps {
  site: TelecomSite;
  onClose: () => void;
  onPick: (result: SearchResult) => void;
}

// Palette de recherche (Ctrl+K) : port, câble, baie, circuit… puis la caméra s'y rend
export function GlobalSearch({ site, onClose, onPick }: GlobalSearchProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const results = useMemo(() => searchSite(site, query), [site, query]);

  useEffect(() => inputRef.current?.focus(), []);

  const choose = (r: SearchResult | undefined) => {
    if (!r) return;
    onPick(r);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/70 p-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center gap-3 px-4 border-b border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(results[active]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Rechercher un port, un câble, une baie, un circuit…"
            aria-label="Rechercher dans le site"
            className="flex-1 py-3.5 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 outline-none"
          />
          <kbd className="text-[10px] font-mono text-slate-500 border border-slate-700 rounded px-1.5 py-0.5">Échap</kbd>
        </div>
        {query.trim() !== '' && (
          <ul className="max-h-[50vh] overflow-y-auto py-1" role="listbox">
            {results.length === 0 && <li className="px-4 py-3 text-xs text-slate-400">Aucun résultat.</li>}
            {results.map((r, i) => (
              <li key={`${r.entity.kind}-${r.entity.id}`} role="option" aria-selected={i === active}>
                <button
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(r)}
                  className={`w-full flex items-center gap-3 px-4 py-2 text-left ${i === active ? 'bg-slate-800' : ''}`}
                >
                  <span className="w-24 shrink-0 text-[10px] font-medium text-slate-400">{r.kindLabel}</span>
                  <span className="min-w-0">
                    <span className="block font-mono text-xs text-slate-100 truncate">{r.title}</span>
                    <span className="block text-[11px] text-slate-500 truncate">{r.subtitle}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="px-4 py-2 border-t border-slate-800 text-[10px] text-slate-500">
          ↑ ↓ pour parcourir · Entrée pour y aller · sans accents ni majuscules
        </div>
      </div>
    </div>
  );
}
