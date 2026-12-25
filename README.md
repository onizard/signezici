# Signez ici

Faire signer un même PDF par plusieurs personnes, à distance, et récupérer un seul fichier signé.

- **Administrateur** (`/`) : dépose un PDF, obtient un lien, l'envoie. Voit les signatures arriver, les place dans le document s'il le souhaite et télécharge un seul PDF signé, avec une page récapitulative.
- **Signataire** (`/s/<lien>`) : ouvre le lien, lit le document à l'écran, écrit son nom, signe au doigt et envoie. Rien à télécharger ni à enregistrer.

**À signer, à parapher, ou les deux** : au dépôt, on choisit le type de document. Pour un document à parapher, le signataire trace ses initiales une seule fois ; elles sont reportées en bas à droite de chaque page.

**Deux documents, un seul lien** : on peut déposer un PDF à parapher et un PDF à signer ; ils sont réunis en un seul (le premier suivi du second). Le paraphe va sur les pages du premier, la signature sur le second.

**Plusieurs documents, une seule signature** : on peut choisir plusieurs PDF d'un coup ; ils sont réunis sous un seul lien. Chaque collaborateur signe une seule fois, et sa signature est reportée à la fin de chaque document (ou dans sa case, pour un document à tableau).

**Listes d'émargement** : si le PDF contient un tableau avec une colonne de noms et une colonne « Signature » (et éventuellement « Date »), les cases sont reconnues au dépôt. Chaque signataire choisit son nom dans la liste ; sa signature et la date du jour vont directement dans sa ligne.

Si la reconnaissance automatique ne trouve rien, « Indiquer les cases à la main » : on touche la case Signature puis la case Date de la première personne, et l'appli suit le quadrillage pour les lignes suivantes.

Signature électronique simple : adaptée aux notes de service, procédures et accusés de lecture, pas aux contrats.

## Ce qu'il y a dedans

- `server.js` : serveur Node sans dépendance. Les PDF et les signatures sont rangés dans un volume Docker (`/data`).
- `public/` : la page, son style, son code, et les bibliothèques PDF (pdf.js, pdf-lib) embarquées.
- `Dockerfile`, `docker-compose.yml`, `installer.sh` : installation sur le serveur.

## Installation sur le serveur (Ubuntu + Docker)

```sh
git clone https://github.com/onizard/signezici.git
cd signezici
sh installer.sh
```

Le script demande le mot de passe administrateur, crée `.env` et lance l'appli sur `127.0.0.1:18090`.

### Adresse publique (tunnel Cloudflare)

1. Dans Cloudflare Zero Trust → Networks → Tunnels, créer un tunnel (ou un nom public sur un tunnel existant), par exemple `signezici.mondomaine.fr`.
2. Avec un tunnel dédié : coller son jeton dans `.env` (`CF_TUNNEL_TOKEN=`), indiquer comme service `http://signezici:8080`, puis `sh installer.sh tunnel`.

### Mise à jour

```sh
cd signezici && git pull && sh installer.sh
```

Les documents et signatures sont conservés (volume `signezici-data`).

## À savoir

- Toute personne qui possède le lien d'un document peut le lire et le signer : le lien est long et impossible à deviner, mais il ne faut l'envoyer qu'aux signataires.
- Une personne qui signe deux fois sous le même nom remplace sa signature précédente.
- « Clore les signatures » bloque les nouveaux envois ; « Supprimer ce document » efface le PDF et ses signatures du serveur.
- Essai en local : `ADMIN_PASSWORD=unmotdepasse node server.js`, puis http://localhost:8080
