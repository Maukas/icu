# ICU Connection Graph

Extension Chrome MV3 pour visualiser les connexions reseau faites pendant la navigation. Chaque domaine devient un node, et chaque requete cree ou renforce une liaison entre la source et la destination.

## Fonctionnalites

- Capture des requetes `http` et `https` via `chrome.webRequest`.
- Graphe SVG interactif dans la popup de l'extension.
- Dashboard complet avec selection d'onglet, details par node et dernieres requetes.
- Controle de zoom dans la popup et le dashboard.
- Filtre/tri par type de ressource reseau.
- Blocage de domaines via des regles dynamiques Chrome.
- Blocage automatique optionnel d'une liste embarquee de domaines publicitaires et trackers connus.
- Import automatique EasyList/EasyPrivacy depuis `easylist.to`, sans fichier manuel.
- Mise en pause de la capture.
- Effacement par onglet ou global.
- Separation visuelle entre page courante, domaines internes, domaines tiers et erreurs.

## Installation locale

1. Ouvrir `chrome://extensions`.
2. Activer le mode developpeur.
3. Cliquer sur `Charger l'extension non empaquetee`.
4. Selectionner ce dossier : `c:\Users\mauka\OneDrive\Desktop\icu`.

## Utilisation

- Naviguer sur un site web.
- Ouvrir l'icone de l'extension pour voir le graphe de l'onglet actif.
- Cliquer sur un node pour voir son volume, ses erreurs et son role.
- Utiliser le select `Type` pour isoler les scripts, images, XHR/fetch, fonts, etc.
- Utiliser `Bloquer` sur un domaine selectionne pour bloquer ses futures requetes.
- Activer `Auto pub/trackers` pour appliquer la liste integree. Un domaine debloque depuis le graphe devient autorise localement meme s'il vient de cette liste.
- Utiliser `Importer EasyList/EasyPrivacy` pour telecharger les listes officielles et ajouter les domaines compatibles au blocage automatique.
- Utiliser l'icone dashboard pour ouvrir la vue detaillee.

## Structure

```text
manifest.json
src/
  background.js              Service worker, capture et stockage
  shared/graph-view.js       Rendu SVG force-directed sans dependance
  popup/                     Vue compacte de l'onglet actif
  dashboard/                 Vue detaillee multi-onglets
```

## Notes techniques

Chrome demande les permissions `webRequest`, `declarativeNetRequest`, `tabs`, `storage` et les permissions d'hote `http://*/*` / `https://*/*`. `webRequest` observe les connexions, tandis que `declarativeNetRequest` applique les blocages manuels et le blocage automatique embarque. Les donnees sont limitees et stockees dans `chrome.storage.local` pour survivre au redemarrage du service worker.

La liste automatique integree reste disponible hors ligne. Le bouton d'import recupere EasyList et EasyPrivacy depuis `https://easylist.to/easylist/easylist.txt` et `https://easylist.to/easylist/easyprivacy.txt`, puis extrait uniquement les regles reseau simples au format domaine, par exemple `||example.com^`. Les regles cosmetiques et les regles trop specifiques a un chemin ne sont pas importees.

L'import utilise 95% du plafond de regles dynamiques Chrome. Le plafond Chrome actuel pour les regles dynamiques `block` est 30000, donc l'extension se limite a 28500 regles actives et garde 5% de marge. Les regles manuelles et la liste integree sont deduites de ce budget avant d'importer EasyList/EasyPrivacy.
