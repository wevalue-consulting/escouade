// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#189) : les mots du registre d'audit en français.
 *
 * La colonne Action de **Paramètres > Activité** et de **Administration > Registre**, ses filtres par
 * type et le rapport d'activité qu'un collègue IA affiche dans une conversation lisaient « Save a
 * file » à côté de « VALIDÉ PAR L'AGENT ». `audit-words.ts` garde ses mots anglais, mot pour mot, pour
 * le serveur (la consigne d'une question au registre les donne au modèle) et pour l'interface en
 * anglais ; ses fonctions prennent une langue, et l'interface la leur passe par
 * `app/src/lib/i18n/audit-words.ts`.
 *
 * Chaque table est indexée comme son homologue anglaise, par le nom enregistré (le type de
 * l'événement, l'outil d'une action, la modification d'un paramètre), et non par la phrase anglaise :
 * deux événements qui disent la même chose en anglais peuvent ainsi se dire autrement en français.
 * À l'infinitif, comme la colonne des maquettes (« Ouvrir un terminal », écran 5 de
 * `docs/maquettes/maquettes.html`) : ce qui a été demandé, pas ce qui en est sorti, que dit la
 * colonne Décision. Les mots du glossaire (`docs/souverainete/glossaire-interface.md`) : collègue IA,
 * application, compétence, tâche programmée, validation, règles d'action, registre ; l'agent est la
 * personne. Apostrophe droite seulement.
 *
 * `shared/audit-words-fr.test.ts` vérifie que chaque clé anglaise a sa traduction, non vide, et
 * aucune autre.
 */

import type { AuditEffect, AuditIntent } from "./audit-filters";

export const AUDIT_INTENT_WORDS_FR: Readonly<Record<AuditIntent, string>> = {
  activate: "Activer un bouton ou un lien",
  type: "Saisir du texte ou appuyer sur une touche",
  unreadable_key: "Presser une combinaison de touches illisible",
  navigate: "Ouvrir une page",
  read: "Faire défiler ou lire une page",
  read_file: "Lire un fichier",
  download_file: "Télécharger un fichier",
  write_file: "Enregistrer un fichier",
  list_files: "Lister les fichiers",
  run_command: "Exécuter une commande",
  read_tool: "Consulter des données dans une application",
  write_tool: "Apporter une modification dans une application",
};

export const AUDIT_EFFECT_WORDS_FR: Readonly<Record<AuditEffect, string>> = {
  read: "Lecture",
  write: "Modification",
};

/** Les actions d'un ordinateur, par l'outil qu'une ligne enregistre. Voir `ACTIONS`. */
export const AUDIT_ACTION_WORDS_FR: Readonly<Record<string, string>> = {
  computer_navigate: "Ouvrir une page",
  computer_read: "Lire une page",
  computer_snapshot: "Examiner une page",
  computer_click: "Cliquer sur une page",
  computer_type: "Remplir un champ",
  computer_key: "Appuyer sur une touche",
  computer_scroll: "Faire défiler une page",
  computer_screenshot: "Faire une capture d'écran",
  // Les mêmes mots que l'étape bloquée dans la conversation (`OWN_TOOL_ATTEMPTS_FR`).
  computer_list_files: "Lister les fichiers",
  computer_read_file: "Lire un fichier",
  computer_write_file: "Enregistrer un fichier",
  computer_run_command: "Exécuter une commande",
  computer_download_file: "Télécharger un fichier",
  computer_handoff: "Passer l'ordinateur à l'agent",
  computer_request_help: "Demander de l'aide à l'agent",
  computer_request_secret: "Demander à l'agent de remplir un champ",
  computer_request_sign_in: "Demander à l'agent de se connecter",
  host_list_folders: "Consulter vos dossiers",
  host_list_files: "Lister les fichiers",
  host_read_file: "Lire un fichier",
  host_write_file: "Enregistrer un fichier",
  host_run_command: "Exécuter une commande",
  "bot/message_bot": "Demander à un autre collègue IA",
  "openbot/share_private_information": "Partager des informations privées",
};

