// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";

/**
 * Escouade (#399) : pourquoi un passage de relais a été refusé, tel que la colonne « Décision » du
 * registre le dit sous « Refusé ».
 *
 * La ligne `agent.handoff_refused` garde son motif dans `reason`, un code. Il est écrit par le bureau
 * des relais (`server/src/agents/handoff.ts`), par l'outil de relais (`handoff-tool.ts` : la validation,
 * #394, et le partage privé, #399) et par une conversation de groupe (`channels/group.ts`). La
 * colonne disait « Refusé » seul, quel que soit le motif : le RSSI devait ouvrir l'export pour savoir
 * si un plafond, un droit manquant ou la personne avait arrêté le relais.
 *
 * Les phrases sont construites à l'appel, et non au chargement du module, pour suivre la langue de
 * l'interface. Un code inconnu (écrit par une version plus récente du serveur) est montré tel quel,
 * plutôt que rien : le motif reste lisible, comme dans l'export.
 */
const MOTIFS: Readonly<Record<string, () => string>> = {
  // La personne, à la carte de validation du relais (#394).
  person_declined: () =>
    t(
      "L'agent l'a refusé quand on le lui a demandé.",
      "A person denied it when asked.",
    ),
  /*
   * La porte des validations, sans solliciter la personne (#394). Le plus souvent, deux cas que la
   * ligne ne distingue pas : le même relais, déjà refusé dans la conversation, ou qui attend encore
   * sa réponse. Plus rarement (revue de la PR 407), le même appel porte déjà une autre demande, ou le
   * collègue IA demandé est nommé par un texte vide. Hors du premier cas, la personne n'a rien
   * refusé : la phrase ne le lui prête pas, et ne prétend pas dire tous les cas.
   */
  approval: () =>
    t(
      "Refusé à la validation sans redemander à l'agent. Le plus souvent, le même passage de relais venait d'être refusé dans cette conversation, ou attendait encore sa réponse.",
      "Turned away at the approval step without asking a person again. Most often, the same handoff had just been denied in this conversation, or was still waiting for their answer.",
    ),
  // Le partage privé (#399) : le propriétaire, à la carte du partage de sa conversation privée.
  private_share_denied: () =>
    t(
      "L'agent a refusé de partager sa conversation privée avec le collègue IA d'une autre personne.",
      "A person declined to share their private conversation with another person's Bot.",
    ),
  // Le partage privé (#399), avant toute carte : elle ne l'aurait pas montré en entier (#217).
  private_share_not_shown_whole: () =>
    t(
      "Refusé avant d'être demandé à l'agent : la carte de validation n'aurait pas montré en entier ce qui serait parti de sa conversation privée.",
      "Refused before asking a person: the approval card would not have shown in full what would have left their private conversation.",
    ),
  // Le bureau des relais et les conversations de groupe.
  depth_cap: () =>
    t(
      "Plafond de profondeur atteint : ce relais serait allé plus loin que ce déploiement le permet.",
      "Depth limit reached: this handoff would have gone further than this deployment allows.",
    ),
  /*
   * Le même plafond, sous deux noms : `fanout_cap`, écrit par le bureau des relais et, depuis #409,
   * par une conversation de groupe ; `fan_out_cap`, écrit par une conversation de groupe avant #409.
   * Les lignes déjà écrites gardent leur nom : la colonne lit les deux.
   */
  fanout_cap: () => tropDeCollegues(),
  fan_out_cap: () => tropDeCollegues(),
  not_granted: () =>
    t(
      "Ce collègue IA n'a pas le droit de passer le relais à celui-ci. Un administrateur l'accorde.",
      "This Bot has not been given that Bot to hand work to. An administrator grants that.",
    ),
  no_such_bot: () =>
    t(
      "Aucun collègue IA de ce nom que la personne puisse joindre.",
      "No Bot by that name that the person can reach.",
    ),
  ambiguous_bot: () =>
    t(
      "Plusieurs collègues IA portent ce nom : aucun n'a été choisi.",
      "More than one Bot has that name: none was picked.",
    ),
  self: () =>
    t("Le collègue IA s'est désigné lui-même.", "The Bot named itself."),
  paused: () =>
    t("Le collègue IA demandé est en pause.", "The Bot asked is paused."),
  duplicate: () =>
    t(
      "Exactement la même demande avait déjà été faite à ce collègue IA.",
      "Exactly the same ask had already been made of that Bot.",
    ),
  no_task: () =>
    t(
      "Le relais ne disait pas ce qui était demandé.",
      "The handoff did not say what was asked.",
    ),
  no_thread: () =>
    t(
      "Le tour n'était dans aucune conversation où la réponse aurait pu arriver.",
      "The turn was in no conversation for the answer to land in.",
    ),
  no_actor: () =>
    t(
      "La personne pour qui le relais était fait n'a pas pu être confirmée.",
      "Who the handoff was on behalf of could not be confirmed.",
    ),
};

function tropDeCollegues(): string {
  return t(
    "Plafond atteint : ce tour avait déjà sollicité autant de collègues IA que ce déploiement le permet.",
    "Limit reached: this turn had already asked as many Bots as this deployment allows.",
  );
}

/** Les motifs que la colonne sait dire, pour les tests. */
export const MOTIFS_DE_REFUS_DE_RELAIS: readonly string[] = Object.keys(MOTIFS);

/**
 * Le motif d'un refus de relais (`payload.reason` d'une ligne `agent.handoff_refused`), en phrase,
 * dans la langue de l'interface. Rien quand la ligne n'en porte pas.
 */
export function motifDuRefusDeRelais(reason: unknown): string | undefined {
  if (typeof reason !== "string" || !reason) return undefined;
  const motif = Object.hasOwn(MOTIFS, reason) ? MOTIFS[reason] : undefined;
  return motif ? motif() : t(`Motif : ${reason}`, `Reason: ${reason}`);
}
