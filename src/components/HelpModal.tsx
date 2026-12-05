import React from 'react';
import { X } from 'lucide-react';
import { IS_TOUCH, UNDO_SENTENCE } from '../utils/touch';

// Aide pour un utilisateur qui ne connaît ni l'application ni le métier de la fibre optique.
// S'ouvre à la première visite, puis à tout moment avec le bouton « ? » ou la touche « ? ».

const GLOSSARY: [string, string][] = [
  ['Fibre optique (OS2)', "Câble en verre qui transporte la lumière. OS2 désigne les fibres « monomodes » utilisées sur de longues distances : toutes les fibres de l'exemple sont de ce type."],
  ['FO, 12FO, 24FO', 'FO = fibre optique. Un câble 24FO contient 24 fibres.'],
  ['Baie', "Armoire métallique standard où l'on range les équipements, empilés par unités « U » (1U = 4,45 cm, une baie fait 42U)."],
  ['Tiroir optique', "Boîtier rangé dans une baie où arrivent les fibres. Il a deux faces : l'avant pour brancher les jarretières, l'arrière où arrive la rocade."],
  ['Jarretière', 'Cordon de fibre court et souple qui relie deux ports dans une même salle, en façade des baies.'],
  ['Rocade', "Gros câble de plusieurs fibres posé entre deux salles, raccordé à l'arrière des tiroirs, port à port : le port 03 d'un tiroir arrive sur le port 03 du tiroir de l'autre salle."],
  ['Salle MMR', "« Meet-Me Room », la salle de rencontre : salle neutre, réservée à l'hébergeur, où l'on relie un opérateur et un client."],
  ['Cross-connect', "La jarretière posée en salle MMR qui relie la baie de l'opérateur à celle du client. C'est ce que le client commande à l'hébergeur."],
  ['Mono-fibre / Bi-fibre', 'Bi-fibre : deux fibres, une par sens de transmission. Mono-fibre : une seule fibre pour les deux sens.'],
  ['PE et SWAG', "Équipements de l'opérateur : le PE (routeur de cœur) alimente un ou plusieurs SWAG (switchs d'agrégation), qui desservent les clients."],
  ['Chemin de câbles', 'Goulotte dans laquelle passent les câbles : au-dessus des baies (aérien) ou sous le faux plancher.'],
  ['Faux plancher', 'Plancher surélevé de 60 cm, fait de dalles de 60 × 60 cm. Des câbles peuvent passer dessous.'],
  ['Calepinage', 'Plan de pose des baies sur les dalles du sol : une baie occupe exactement une dalle.'],
  ['Brin, tube', "Une rocade regroupe ses fibres (brins) par tubes de 12. Brins et tubes suivent un code couleur normalisé : 1 bleu, 2 orange, 3 vert, 4 marron…"],
  ['Obturateur', 'Plaque pleine qui ferme un emplacement vide de la baie, à l’avant.'],
  ['Perte (dB)', "Affaiblissement de la lumière le long du parcours (longueur, connecteurs, soudures). Plus c'est petit, mieux c'est."],
  ['Signal reçu RX (dBm)', "Puissance de lumière qui arrive au bout. Elle doit rester au-dessus de ce que le récepteur sait capter : l'écart s'appelle la marge."],
];

const SHORTCUTS: [string, string][] = [
  ['Clic gauche + glisser', 'Tourner autour de la scène'],
  ['Clic droit + glisser', 'Déplacer la vue'],
  ['Molette', 'Zoomer / dézoomer'],
  ['Double-clic sur un objet', "S'en approcher"],
  ['Z Q S D ou flèches', 'Avancer, aller à gauche, reculer, aller à droite'],
  ['Page préc. / Page suiv.', 'Monter / descendre'],
  ['H', 'Masquer ou afficher le dock de contrôle (en bas)'],
  ['I', 'Mode immersif : masquer ou réafficher tous les panneaux'],
  ['L', 'Masquer ou afficher la légende'],
  ['R', 'Mettre en surbrillance les rocades (câbles entre les salles)'],
  ['Ctrl+K', 'Rechercher un port, un câble, une baie ou un circuit et y aller'],
  ['B', 'Ouvrir ou fermer le tableau de bord (occupation, brins, alertes)'],
  ['↑ ↓ puis Entrée', 'Dans la recherche : choisir un résultat et y aller'],
  ['?', 'Ouvrir cette aide'],
  ['Échap', 'Fermer la fenêtre ouverte, arrêter la visite guidée, ou abandonner le brassage en cours'],
  ['Ctrl+Z / Ctrl+Y', 'Annuler / rétablir la dernière modification'],
];

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-2">
    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-400">{title}</h3>
    {children}
  </section>
);

