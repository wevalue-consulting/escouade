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
 * SANS LES OUTILS QU'ELLE NOMME, ON CONSULTE (#1505). Une méthode qui déclare des outils (`cite-open-data`
 * nomme ceux des données ouvertes) et dont le collègue n'en tient aucun dans ce tour ne lui dit pas de
 * la suivre seul : il ne pourrait que répondre qu'il n'a pas ces outils. L'en-tête lui dit alors de
 * consulter le collègue qui les tient, s'il peut en consulter un, et sinon de dire quelle application
 * manque. Ce cas est celui d'une instance neuve, où le paquet n'accorde aucun outil (spec 29,
 * question 3) : l'Assistant général consulte Veille ou Documentation, comme hors d'une méthode.
 *
 * L'OUTIL N'ACCORDE RIEN. Il rend le texte d'une compétence que ce collègue tient déjà, le même que
 * `/` lui donnerait (`picked-skill.ts`). Un nom qu'il ne tient pas est refusé, avec la liste de ceux
 * qu'il tient. Ce qu'il peut appeler reste ses autorisations, et chaque appel passe par la porte.
 */

import { COMPETENCE_ABSENTE } from "@openbot/shared/lecture-echouee";
import { LOAD_SKILL } from "@openbot/shared/methodes";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { PickableSkill } from "../plugins/picked-skill";

export { LOAD_SKILL };

/** Les compétences qu'un collègue peut lire lui-même : celles qui ont une méthode. */
export function methodesLisibles<Skill extends PickableSkill>(
  held: readonly Skill[],
): Skill[] {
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

/**
 * L'en-tête de la méthode rendue. `tenus` : les outils du tour (`serveur/outil`). Absent, le
 * collègue est réputé tenir ce que la méthode nomme.
 */
function enTete(
  skill: PickableSkill & { tools?: readonly string[] },
  tenus?: ReadonlySet<string>,
): string {
  const nom = `Méthode « ${skill.title || skill.slug} » (${skill.slug}).`;
  const nommes = skill.tools ?? [];
  if (tenus && nommes.length > 0 && !nommes.some((ref) => tenus.has(ref))) {
    const applications = [...new Set(nommes.map((ref) => ref.split("/")[0]))];
    return `${nom} Tu ne tiens aucun des outils qu'elle nomme (application ${applications.join(", ")}) : pour cette demande, consulte le collègue qui les tient si tu peux en consulter un, et cite sa réponse selon ces règles ; sinon, dis quelle application manque, qu'un administrateur peut accorder. Ne réponds pas seulement que tu n'as pas ces outils :`;
  }
  return `${nom} Suis-la toi-même pour cette demande, avec tes propres outils, sans consulter d'autre collègue :`;
}

/**
 * L'outil `load_skill` d'un tour : rend la méthode d'une compétence que ce collègue tient.
 * `tenus` : les outils de ce tour, pour l'en-tête d'une méthode qui en nomme (#1505).
 */
export function loadSkillTool(
  held: readonly (PickableSkill & { tools?: readonly string[] })[],
  tenus?: ReadonlySet<string>,
): GrantedTool {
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
        return `${COMPETENCE_ABSENTE}${slug} » parmi les tiennes. Tes compétences : ${[...parSlug.keys()].join(", ")}.`;
      return [enTete(skill, tenus), instructions].join("\n\n");
    },
  };
}
