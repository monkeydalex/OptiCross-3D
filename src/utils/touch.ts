// Écran tactile : ni survol, ni Échap, ni Ctrl+Z. Les consignes citent alors le bouton ↶ de l'en-tête.
export const IS_TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

// Fin de message après une modification : comment l'annuler
export const UNDO_HINT = IS_TOUCH ? 'Bouton ↶ en haut pour annuler.' : 'Ctrl+Z pour annuler.';

// Dans une consigne : « … Ctrl+Z annule. »
export const UNDO_SENTENCE = IS_TOUCH ? 'Le bouton ↶ en haut annule.' : 'Ctrl+Z annule.';