const Swatch: React.FC<{ className: string }> = ({ className }) => (
  <span className={`inline-block w-3 h-3 rounded-sm align-middle mr-1.5 ${className}`} />
);

export const HelpModal: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div
    className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-3 md:p-6"
    onClick={onClose}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-title"
      className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-5 md:p-6 space-y-6 text-sm text-slate-300 leading-relaxed"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="help-title" className="text-lg font-bold text-slate-100">
            Bienvenue dans OptiCross 3D
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Cette aide se rouvre à tout moment avec le bouton « ? » en haut, ou la touche « ? ».
          </p>
        </div>
        <button
          onClick={onClose}
          aria-label="Fermer l'aide"
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <Section title="À quoi sert l'application">
        <p>
          OptiCross 3D simule un centre d&apos;hébergement informatique (datacenter) avec trois salles : celle
          d&apos;un <strong>opérateur</strong> télécom, celle d&apos;un <strong>client</strong>, et entre les deux
          la <strong>salle MMR</strong> où l&apos;hébergeur les relie par de la fibre optique.
        </p>
        <p>
          On y voit en 3D les armoires (baies), les équipements et chaque câble, on suit le trajet d&apos;une
          liaison de bout en bout, on calcule si le signal arrive avec assez de puissance, et on peut poser ou
          retirer des câbles comme sur le terrain. Les noms et l&apos;adresse de l&apos;exemple sont fictifs.
        </p>
      </Section>

      <Section title="Lire la scène">
        <ul className="space-y-1.5">
          <li>
            <Swatch className="bg-sky-500" />
            <strong>Bleu</strong> : côté opérateur (salle et rocade 24FO).
          </li>
          <li>
            <Swatch className="bg-amber-400" />
            <strong>Ambre</strong> : salle MMR et cross-connect.
          </li>
          <li>
            <Swatch className="bg-emerald-500" />
            <strong>Vert</strong> : côté client (salle et rocade 12FO).
          </li>
          <li>
            <Swatch className="bg-yellow-300" />
            <strong>Jaune</strong> : jarretières (cordons courts dans une même salle).
          </li>
          <li>
            Le <strong>parcours sélectionné</strong> brille et des points lumineux le parcourent ; les autres câbles
            sont estompés. Choisissez-en un autre dans « Scénario » en bas de l&apos;écran.
          </li>
          <li>
            Chaque baie a une <strong>face avant</strong> (jarretières, côté allée) et une <strong>face
            arrière</strong> (rocades).
          </li>
          <li>
            Certains câbles passent <strong>sous le faux plancher</strong> : le bouton « Sous faux plancher » rend
            les dalles transparentes pour les voir.
          </li>
          <li>
            Le <strong>bandeau en haut à gauche</strong> résume le parcours : salles traversées, longueur, perte et
            signal reçu, avec un verdict (correct, à surveiller ou insuffisant).
          </li>
        </ul>
      </Section>

      <Section title="Premiers pas">
        <ol className="list-decimal pl-5 space-y-1">
          <li>Choisissez un parcours dans « Scénario », en bas : il s&apos;illumine dans la scène.</li>
          <li>Faites tourner la vue (clic gauche + glisser) et double-cliquez sur une baie pour vous en approcher.</li>
          <li>
            {IS_TOUCH
              ? 'Touchez un élément pour ouvrir sa fiche dans l’éditeur.'
              : 'Survolez un élément pour lire sa fiche ; cliquez dessus pour la modifier dans l’éditeur.'}
          </li>
          <li>Pour poser ou retirer un câble, ouvrez « Brassage » dans le menu du haut : un mode d&apos;emploi y est intégré.</li>
          <li>
            Directement en 3D : {IS_TOUCH ? 'touchez' : 'cliquez sur'} un port pour ouvrir sa fiche (jarretière branchée devant, rocade
            derrière, « Débrancher », « Brancher depuis ce port », « Voir l&apos;autre bout »). Une fois le départ
            choisi, les ports où l&apos;on peut arriver s&apos;allument en vert ; les autres restent gris, et
            {IS_TOUCH ? ' en toucher un' : ' son infobulle'} dit pourquoi. Une jarretière reste dans la salle (25 m au plus). Pour changer de salle, on la
            branche sur un tiroir de rocade : la rocade, déjà posée, prolonge d&apos;office la liaison jusqu&apos;au
            même numéro de port dans l&apos;autre baie. {UNDO_SENTENCE}
          </li>
          <li>
            Votre travail est enregistré automatiquement dans ce navigateur. « Fichier &amp; Export » permet de
            l&apos;enregistrer dans un fichier, de rouvrir un fichier, d&apos;exporter un dossier PDF, d&apos;imprimer
            des étiquettes ou une fiche de brassage, ou de revenir à l&apos;exemple de départ.
          </li>
        </ol>
      </Section>

      <Section title="Outils de suivi et de terrain">
        <ul className="space-y-1.5">
          <li>
            <strong>Tableau de bord</strong> (menu du haut, ou touche B) : chiffres clés du site, alertes de
            remplissage, occupation de chaque tiroir et de chaque baie. Son onglet « Rocades et brins » montre,
            tube par tube, les brins libres et ceux utilisés par un circuit. Un clic sur une ligne amène la vue
            sur l&apos;élément.
          </li>
          <li>
            <strong>Recherche</strong> (loupe en haut, ou Ctrl+K) : tapez un code de port, de câble, de baie ou de
            circuit, sans vous soucier des accents ; Entrée amène la vue dessus et ouvre sa fiche.
          </li>
          <li>
            <strong>Documents pour le terrain</strong> (« Fichier &amp; Export », rubrique « Pour le terrain ») :
            planche d&apos;étiquettes de câbles à QR code à imprimer, et fiche de brassage du circuit affiché, à
            cocher et signer sur place.
          </li>
          <li>
            <strong>Visite guidée</strong> (bouton dans les contrôles du bas) : la caméra présente le site en sept
            étapes commentées ; Échap l&apos;arrête.
          </li>
          <li>
            <strong>Rocades en surbrillance</strong> (touche R) fait ressortir tous les câbles entre salles ;
            <strong> Effets lumineux</strong> coupe le halo si l&apos;animation est saccadée.
          </li>
        </ul>
      </Section>

      <Section title="Petit glossaire">
        <dl className="grid grid-cols-1 md:grid-cols-[11rem_1fr] gap-x-4 gap-y-2">
          {GLOSSARY.map(([term, definition]) => (
            <React.Fragment key={term}>
              <dt className="font-semibold text-slate-100">{term}</dt>
              <dd className="text-slate-300 mb-1 md:mb-0">{definition}</dd>
            </React.Fragment>
          ))}
        </dl>
      </Section>

      <Section title={IS_TOUCH ? 'Avec une souris et un clavier' : 'Souris et clavier'}>
        <table className="w-full text-left text-xs">
          <tbody>
            {SHORTCUTS.map(([keys, action]) => (
              <tr key={keys} className="border-b border-slate-800 last:border-0">
                <td className="py-1.5 pr-4 font-mono text-amber-300 whitespace-nowrap">{keys}</td>
                <td className="py-1.5">{action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Installer l'application, hors connexion">
        <p>
          OptiCross 3D peut s&apos;installer comme une application (icône « Installer » dans la barre d&apos;adresse
          de Chrome ou Edge, « Ajouter à l&apos;écran d&apos;accueil » sur téléphone). Après une première ouverture,
          elle fonctionne aussi sans connexion ; un bandeau prévient quand une nouvelle version est disponible.
        </p>
      </Section>

      <div className="flex justify-end">
        <button
          onClick={onClose}
          className="px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg"
        >
          Commencer
        </button>
      </div>
    </div>
  </div>
);
