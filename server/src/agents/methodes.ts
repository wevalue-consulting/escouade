// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1347, décision D12) : un collègue IA qui lit lui-même la méthode d'une de ses
 * compétences quand une demande s'y rapporte, sans que la personne tape `/`.
 *
 * POURQUOI PAS DANS SON RÔLE. L'Assistant général du paquet par défaut fait le travail courant :
 * compte rendu, préparation d'une réunion, tri de la messagerie, créneaux, relances. Cinq méthodes ne
 * tiennent pas dans les 1 000 caractères des consignes d'un collègue, et une consigne ajoutée à
 * chaque tour fait raisonner GLM 5.4 jusqu'à son plafond quand la demande porte déjà son plan (#1292).
 * La méthode reste donc dans la compétence, et le collègue la lit quand il en a besoin : son prompt
 * ne porte que la liste de ses compétences, une ligne chacune.
 *
 * SUR DEMANDE DU PAQUET. Seul un collègue intégré que son paquet déclare avec `load_skills: true`
 * (`configuration.loadSkills`) reçoit la liste et l'outil. Les autres gardent leurs compétences
 * comme avant : les outils qu'elles déclarent pour la sélection, et leurs consignes par `/`.
 *
 * UNE MÉTHODE SE SUIT SEUL. L'en-tête que l'outil rend dit de la suivre soi-même, sans consulter
 * d'autre collègue : la méthode est le travail courant de ce collègue, et l'issue le veut fait sans
 * aucun autre. Sans cet en-tête, l'Assistant général, qui consulte les spécialistes (#1346), consultait
 * Subventions au milieu d'un tri de messagerie (essai TC-1347). Hors d'une méthode, il consulte comme
 * avant.
 *
 * L'OUTIL N'ACCORDE RIEN. Il rend le texte d'une compétence que ce collègue tient déjà, le même que
 * `/` lui donnerait (`picked-skill.ts`). Un nom qu'il ne tient pas est refusé, avec la liste de ceux
 * qu'il tient. Ce qu'il peut appeler reste ses autorisations, et chaque appel passe par la porte.
 */

import { LOAD_SKILL } from "@openbot/shared/methodes";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { PickableSkill } from "../plugins/picked-skill";

export { LOAD_SKILL };

/** Les compétences qu'un collègue peut lire lui-même : celles qui ont une méthode. */
export function methodesLisibles(
  held: readonly PickableSkill[],
): PickableSkill[] {
  return held.filter((skill) => skill.instructions?.trim());
}

/** Une ligne par compétence : sa commande, son titre et ce qu'elle fait. */
function ligne(skill: PickableSkill & { summary?: string }): string {
  const resume = skill.summary?.replace(/\s+/g, " ").trim();
  return `- ${skill.slug} : ${skill.title || skill.slug}${resume ? `. ${resume}` : ""}`;
}

/**
 * La section `methodes` du prompt : la liste des compétences que le collègue peut lire, et une seule
 * règle. Une demande qui donne déjà sa méthode (un bouton, un plan écrit par la personne) se suit
 * telle quelle : la méthode d'une compétence ne s'y ajoute pas.
 */
export function consignesDesMethodes(
  held: readonly (PickableSkill & { summary?: string })[],
): string {
  return [
    "Tes méthodes de travail, à lire avec load_skill :",
    ...held.map(ligne),
    "",
    "Quand une demande se rapporte à l'une d'elles, lis-la avec load_skill avant de répondre, puis suis-la. Si la demande donne déjà sa propre méthode, suis celle de la demande sans en lire d'autre.",
  ].join("\n");
}

/** L'outil `load_skill` d'un tour : rend la méthode d'une compétence que ce collègue tient. */
export function loadSkillTool(held: readonly PickableSkill[]): GrantedTool {
  const parSlug = new Map(held.map((skill) => [skill.slug, skill]));
  return {
    name: LOAD_SKILL,
    ref: `openbot/${LOAD_SKILL}`,
    description:
      "Lit la méthode d'une de tes compétences, par son nom (par exemple compte-rendu-reunion). Lire une méthode ne fait rien d'autre.",
    parameters: z.object({
      skill: z
        .string()
        .describe("Le nom de la compétence, tel que ta liste le donne."),
    }),
    execute: async (args) => {
      const demande =
        args && typeof args === "object"
          ? String((args as { skill?: unknown }).skill ?? "")
          : "";
      // Sur une ligne, sans `/` de tête : un nom ne commence pas une ligne de la réponse.
      const slug = demande.replace(/\s+/g, " ").trim().replace(/^\/+/, "");
      const skill = parSlug.get(slug);
      const instructions = skill?.instructions?.trim();
      if (!skill || !instructions)
        return `Aucune compétence « ${slug} » parmi les tiennes. Tes compétences : ${[...parSlug.keys()].join(", ")}.`;
      return [
        `Méthode « ${skill.title || skill.slug} » (${skill.slug}). Suis-la toi-même pour cette demande, avec tes propres outils, sans consulter d'autre collègue :`,
        instructions,
      ].join("\n\n");
    },
  };
}