/** Chaque événement du registre, par le type sous lequel il est enregistré. Voir `AUDIT_EVENT_WORDS`. */
export const AUDIT_EVENT_WORDS_FR: Readonly<Record<string, string>> = {
  "configuration.changed": "Modifier un paramètre",
  "credential.created": "Enregistrer un identifiant",
  "credential.rotated": "Remplacer un identifiant",
  "credential.rotation_refused": "Remplacer un identifiant",
  "credential.revoked": "Retirer un identifiant",
  "channel.routed": "Choisir un collègue IA pour un message",
  "channel.deleted": "Supprimer une conversation",
  "delivery.received": "Recevoir un message",
  "delivery.sent": "Envoyer un message",
  "delivery.opted_out": "Ne plus recevoir de messages",
  "delivery.failed": "Envoyer un message",
  "delivery.linked": "Connecter une application de messagerie",
  "delivery.unlinked": "Déconnecter une application de messagerie",
  "agent.dial_refused": "Joindre un collègue IA",
  "agent.stream_stalled": "Répondre",
  "agent.tool_limit_refused": "Commencer une réponse",
  "agent.turn_stopped": "Répondre",
  "agent.handoff_offered": "Passer le relais à un autre collègue IA",
  "agent.handoff_refused": "Passer le relais à un autre collègue IA",
  "agent.handoff_delivered": "Passer le relais à un autre collègue IA",
  "agent.handoff_failed": "Passer le relais à un autre collègue IA",
  "agent.handoff_retried": "Passer le relais à un autre collègue IA",
  "agent.consulted": "Consulter un autre collègue IA",
  "agent.consultation_failed": "Consulter un autre collègue IA",
  "agent.escalated": "Confier le travail à un agent",
  "agent.escalation_failed": "Confier le travail à un agent",
  "agent.escalation_refused": "Confier le travail à un agent",
  "mcp.tools_discovered": "Choisir les outils d'une exécution",
  "mcp.call_succeeded": "Utiliser une application",
  "mcp.call_rejected": "Utiliser une application",
  "mcp.call_failed": "Utiliser une application",
  "mcp.callback_refused": "Utiliser une application",
  "mcp.oauth_client_registered":
    "Configurer l'identification d'une application",
  "mcp.oauth_client_read_failed": "Vérifier l'identification d'une application",
  "mcp.connection_verified": "Vérifier une connexion",
  "mcp.account_connected": "Connecter un compte",
  "mcp.authorization_unreconciled": "Terminer la connexion d'un compte",
  "mcp.account_refused": "Connecter un compte",
  "mcp.refused_grant_revoked": "Révoquer l'accès d'un compte refusé",
  "mcp.refused_grant_left_live": "Révoquer l'accès d'un compte refusé",
  "mcp.unrecorded_grant_left_live": "Connecter un compte",
  "mcp.replaced_grant_revoked": "Révoquer le jeton remplacé d'un compte",
  "mcp.replaced_grant_left_live": "Révoquer le jeton remplacé d'un compte",
  "mcp.replaced_grant_kept": "Révoquer le jeton remplacé d'un compte",
  "mcp.replaced_grant_unsettled": "Révoquer le jeton remplacé d'un compte",
  "mcp.account_disconnected": "Déconnecter un compte",
  "mcp.authorization_cancelled": "Annuler la connexion d'un compte",
  "mcp.cancelled_grant_left_live": "Annuler la connexion d'un compte",
  "mcp.account_mode_changed": "Changer le compte qu'utilise une application",
  "shared_use.requested": "Demander à utiliser un compte partagé",
  "shared_use.approved": "Valider un compte partagé",
  "shared_use.declined": "Refuser un compte partagé",
  "shared_use.owner_approved": "Valider un compte partagé",
  "shared_use.owner_withdrawn": "Retirer un compte partagé",
  "app_access.requested": "Demander une application",
  "app_access.cancelled": "Annuler une demande d'application",
  "app_access.approved": "Valider une demande d'application",
  "app_access.dismissed": "Écarter une demande d'application",
  "app_access.refused": "Demander une application",
  // #561 : fermée sans validation, le collègue IA tenant déjà l'application demandée.
  "app_access.satisfied":
    "Clore une demande d'application déjà donnée au collègue IA",
  // #597 : la même clôture, en échec après le don ; le résultat de la ligne dit « Non abouti ».
  "app_access.satisfy_failed":
    "Clore les demandes d'une application déjà donnée au collègue IA",
  "app_access.owner_granted": "Partager une application",
  "app_access.owner_revoked": "Arrêter de partager une application",
  "plugin.grants_translated":
    "Choisir les actions d'un collègue IA d'après une description",
  "plugin.grants_changed":
    "Modifier les actions d'un collègue IA dans une application",
  "computer.action_allowed": "Utiliser l'ordinateur",
  "computer.action_refused": "Utiliser l'ordinateur",
  "computer.action_failed": "Utiliser l'ordinateur",
  "computer.action_stopped": "Utiliser l'ordinateur",
  "computer.help_requested": "Demander de l'aide à l'agent",
  "computer.help_cancelled": "Annuler une demande d'aide",
  "computer.control_taken": "Prendre la main sur l'ordinateur",
  "computer.control_released": "Rendre la main sur l'ordinateur",
  "computer.secret_requested": "Demander à l'agent de remplir un champ",
  "computer.secret_supplied": "Remplir un champ pour un collègue IA",
  "computer.sign_in_requested": "Demander à l'agent de se connecter",
  "computer.sign_in_code_requested": "Demander un code de connexion",
  "computer.sign_in_completed": "Se connecter sur l'ordinateur",
  "computer.sign_in_failed": "Se connecter sur l'ordinateur",
  "computer.sign_in_cancelled": "Annuler une connexion",
  "computer.stopped": "Arrêter l'ordinateur",
  "computer.reset": "Réinitialiser l'ordinateur",
  "computer.browser_cleared": "Vider le navigateur",
  "computer.updated": "Mettre à jour l'ordinateur",
  "computer.policy_loaded": "Démarrer l'ordinateur",
  "computer.policy_changed": "Modifier les règles d'action",
  "computer.policy_translated":
    "Écrire une règle d'action d'après une description",
  "computer.isolation_loaded": "Démarrer l'ordinateur",
  "computer.terminated": "Éteindre un ordinateur",
  "computer.terminated_inactive": "Éteindre un ordinateur inactif",
  "password.saved": "Enregistrer un mot de passe",
  "password.deleted": "Supprimer un mot de passe",
  "password.grant_added":
    "Autoriser un collègue IA à se connecter sans demander",
  "password.grant_removed":
    "Retirer l'autorisation de connexion d'un collègue IA",
  "password.grant_suspended":
    "Suspendre l'autorisation de connexion d'un collègue IA",
  "bot.declined": "Refuser une demande",
  "bot.created": "Créer un collègue IA",
  "bot.updated": "Modifier un collègue IA",
  "bot.duplicated": "Dupliquer un collègue IA",
  "bot.hidden": "Masquer un collègue IA",
  "bot.unhidden": "Afficher un collègue IA",
  "bot.pinned": "Épingler un collègue IA",
  "bot.unpinned": "Désépingler un collègue IA",
  "bot.deleted": "Supprimer un collègue IA",
  "bot.callback_token_issued": "Émettre le jeton de rappel d'un collègue IA",
  "bot.callback_token_revoked": "Révoquer le jeton de rappel d'un collègue IA",
  "bot.isolation_refused": "Donner à un collègue IA son propre ordinateur",
  "bot.external_endpoint_refused":
    "Relier un collègue IA à une adresse extérieure",
  "bot.paused": "Mettre en pause un collègue IA",
  "bot.resumed": "Relancer un collègue IA",
  "bot.reset": "Réinitialiser un collègue IA",
  "bot.notifications_changed": "Modifier les notifications d'un collègue IA",
  "bot.follow_up_scheduled": "Programmer une relance",
  "bot.follow_up_cancelled": "Annuler une relance",
  "bot.handoff_stopped": "Arrêter de passer le relais",
  // Escouade (spec 16, question 11) : plus écrits depuis la spec 16 ; gardés pour l'historique.
  "bot.team_lead_marked": "Faire d'un collègue IA un chef d'équipe",
  "bot.team_lead_unmarked":
    "Retirer à un collègue IA son rôle de chef d'équipe",
  "component.granted": "Donner un composant à un collègue IA",
  "component.revoked": "Retirer un composant à un collègue IA",
  "component.published": "Publier un composant",
  "component.unpublished": "Dépublier un composant",
  "component.draft_saved": "Enregistrer le brouillon d'un composant",
  "component.description_updated":
    "Mettre à jour la description d'un composant",
  "component.refused": "Afficher un composant",
  "component.function_granted": "Laisser un composant lire des données",
  "component.function_revoked": "Ne plus laisser un composant lire des données",
  "component.function_called": "Lire des données pour un composant",
  "component.function_refused": "Lire des données pour un composant",
  "component.function_failed": "Lire des données pour un composant",
  "person.services_changed": "Changer les services d'une personne",
  "person.role_changed": "Changer le rôle d'une personne",
  "person.access_revoked": "Retirer l'accès d'une personne",
  "person.access_restored": "Rétablir l'accès d'une personne",
  "person.admin_by_configuration": "Faire d'une personne un administrateur",
  "person.provisioned": "Ajouter une personne",
  "person.deprovisioned": "Retirer une personne",
  "person.reprovisioned": "Réintégrer une personne",
  "audit.export_started": "Commencer un export d'événements",
  "audit.exported": "Exporter des événements",
  "audit.asked": "Interroger le registre",
  "what_if.asked": "Demander ce qui se passerait",
  "what_if.checked": "Vérifier ce qui se passerait",
  "session.signed_in": "Se connecter",
  "session.refused": "Se connecter",
  "session.break_glass": "Utiliser la connexion de secours",
  "auth.sessions_revoked": "Déconnecter une personne partout",
  "identity_provider.registered": "Ajouter un fournisseur d'identité",
  "identity_provider.updated": "Modifier un fournisseur d'identité",
  "identity_provider.removed": "Retirer un fournisseur d'identité",
  "identity.linked": "Associer un compte",
  "identity.unlinked": "Dissocier un compte",
  "identity.link_retired": "Retirer un compte associé",
  "routines.dispatch_refused": "Lancer une tâche programmée",
  "routines.run_requested": "Lancer une tâche programmée",
  "routine.created": "Créer une tâche programmée",
  "routine.updated": "Modifier une tâche programmée",
  "routine.deleted": "Supprimer une tâche programmée",
  "routine.enabled_changed": "Activer ou désactiver une tâche programmée",
  "responsibility.triggered": "Travailler sur un objectif",
  "approval.evaluated": "Vérifier une action",
  "approval.person_decided": "Décider d'une action",
  "approval.withdrawn": "Retirer une demande",
  "approval.resume_closed":
    "Clore une décision dont la demande a été supprimée",
  "approval.rule_changed": "Modifier une règle de validation",
  "approval.rules_translated":
    "Écrire des règles de validation d'après une description",
  "approval.guidance_changed":
    "Modifier les consignes de la relecture automatique",
  "approval.settings_changed": "Modifier les paramètres de validation",
  "capability.changed": "Modifier une capacité",
  "capability.changes_translated":
    "Écrire des changements de capacités d'après une description",
  "enterprise.setting_changed": "Modifier un paramètre de l'organisation",
  "network_policy.changed": "Modifier la politique réseau",
  "network_policy.removed": "Retirer une politique réseau",
  "network_policy.translated":
    "Écrire une liste d'adresses autorisées d'après une description",
  "model.refused": "Utiliser un modèle",
  "recorder.bearer_refused": "Utiliser l'Enregistreur",
  "recorder.connected": "Connecter l'Enregistreur",
  "recorder.connect_refused": "Connecter l'Enregistreur",
  "recorder.revoked": "Déconnecter l'Enregistreur",
  "recorder.sign_out_failed": "Fermer la session de l'Enregistreur",
  "recorder.trajectory_refused": "Enregistrer un parcours",
};

