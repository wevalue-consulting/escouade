<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Préserver les messages lors d’un retour de version

**Ne démarrez pas v0.2.26 sur une file non vide.** Son journal s’arrête à 0108. Même si
PostgreSQL accepte ses requêtes, ce serveur peut envoyer un message qui attend la confirmation
de la personne (0109). Il peut aussi chercher l’identifiant de la prise au lieu de celui de la
réponse dans le fil (0110) et renvoyer une réponse déjà reçue après la perte de son accusé.

Appliquez la même précaution à toute version qui ignore l’un de ces états ou dont la prise en
charge reste incertaine. Un essai réussi entre deux versions qui gèrent ces états, avec les mêmes
migrations, ne valide pas v0.2.26.

## Contrôler à l’arrêt

1. Bloquez les nouveaux envois et suspendez les relances automatiques. Attendez la fin des
   traitements, arrêtez les serveurs, les travailleurs et les tâches planifiées. Vérifiez avec
   l’exploitant que leurs transactions sont terminées, y compris les transactions préparées.
   En cas de doute, gardez les traitements arrêtés. Conservez une sauvegarde cohérente de la
   base complète, des clés et de la configuration de la même version.
2. Gardez uniquement PostgreSQL disponible. Pour une base embarquée, utilisez la même version
   de PostgreSQL sur le volume existant, sans démarrer l’API ni exposer de port public.
   Vérifiez auprès de l’hébergeur le serveur principal, le port, la base et le schéma utilisés
   par l’instance. Reprenez son `DATABASE_URL` depuis le gestionnaire de secrets, avec les mêmes
   paramètres TLS et le même chemin de recherche des tables. Le compte doit voir toutes les lignes
   de `queued_messages` et de `channel_threads`.
3. Depuis la racine du dépôt **qui contient le contrôle**, dépendances installées, exécutez
   la commande suivante. Ne passez ni adresse ni secret en argument.

   ```sh
   bun --no-env-file server/scripts/verifier-repli-messages.ts
   ```

| Sortie | Décision |
|---|---|
| 0 et les quatre compteurs à zéro | La file ne bloque pas le repli à cet instant. Vérifiez séparément le schéma, les autres traitements, les droits et les accords Grist avant tout démarrage. |
| 1 | Gardez une version compatible. Même un message ordinaire, lu ou déjà pris, ou un fil encore actif suspend le repli. |
| 2, interruption, résultat incomplet ou inattendu | Ne démarrez pas l’ancienne version. Vérifiez l’arrêt, la base principale, les droits et la présence des colonnes de 0109 et 0110. Recommencez le contrôle. |

`total` compte toutes les lignes de la file. `confirmations` compte celles qui portent
le drapeau de confirmation et `correspondances` celles liées à un identifiant de réponse.
Ces deux compteurs peuvent se recouper. `actifs` compte séparément les fils dont l’échéance
de travail est encore à venir. Le contrôle ne lit aucun texte de message.

La commande utilise une transaction en lecture seule et prend temporairement le verrou
d’instance. Elle refuse un réplica en récupération, une lecture filtrée par les politiques de
lignes, une base dont le nom diffère de l’adresse ou des verrous d’écriture sur les deux tables.
Elle ne peut pas distinguer deux installations de même nom, détecter tout processus encore
en activité ni empêcher une écriture ultérieure. Maintenez l’arrêt et recommencez si un
traitement repart, si la cible change ou après restauration.

## Reprendre avec une version compatible

- Conservez la file et l’historique ensemble. Ne modifiez ni les lignes, ni les marqueurs,
  ni le journal de migrations. Ne provoquez aucun envoi pour faire baisser les compteurs.
- En cas de restauration, travaillez d’abord sur une base isolée. Vérifiez ce qui a été reçu
  ou envoyé depuis la sauvegarde avant d’autoriser toute reprise. S’il reste un doute, gardez
  l’arrêt et rapprochez les opérations avec l’exploitant. Une sauvegarde ancienne peut avoir
  perdu une réponse, une décision ou le lien qui empêchait un doublon.
- Conservez le mode Grist d’origine et suivez aussi la [procédure des accords Grist](grist.md#avant-de-passer-du-mode-services-au-mode-instance-ou-inversement).
  Une ancienne version peut ignorer le contrôle du mode.
- Une fois les autres contrôles satisfaits, repartez avec la dernière version connue pour
  gérer **les deux états**, sa configuration et ses clés. Elle peut reprendre immédiatement
  les messages ordinaires. Elle rapproche les réponses déjà inscrites dans le fil et laisse à
  la personne le choix de confirmer les messages suspendus. Ne demandez pas de recopier une
  réponse dont l’accusé manque. Pour envisager de nouveau une ancienne version, refaites toute
  la procédure à l’arrêt.
