// Historique Annuler / Rétablir : piles d'états précédents (past) et annulés (future).
export interface History<T> {
  past: T[];
  future: T[];
}

export const createHistory = <T,>(): History<T> => ({ past: [], future: [] });

// Une modification : l'état d'avant entre dans le passé, ce qui pouvait être rétabli est perdu
export function recordChange<T>(history: History<T>, previous: T, limit = 50): History<T> {
  return { past: [...history.past, previous].slice(-limit), future: [] };
}

export function undo<T>(history: History<T>, current: T): { history: History<T>; value: T } | null {
  if (history.past.length === 0) return null;
  const value = history.past[history.past.length - 1];
  return {
    value,
    history: { past: history.past.slice(0, -1), future: [current, ...history.future] },
  };
}

export function redo<T>(history: History<T>, current: T): { history: History<T>; value: T } | null {
  if (history.future.length === 0) return null;
  const [value, ...rest] = history.future;
  return { value, history: { past: [...history.past, current], future: rest } };
}
