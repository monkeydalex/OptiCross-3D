# OptiCross 3D

Simulateur 3D/2D de cross-connect et d'infrastructure télécom. Il modélise trois salles d'un datacenter (opérateur télécom, salle MMR de l'hébergeur, client), leurs baies posées sur des dalles de 60 × 60 cm, et chaque fibre optique : jarretières, rocades 12FO/24FO aériennes ou sous faux plancher, cross-connects mono ou bi-fibre. Il calcule le bilan optique de chaque liaison, suit l'occupation du site et produit les documents de terrain.

**Démo en ligne : https://monkeydalex.github.io/OptiCross-3D/**

> Les données du site d'exemple (nom du datacenter, adresse, opérateur, client, numéros de commande) sont fictives.

## Fonctionnalités

### Visualiser
- **Vue 3D** (Three.js) des salles, baies, équipements, chemins de câbles et fibres, avec vues prédéfinies et pilotage au clavier (Z Q S D).
- **Parcours mis en évidence** : le circuit choisi s'illumine de bout en bout, avec un bandeau qui résume salles traversées, longueur, perte et signal reçu.
- **Rocades en surbrillance** (touche R), **vue sous faux plancher**, **vue éclatée** des baies, halo lumineux désactivable.
- **Plan 2D** interactif : calepinage des baies sur les dalles, parcours des rocades (aériennes ou sous plancher).
- **Visite guidée** : sept étapes commentées pour présenter le site.

### Suivre
- **Tableau de bord** (menu du haut, touche B) :
  - chiffres clés, alertes de remplissage (75 % et 90 %), ports en défaut, marges optiques ;
  - occupation des tiroirs, des baies et des chemins de câbles ;
  - inventaire par salle et par baie ;
  - bilan de chaque circuit ;
  - brins de chaque rocade, tube par tube, au code couleur normalisé.
- **Recherche globale** (Ctrl+K) : port, câble, baie, circuit… la vue se place sur l'élément trouvé.

### Modifier
- **Atelier de brassage** : poser ou retirer jarretières, rocades et cross-connects, avec contrôle des ports déjà occupés.
- **Éditeur** : noms, codes et attributs personnalisés de chaque élément.
- **Bibliothèque** d'équipements : installer tiroirs, routeurs et switchs dans les baies, avec contrôle des emplacements libres.
- Annuler / rétablir (Ctrl+Z / Ctrl+Y), sauvegarde automatique dans le navigateur, enregistrement et ouverture d'un fichier `.json`.

### Documenter
- **Dossier technique** en PDF et **schéma** en SVG.
- **Étiquettes de câbles** à QR code, prêtes à imprimer (24 par page A4).
- **Fiche de brassage** du circuit, à cocher et signer sur le terrain.

### Utiliser partout
- Application installable (PWA), utilisable hors connexion après une première visite, avec bandeau de mise à jour.
- Interface adaptée au téléphone, à la tablette et à l'ordinateur ; aide intégrée avec glossaire et raccourcis (touche ?).

## Lancer en local

Prérequis : [Bun](https://bun.sh).

```bash
bun install
bun run dev      # http://localhost:3000
bun run lint     # vérification des types (tsc --noEmit)
bun test         # tests unitaires
bun run build    # build de production dans dist/
```

Chaque push sur `main` lance la CI (types, tests, build) puis publie le site sur GitHub Pages.

## Organisation du code

| Dossier | Contenu |
|---|---|
| `src/components/` | Scène 3D, plan 2D, atelier de brassage, éditeur, bibliothèque, tableau de bord, recherche, aide |
| `src/utils/` | Calculs optiques, routage des câbles, calepinage, indicateurs du site, exports PDF/SVG, documents terrain, sauvegarde |
| `src/data/` | Site d'exemple |
| `src/types/` | Modèle de données (salles, baies, équipements, ports, fibres, circuits) |

## Stack

React 19, Three.js, Tailwind CSS 4, Vite 8, TypeScript 7, jsPDF, qrcode, Bun.

## Licence

[ISC](LICENSE)
