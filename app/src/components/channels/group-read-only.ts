// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { GroupConversation, GroupReadOnlyReason } from "@/lib/groups";
import { t } from "@/lib/i18n";

type ReadOnlyGroup = Pick<
  GroupConversation,
  "service" | "people" | "readOnlyReason"
>;

/**
 * Escouade (#944) : la raison que donne le serveur (`groupServiceScope`,
 * `server/src/channels/group-service.ts`). Sans elle, l'écran retombe sur la règle d'avant : un
 * service, c'est que la personne en est sortie ; aucun, que les membres n'en avaient pas en commun.
 */
function reasonOf(group: ReadOnlyGroup): GroupReadOnlyReason {
  return (
    group.readOnlyReason ??
    (group.service ? "left_service" : "no_common_service")
  );
}

/** Escouade (#944) : le service du groupe, suivi de « (service retiré) » s'il n'est plus déclaré. */
export function groupServiceLabel(group: ReadOnlyGroup): string | null {
  if (!group.service) return null;
  return group.readOnlyReason === "service_retired"
    ? t(
        `${group.service} (service retiré)`,
        `${group.service} (removed service)`,
      )
    : group.service;
}

/**
 * Escouade (#944) : pourquoi le groupe est en lecture seule, et pour qui. Le même texte ouvre la
 * ligne d'état de la conversation et la fenêtre **Personnes dans ce groupe**.
 * - sortie du service : en lecture seule pour la seule personne qui lit ;
 * - aucun service commun, ou service retiré de la déclaration : en lecture seule pour tous.
 */
export function readOnlyGroupReason(group: ReadOnlyGroup): string {
  switch (reasonOf(group)) {
    case "service_retired":
      return t(
        `Le service « ${group.service} » n'est plus déclaré : le groupe est en lecture seule pour tous ses membres.`,
        `The service "${group.service}" is no longer declared: the group is read-only for all its members.`,
      );
    case "no_common_service":
      return t(
        "Ce groupe n'a pas de service commun à tous ses membres : il est en lecture seule pour tous.",
        "This group has no service shared by all its members: it is read-only for everyone.",
      );
    case "left_service":
      return t(
        "Vous ne faites plus partie du service de ce groupe : il est en lecture seule pour vous.",
        "You no longer belong to this group's service: it is read-only for you.",
      );
  }
}

/**
 * Escouade (#701) : pourquoi un groupe en lecture seule reste dans la liste, et qui ne peut plus le
 * quitter ni en retirer quelqu'un. Le serveur refuse ces gestes à qui lit le groupe en lecture seule
 * (`requireWritableGroup`, `server/src/channels/group-service.ts`), et l'écran les masque.
 *
 * Trois cas, que l'écran distingue par la raison du serveur (#944) :
 * - sortie du service : le groupe n'est en lecture seule que pour la personne. La personne qui l'a
 *   créé peut encore la retirer si elle fait toujours partie du service ;
 * - aucun service commun au passage à plusieurs services : le groupe est en lecture seule pour tous,
 *   et le reste. Personne ne peut plus le quitter, en retirer quelqu'un ni le supprimer ;
 * - service retiré de la déclaration : de même pour tous, tant que le service n'est pas déclaré de
 *   nouveau. La personne qui l'a créé ne retire personne, même si l'annuaire la range encore dans
 *   ce service.
 *
 * Le même texte va à la ligne d'état de la conversation et à la fenêtre **Personnes dans ce groupe**.
 */
export function readOnlyGroupNotice(
  group: ReadOnlyGroup,
  meId: string | undefined,
): string {
  const reason = reasonOf(group);
  if (reason === "service_retired")
    return t(
      "Tant que ce service n'est pas déclaré de nouveau, personne ne peut écrire dans ce groupe, le quitter, en retirer quelqu'un ni le supprimer : il reste dans les groupes de chaque membre.",
      "Until this service is declared again, nobody can write in this group, leave it, take anyone out or delete it, so it stays in every member's groups.",
    );
  if (reason === "no_common_service")
    return t(
      "Personne ne peut plus y écrire, le quitter, en retirer quelqu'un ni le supprimer : il reste dans les groupes de chaque membre.",
      "Nobody can write in it, leave it, take anyone out or delete it any more, so it stays in every member's groups.",
    );
  const iCreated = group.people.some(
    (person) => person.creator && person.userId === meId,
  );
  return iCreated
    ? t(
        "Vous ne pouvez ni en retirer quelqu'un ni le supprimer : il reste dans vos groupes. Les membres qui font encore partie du service peuvent y écrire et le quitter.",
        "You can't take anyone out or delete it, so it stays in your groups. Members who still belong to the service can write in it and leave it.",
      )
    : t(
        "Vous ne pouvez ni le quitter ni le supprimer : il reste dans vos groupes. La personne qui l'a créé peut vous en retirer si elle fait encore partie du service.",
        "You can't leave or delete it, so it stays in your groups. The person who started it can take you out if they still belong to the service.",
      );
}
