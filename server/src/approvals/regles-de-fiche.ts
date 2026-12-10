// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#96, spec 02 §1) : les règles d'action qu'une fiche du catalogue porte pour chacun de
 * ses collègues (`action_rules`), et la règle qui refuse un élargissement.
 *
 * Une règle de fiche a la forme d'une règle d'équipe sans `botId` : l'installation (#97,
 * `catalogue/installation.ts`) l'écrit dans `approval_team_rules` avec l'identifiant créé pour le
 * collègue. Elle vaut alors pour toutes les personnes, comme une règle posée à l'écran Validations.
 *
 * SEULS `ask` ET `hand_off`. Une règle d'équipe `allow` n'a pas de genre d'action (`kind`, voir
 * `types.ts`), donc elle n'atteint jamais une suppression ni un envoi (`reachesKind` de `policy.ts`),
 * mais elle fait passer sans carte une écriture ordinaire, même pour une personne qui a activé
 * « Vigilance renforcée ». `pre_approved` la fait passer aussi, quand le modèle juge que la personne
 * l'a demandée. Les deux élargissent : une fiche qui en porte une est écartée au chargement, en
 * entier, et le serveur démarre quand même (`catalogue/fiches.ts`). Une fiche ne peut que resserrer.
 *
 * STRICT SUR LES CHAMPS. Une règle de fiche ne porte que `tool_ref`, `effect`, `scope` et
 * `behaviour`. Un autre champ, `bot_id` ou `account` par exemple, ferait croire à son auteur qu'il
 * vise un autre collègue ou un seul compte, alors que l'installation l'ignorerait : la fiche est
 * écartée, et la raison nomme le champ.
 *
 * Rien n'est arrondi : `behaviour` doit valoir exactement `ask` ou `hand_off`, sans espace ni
 * majuscule. Une valeur à peu près juste est refusée, jamais lue au plus près.
 */
import type { ApprovalRuleInput, RuleBehaviour } from "./types";

/** Ce qu'une règle de fiche peut faire : demander une validation, ou laisser la personne le faire. */
export const COMPORTEMENTS_DE_FICHE = [
  "ask",
  "hand_off",
] as const satisfies readonly RuleBehaviour[];

export type ComportementDeFiche = (typeof COMPORTEMENTS_DE_FICHE)[number];

/** Une règle de fiche : une règle d'équipe sans `botId`, qui sera celui du collègue installé. */
export type RegleDeFiche = Omit<ApprovalRuleInput, "botId" | "behaviour"> & {
  behaviour: ComportementDeFiche;
};

/** Les seuls champs d'une règle de fiche, dans l'ordre où la raison d'un refus les cite. */
const CHAMPS = ["tool_ref", "effect", "scope", "behaviour"] as const;

/** La longueur d'un motif, celle des règles posées à l'écran (`approvals/routes.ts`). */
const MOTIF_MAX = 300;

/** La phrase qui suit tout refus d'un comportement. */
const SEULS_ADMIS =
  "Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.";

/** Une règle de fiche refusée : `raison` est la phrase qui suit « Fiche écartée : ». */
export class RegleDeFicheRefusee extends Error {
  constructor(readonly raison: string) {
    super(raison);
    this.name = "RegleDeFicheRefusee";
  }
}

function motif(
  value: unknown,
  champ: string,
  lieu: string,
  parDefaut?: string,
): string {
  if (value === undefined && parDefaut !== undefined) return parDefaut;
  if (typeof value !== "string" || !value.trim())
    throw new RegleDeFicheRefusee(
      `${lieu} doit donner ${champ}, un texte non vide (une valeur exacte, ou un motif avec *).`,
    );
  const texte = value.trim();
  if (texte.length > MOTIF_MAX)
    throw new RegleDeFicheRefusee(
      `${lieu} donne un ${champ} de plus de ${MOTIF_MAX} caractères.`,
    );
  return texte;
}

/**
 * Une règle de fiche, lue et vérifiée. `lieu` la nomme dans la raison d'un refus : « la règle 2 »,
 * ou « la règle 2 de « Suivi des subventions » » dans une fiche de plusieurs collègues.
 */
export function regleDeFiche(value: unknown, lieu: string): RegleDeFiche {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new RegleDeFicheRefusee(
      `${lieu} n'est pas une règle : elle doit donner tool_ref et behaviour, et peut donner effect et scope.`,
    );
  const regle = value as Record<string, unknown>;
  const autre = Object.keys(regle).find(
    (cle) => !(CHAMPS as readonly string[]).includes(cle),
  );
  if (autre !== undefined)
    throw new RegleDeFicheRefusee(
      `${lieu} porte le champ « ${autre} », qu'une règle de fiche n'a pas. Elle vaut pour le collègue de la fiche et ne porte que tool_ref, effect, scope et behaviour.`,
    );
  const toolRef = motif(regle.tool_ref, "tool_ref", lieu);
  const effect = motif(regle.effect, "effect", lieu, "*");
  const scope = motif(regle.scope, "scope", lieu, "*");
  const behaviour = regle.behaviour;
  if (behaviour === "ask" || behaviour === "hand_off")
    return { toolRef, effect, scope, behaviour };
  if (behaviour === "allow")
    throw new RegleDeFicheRefusee(
      `${lieu} autorise ${toolRef} sans validation. ${SEULS_ADMIS}`,
    );
  if (behaviour === "pre_approved")
    throw new RegleDeFicheRefusee(
      `${lieu} autorise ${toolRef} sans validation quand la personne l'a demandé dans la conversation. ${SEULS_ADMIS}`,
    );
  if (behaviour === undefined)
    throw new RegleDeFicheRefusee(
      `${lieu} ne dit pas ce qu'elle fait (behaviour : ask ou hand_off). ${SEULS_ADMIS}`,
    );
  throw new RegleDeFicheRefusee(
    `${lieu} a le comportement « ${typeof behaviour === "string" ? behaviour : JSON.stringify(behaviour)} », que le format des fiches n'a pas (ask ou hand_off). ${SEULS_ADMIS}`,
  );
}

/**
 * Les règles d'un collègue de la fiche, ou une liste vide s'il n'en porte pas. `nom` est le nom du
 * collègue quand la fiche en a plusieurs, pour que la raison dise de quel collègue est la règle.
 */
export function reglesDeFiche(
  value: unknown,
  nom: string | null,
): RegleDeFiche[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new RegleDeFicheRefusee(
      nom === null
        ? "action_rules doit être une liste de règles."
        : `action_rules de « ${nom} » doit être une liste de règles.`,
    );
  return value.map((regle, rang) =>
    regleDeFiche(
      regle,
      nom === null
        ? `la règle ${rang + 1}`
        : `la règle ${rang + 1} de « ${nom} »`,
    ),
  );
}
