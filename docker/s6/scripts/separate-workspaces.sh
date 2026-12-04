#!/bin/sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Escouade : la valeur par défaut de COMPUTER_SEPARATE_WORKSPACES dans l'image tout-en-un.
#
# Le poste de travail de cette image sert tous les collègues IA de toutes les personnes. Sans
# dossier par collègue, chacun range ses fichiers à la racine du même volume, et un collègue IA
# peut lister et lire les fichiers de quelqu'un d'autre. Dès que plusieurs personnes se connectent,
# la séparation est donc allumée par défaut (#26).
#
# Elle reste coupée pour une personne seule sur son poste : `OPENBOT_SINGLE_USER=true` (ou son
# ancien nom `OPENBOT_DEV_NO_AUTH`) sans aucun fournisseur d'identité, la seule configuration où le
# serveur démarre sans connexion (server/src/auth/dev-actor.ts). Avec un fournisseur, le serveur
# fait se connecter les gens, et la séparation s'allume.
#
# Une valeur posée par l'exploitant (`on` ou `off`) n'est jamais remplacée : ce script n'est appelé
# que si la variable est absente ou vide. Il écrit `on` ou `off` sur la sortie standard.
set -eu

trimmed() {
  printf %s "$1" | tr -d '[:space:]'
}

single_user=false
if [ "$(trimmed "${OPENBOT_SINGLE_USER:-}")" = true ] || [ "$(trimmed "${OPENBOT_DEV_NO_AUTH:-}")" = true ]; then
  single_user=true
fi

for provider in PROCONNECT_CLIENT_ID GOOGLE_OAUTH_CLIENT_ID MICROSOFT_OAUTH_CLIENT_ID OKTA_OAUTH_CLIENT_ID; do
  eval "value=\${$provider:-}"
  if [ -n "$(trimmed "$value")" ]; then
    single_user=false
  fi
done

if [ "$single_user" = true ]; then
  echo off
else
  echo on
fi
