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
# Elle reste coupée pour une personne seule sur son poste, la seule configuration où le serveur
# démarre sans connexion (`config.singleUser`). Escouade (#496) : ce script ne refait pas la règle,
# il demande au serveur sa décision. `server/scripts/mode-une-personne.ts` appelle la fonction que
# le serveur suit au démarrage (`modeUnePersonne`, server/src/config.ts) : un fournisseur
# d'identité ou une autorité d'organisation (`OPENBOT_ORGANIZATION_AUTH_URL`) y comptent pour
# plusieurs personnes. La commande tourne comme l'API : depuis /app/server, sous `apiuser`, avec le
# même bun et le même environnement.
#
# Dans le doute, séparer. Seule la réponse `une-personne`, seule sur sa ligne, coupe la séparation.
# Une commande qui échoue (le serveur refuserait de démarrer), qui ne répond pas, qui répond autre
# chose ou qui dépasse son délai la laisse allumée. Le délai : une commande qui pendrait ne retient
# pas l'ordinateur au démarrage.
#
# Une valeur posée par l'exploitant (`on` ou `off`) n'est jamais remplacée : ce script n'est appelé
# que si la variable est absente ou vide. Il écrit `on` ou `off` sur la sortie standard.
set -eu

decision=$(
  cd /app/server || exit 1
  export HOME=/home/apiuser
  # Escouade (#994) : reposé ici, après l'environnement du conteneur, si bien qu'aucun `-e` ne le
  # rouvre. Bun le lit au lancement, pas dans le `process.env` qu'écrit sovereign-defaults.ts.
  export DO_NOT_TRACK=1
  timeout -k 5 60 s6-setuidgid apiuser /usr/local/bin/bun scripts/mode-une-personne.ts 2>/dev/null
) || decision=

case "$decision" in
  une-personne) echo off ;;
  plusieurs-personnes) echo on ;;
  *)
    echo "Escouade : la décision « une personne ou plusieurs » du serveur ne se lit pas, les dossiers des collègues IA sont séparés (COMPUTER_SEPARATE_WORKSPACES=on)." >&2
    echo on
    ;;
esac