/**
 * Ce qu'une ligne de configuration a modifié, par la modification que nomme sa charge. Voir
 * `AUDIT_CHANGE_WORDS`.
 */
export const AUDIT_CHANGE_WORDS_FR: Readonly<Record<string, string>> = {
  "plugin_granted:skill": "Donner une compétence à un collègue IA",
  "plugin_granted:bot": "Laisser un collègue IA demander à un autre",
  "plugin_granted:tools": "Donner des outils à un collègue IA",
  "plugin_granted:tool": "Donner un outil à un collègue IA",
  "plugin_revoked:skill": "Retirer une compétence à un collègue IA",
  "plugin_revoked:bot": "Ne plus laisser un collègue IA demander à un autre",
  "plugin_revoked:tool": "Retirer un outil à un collègue IA",
  mcp_server_added: "Activer une application",
  mcp_server_removed: "Désactiver une application",
  skill_installed: "Enregistrer une compétence",
  skill_uninstalled: "Supprimer une compétence",
  host_folder_granted: "Donner un dossier à un collègue IA",
  host_folder_revoked: "Retirer un dossier à un collègue IA",
  host_access_stopped: "Arrêter l'accès aux dossiers",
  mcp_tool_read_confirmed: "Confirmer qu'un outil ne fait que lire",
  mcp_tool_read_confirmation_withdrawn:
    "Retirer la confirmation de lecture d'un outil",
  mcp_tool_read_confirmation_undone:
    "Confirmation de lecture défaite : l'outil a changé",
};

