// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#560) : le collègue IA qui reçoit est, sans aucun doute, celui de la personne qui a
 * lancé le tour : elle en est la propriétaire, et il est privé. Seul ce cas garde au registre le
 * texte d'un relais (`agent.handoff_offered`, dans `agents/handoff.ts` et `channels/group.ts`).
 *
 * Tout autre cas est un partage avec une autre personne, ou un doute, et la ligne ne garde alors
 * que la longueur du texte : le collègue IA d'une autre personne ; un collègue IA sans
 * propriétaire, celui du déploiement ou de son paquet ; un collègue IA public, ouvert à toute
 * l'équipe, même s'il est à cette personne. Un collègue IA privé qu'elle a publié pour son équipe
 * compte comme le sien : le relais tourne dans sa conversation à elle, que ses collègues ne lisent
 * pas, et le partage privé ne le lui soumet pas non plus (`audienceFor`, coordination-wiring.ts).
 *
 * Escouade (#587) : un module à part, sans dépendance, pour que le lecteur du registre
 * (`audit-partage-prive.ts`) applique la même règle aux lignes écrites avant #560 sans importer le
 * bureau des relais, qui importe le registre.
 */
export function botOfTheSamePerson(
  bot: { ownerUserId?: string | null; visibility?: string },
  actorId: string,
): boolean {
  return (
    actorId !== "" &&
    bot.ownerUserId === actorId &&
    bot.visibility === "private"
  );
}

/**
 * Escouade (#631) : LE TEXTE D'UN RELAIS RESTE-T-IL AU REGISTRE ? Jamais sur une instance à
 * services (`OPENBOT_SERVICES` déclare au moins un service). Ailleurs, seulement vers un collègue IA
 * de la même personne (`botOfTheSamePerson`, #560).
 *
 * Sur une instance à services, l'administrateur garde la configuration et le registre, mais ne lit
 * plus les données des services (spec 17, question 12). Le texte qu'une personne confie à ses propres
 * collègues IA est le sien, et peut porter une donnée de son service : un montant, un dossier. La
 * ligne n'en garde que la longueur, dans un groupe comme hors d'un groupe. La décision de la porte
 * sur ce relais ne garde pas non plus la raison du relecteur, qui peut le citer
 * (`memePersonne`, `agents/handoff.ts`). Le lecteur du registre applique la même règle aux lignes
 * déjà écrites (`audit-partage-prive.ts`).
 *
 * Toutes les écritures et la relecture passent par ici, pour que la règle ne se dise qu'une fois.
 */
export function texteDuRelaisAuRegistre(
  bot: { ownerUserId?: string | null; visibility?: string },
  actorId: string,
  servicesEnabled: boolean,
): boolean {
  return !servicesEnabled && botOfTheSamePerson(bot, actorId);
}
