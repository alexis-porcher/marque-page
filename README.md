# Marque-page

Journal de lecture personnel (application web installable sur iPhone).

## Installer
1. Sur github.com, crée un dépôt **public** nommé `marque-page` (il ne contient que le code, jamais tes lectures).
2. « Add file » > « Upload files » : dépose tous les fichiers de ce dossier, puis « Commit changes ».
3. Settings > Pages > « Deploy from a branch », branche `main`, dossier `/ (root)`, « Save ».
4. Après une ou deux minutes, l'adresse est `https://TON-NOM.github.io/marque-page/`.
5. Sur l'iPhone, ouvre cette adresse **dans Safari** > Partager > « Sur l'écran d'accueil ».
6. Ouvre l'application depuis son icône, puis « Importer mes lectures » et choisis `mes-lectures.json`.

Ne dépose pas `mes-lectures.json` dans ce dépôt public.

## Synchronisation automatique (facultatif)
1. Crée un second dépôt, **privé**, par exemple `mes-lectures`, en cochant « Add a README ».
2. Settings du compte > Developer settings > Personal access tokens > Fine-grained tokens > « Generate new token ».
3. « Only select repositories » : choisis uniquement `mes-lectures`. Permissions > Contents : « Read and write ».
4. Dans l'application : Réglages > Synchronisation automatique. Saisis `TON-NOM/mes-lectures` et le jeton.

Le jeton reste sur le téléphone et n'est pas inclus dans les exports. À son expiration, crée-en un nouveau et reconnecte.
Chaque copie est un commit : pour revenir en arrière, ouvre l'historique de `lectures.json`, télécharge la version voulue, puis Réglages > Importer > « Restaurer ».

## Mettre à jour
Remplace les fichiers modifiés dans le dépôt. L'application prend la nouvelle version toute seule à l'ouverture suivante, sans toucher à tes données.
