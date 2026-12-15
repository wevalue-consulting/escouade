<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Mettre à niveau pgvector sur un volume embarqué

L'image intégrée fournit pgvector 0.8.7. Elle prévient l'exploitant si la version SQL est
insuffisante ou invérifiable, même quand `/health` répond normalement. Seul l'exploitant
décide de la mise à niveau. Cette procédure concerne un volume PostgreSQL 16 déjà migré,
où la bibliothèque est disponible en 0.8.7 et l'extension SQL encore active en 0.6.0.
Pour les prérequis d'une base neuve ou gérée, voir [le déploiement](deployment.md#contenu-de-limage).

1. Relever les versions dans la base principale. Pour une base gérée, demander ce contrôle à
   l'administrateur. Pour le volume embarqué PostgreSQL 16, commencer sur une copie restaurée.
   Avant de toucher au volume d'origine, interrompre les demandes, arrêter les traitements et
   le conteneur, suspendre les relances automatiques, sauvegarder **tout** le volume à froid
   et vérifier sa restauration. Conserver l'ancienne image et la configuration correspondante.
2. Sur un volume arrêté, démarrer uniquement PostgreSQL. `VOLUME` désigne le volume existant,
   `IMAGE` la nouvelle image intégrée épinglée. Vérifier le nom du volume, la version majeure
   et l'absence de tout autre processus qui l'utilise. Ne publier aucun port. Pour chaque
   passage, utiliser un terminal dédié, dans le même contexte Docker jusqu'à l'arrêt.
   Exécuter le bloc en entier. Il efface tout identifiant précédent et refuse de poursuivre
   si l'inspection du volume ou le démarrage échoue.

   ```sh
   PG_MAINTENANCE=
   PG_MAINTENANCE=$(
     docker volume inspect -- "${VOLUME:?Volume requis}" >/dev/null || exit 1
     docker run --rm -d --network none --user postgres \
       --mount "type=volume,source=$VOLUME,target=/var/lib/postgresql,volume-nocopy" \
       --entrypoint /usr/lib/postgresql/16/bin/postgres "${IMAGE:?Image requise}" \
       -D /var/lib/postgresql/data -c listen_addresses=127.0.0.1
   ) || PG_MAINTENANCE=
   printf 'Conteneur temporaire %s\n' "${PG_MAINTENANCE:?Démarrage impossible}"
   ```

   Sans identifiant, arrêter la procédure. Vérifier ensuite que la base est prête.
   Si le serveur démarre encore, répéter uniquement cette vérification.

   ```sh
   docker exec -u postgres "${PG_MAINTENANCE:?Démarrage requis}" \
     /usr/lib/postgresql/16/bin/pg_isready -h 127.0.0.1 -U openbot -d openbot
   ```

3. Quand PostgreSQL accepte les connexions, ouvrir une session avec le propriétaire de l'extension.
   Pour une base embarquée initialisée par l'image, le compte d'exploitation est `openbot`.
   Utiliser le fichier du volume sans afficher son contenu.

   ```sh
   docker exec -it -u postgres "${PG_MAINTENANCE:?Démarrage requis}" sh -ec '
     export PGPASSWORD=$(cat /var/lib/postgresql/pgpassword)
     exec /usr/lib/postgresql/16/bin/psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U openbot -d openbot
   '
   ```

   ```sql
   SELECT default_version, installed_version
   FROM pg_available_extensions WHERE name = 'vector';
   ```

4. Sur une installation migrée en 0.6.0 avec 0.8.7 disponible, l'exploitant peut alors exécuter
   [la mise à niveau de l'extension](https://github.com/pgvector/pgvector#upgrading) dans cette
   base. Si les deux versions sont déjà 0.8.7, passer au contrôle final. En cas de version absente,
   plus récente ou inattendue, vérifier le chemin de mise à niveau avant toute intervention.

   ```sql
   ALTER EXTENSION vector UPDATE TO '0.8.7';
   ```

5. Quitter psql avec `\q`. Dans le même terminal, reprendre les deux commandes de l'étape 3
   pour ouvrir une nouvelle session sur ce conteneur et relire les deux versions. Attendre
   0.8.7 pour les deux. Quitter psql puis arrêter ce conteneur. L'option `--rm` le retire
   après l'arrêt et conserve le volume nommé.

   ```sh
   docker stop --time 120 "${PG_MAINTENANCE:?Démarrage requis}" && unset PG_MAINTENANCE
   ```

   Après redémarrage normal, vérifier le journal
   de migration et le rappel sur deux comptes de test distincts avant de rouvrir le service.
   Si le contrôle échoue, maintenir les traitements arrêtés. Pour revenir en arrière, restaurer
   la sauvegarde vérifiée dans un volume distinct avec l'ancienne image, puis vérifier les données
   avant reprise. Garder le volume modifié pour diagnostic. Ne pas supprimer l'extension, les
   colonnes et les index qui en dépendent. Ne pas lancer l'ancienne image sur le volume mis à jour.
