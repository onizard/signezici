#!/bin/sh
# Installation ou mise à jour de Signez ici sur le serveur.
# Usage : sh installer.sh            (appli seule, port local)
#         sh installer.sh tunnel     (appli + tunnel Cloudflare dédié)
set -e
cd "$(dirname "$0")"
if [ ! -f .env ]; then
  cp .env.example .env
  printf "Choisissez le mot de passe administrateur (8 caractères minimum) : "
  stty -echo 2>/dev/null || true; read -r MDP; stty echo 2>/dev/null || true; echo
  if [ "${#MDP}" -lt 8 ]; then echo "Trop court. Rien n'a été lancé."; rm .env; exit 1; fi
  grep -v '^ADMIN_PASSWORD=' .env.example > .env
  printf 'ADMIN_PASSWORD=%s\n' "$MDP" >> .env
  chmod 600 .env
  echo "Fichier .env créé."
fi
if [ "$1" = "tunnel" ]; then
  if ! grep -q '^CF_TUNNEL_TOKEN=.\+' .env; then echo "Renseignez CF_TUNNEL_TOKEN dans .env puis relancez."; exit 1; fi
  docker compose --profile tunnel up -d --build
else
  docker compose up -d --build
fi
sleep 3
PORT=$(grep '^PORT_LOCAL=' .env | cut -d= -f2); PORT=${PORT:-18090}
if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null; then echo "C'est fait : Signez ici tourne sur http://127.0.0.1:$PORT"; else echo "L'appli ne répond pas. Regardez : docker logs signezici"; exit 1; fi