/** Ce que lit chaque fonction de données d'un composant. Voir `DATA_FUNCTION_WORDS`. */
export const DATA_FUNCTION_WORDS_FR: Readonly<Record<string, string>> = {
  botActivity: "l'activité de vos collègues IA",
  recentRefusals: "ce qui a été refusé",
};

/**
 * Les lignes que l'on filtre le plus souvent, comme les vues du registre les nomment. Voir
 * `AUDIT_TYPE_WORDS`.
 */
export const AUDIT_TYPE_WORDS_FR: Readonly<Record<string, string>> = {
  "computer.action_allowed": "Actions de l'ordinateur, autorisées",
  "computer.action_refused": "Actions de l'ordinateur, bloquées",
  "computer.action_failed": "Actions de l'ordinateur, en échec",
  "computer.action_stopped": "Actions de l'ordinateur, arrêtées",
  "mcp.call_succeeded": "Appels d'application, réussis",
  "mcp.call_rejected": "Appels d'application, bloqués",
  "mcp.call_failed": "Appels d'application, en échec",
  "mcp.account_disconnected:revocation_failed":
    "Déconnecter un compte, non révoqué chez le fournisseur",
  "credential.revoked:revocation_failed":
    "Retirer un identifiant, non révoqué chez le fournisseur",
  "configuration.changed:host_access": "Anciennes actions sur un dossier",
  "configuration.changed:host_access_refused":
    "Anciennes actions sur un dossier, bloquées",
  "configuration.changed:host_access_did_not_happen":
    "Anciennes actions sur un dossier, en échec ou arrêtées",
};

/**
 * Pourquoi une conversation est allée à ce collègue IA, par la raison qu'enregistre une ligne
 * `channel.routed` (`auditReason`, `server/src/routing/service.ts`). Voir `ROUTING_REASON_WORDS`.
 */
export const ROUTING_REASON_WORDS_FR: Readonly<Record<string, string>> = {
  "named by the person asking": "Nommé par la personne qui demande",
  // Enregistrée avec l'apostrophe courbe, dite avec la droite.
  "matched a coworker’s name in the message": "Le message nomme ce collègue IA",
  "intent match": "Choisi d'après la demande",
  fallback: "Collègue IA par défaut",
  "fallback: unreachable": "Collègue IA par défaut : modèle injoignable",
  "fallback: unparsed": "Collègue IA par défaut : réponse du modèle illisible",
  "fallback: off-roster":
    "Collègue IA par défaut : le modèle a nommé un collègue IA absent de la liste",
  "fallback: unconfident": "Collègue IA par défaut : le modèle n'était pas sûr",
  "fallback: one-candidate":
    "Collègue IA par défaut : un seul collègue IA possible",
};
