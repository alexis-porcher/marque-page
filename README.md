# Marque-page

Application web de suivi de lectures : livres lus, en cours et à lire, notes sur cinq étoiles, commentaires, citations, listes et statistiques.

Adresse : https://alexis-porcher.github.io/marque-page/

L'application est conçue pour l'iPhone et s'installe depuis le navigateur. Elle fonctionne hors connexion, à l'exception de la recherche de livres, de couvertures et de résumés.

Ce dépôt contient uniquement le code source. Les données de lecture sont enregistrées sur l'appareil de l'utilisateur.

## Installation

**iPhone** : ouvrir l'adresse dans Safari, puis Partager > Sur l'écran d'accueil.

**Android** : ouvrir l'adresse dans Chrome, puis menu ⋮ > Ajouter à l'écran d'accueil > Installer. L'application n'a pas été testée sur Android.

**Héberger sa propre copie** : dupliquer le dépôt (fork), puis activer GitHub Pages dans Settings > Pages, sur la branche `main` et le dossier racine.

## Sauvegarde des données

La commande Réglages > Exporter produit un fichier JSON, que la commande Importer permet de restaurer sur le même appareil ou sur un autre. Ce fichier contient des données personnelles et ne doit pas être déposé dans un dépôt public.

### Synchronisation avec GitHub

L'application peut enregistrer une copie des données dans un dépôt GitHub privé à chaque modification.

1. Créer un dépôt privé, par exemple `mes-lectures`, initialisé avec un fichier README.
2. Dans les paramètres du compte GitHub, ouvrir Developer settings > Personal access tokens > Fine-grained tokens et créer un jeton limité à ce dépôt, avec la permission Contents en lecture et écriture (« Read and write »).
3. Dans l'application, ouvrir Réglages > Synchronisation automatique, puis saisir le nom du dépôt (`utilisateur/mes-lectures`) et le jeton.

Le jeton est conservé sur l'appareil et n'est pas inclus dans les exports. Il doit être renouvelé à son expiration.

Pour restaurer une version antérieure, télécharger le fichier `lectures.json` depuis l'historique du dépôt privé, puis l'importer dans l'application.

## Technique

L'application est écrite en HTML, CSS et JavaScript, sans framework ni étape de compilation. Les listes de prix littéraires et les sélections thématiques se trouvent dans `listes.json`.

Les couvertures et les résumés proviennent d'Apple Books, de la Bibliothèque nationale de France, d'Open Library, de Google Books et de Wikipédia.

Composants tiers : [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) pour la lecture des codes-barres et la police [Archivo](https://github.com/Omnibus-Type/Archivo).
