// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { GroupConversation } from "@/lib/groups";
import { t } from "@/lib/i18n";

/**
 * Escouade (#701) : pourquoi un groupe en lecture seule reste dans la liste, et qui ne peut plus le
 * quitter ni en retirer quelqu'un. Le serveur refuse ces gestes à qui lit le groupe en lecture seule
 * (`requireWritableGroup`, `server/src/channels/group-service.ts`), et l'écran les masque.
 *
 * Deux cas, que l'écran distingue par le service du groupe :
 * - un service : la personne n'en fait plus partie. Le groupe n'est en lecture seule que pour elle.
 *   La personne qui l'a créé peut encore la retirer si elle fait toujours partie du service ;
 * - aucun service : ses membres n'en avaient aucun en commun au passage à plusieurs services. Le
 *   groupe est en lecture seule pour tous, et le reste : personne ne peut plus le quitter, en
 *   retirer quelqu'un ni le supprimer.
 *
 * Le même texte va à la ligne d'état de la conversation et à la fenêtre **Personnes dans ce groupe**.
 */
export function readOnlyGroupNotice(
  group: Pick<GroupConversation, "service" | "people">,
  meId: string | undefined,
): string {
  if (!group.service)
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
