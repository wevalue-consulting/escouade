// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#98, spec 02 §4) : la mise à jour des collègues IA installés depuis le catalogue vers une
 * nouvelle version de leur fiche, son différentiel et ses conflits.
 *
 * TROIS ÉTATS DE CHAQUE PARTIE. Un collègue se découpe en parties, comparées une à une : nom, titre,
 * ce qu'il fait, avatar, consignes de la fiche, chaque outil, chaque compétence, chaque collègue de
 * l'équipe qu'il peut solliciter, chaque règle d'action. Pour chacune : la version installée
 * (`catalogue_installs.shipped`), la nouvelle version de la fiche, et le collègue tel qu'il est. Une
 * partie que la fiche ne change pas n'est pas montrée et reste telle quelle, même modifiée à la main.
 * Une partie que la fiche change est :
 * - **reportée** si l'administrateur ne l'a pas modifiée ;
 * - **déjà ainsi** si le collègue a déjà la nouvelle valeur ;
 * - **en conflit** si l'administrateur l'a modifiée autrement : il choisit, partie par partie, entre
 *   sa version et celle de la fiche. Faute de choix, sa version reste ;
 * - **manquante** si la fiche ajoute ce que ce déploiement ne peut pas donner (une application pas
 *   branchée, une compétence au nom pris, un collègue qui n'est pas installé) : rien n'est accordé.
 *
 * UNE MISE À JOUR N'ÉLARGIT RIEN EN SILENCE. Un outil, une compétence ou un collègue à solliciter de
 * plus, une règle retirée ou moins stricte (`hand_off` devenu `ask`) élargit ce que le collègue fait
 * sans demander. Chacune de ces parties porte une chaîne de droit (`droit`), que l'écran montre et que
 * la confirmation renvoie, droit par droit : une seule qui manque, et rien n'est appliqué, la version
 * installée reste (`catalogue.update_unconfirmed`).
 *
 * RIEN N'EST ÉCRASÉ SANS ÊTRE MONTRÉ. L'écran reçoit une empreinte du différentiel ; l'application le
 * recalcule dans sa transaction, sur les lignes verrouillées, et refuse s'il a changé entre-temps
 * (`catalogue.update_changed`) : une fiche redéployée, un réglage modifié dans un autre onglet.
 *
 * TOUT OU RIEN. La révocation des anciennes règles (`revokeTeamRulesWithin`), l'écriture des
 * nouvelles (`createTeamRules`, qui prend la transaction), les droits, les consignes et la nouvelle
 * version dans `catalogue_installs` s'écrivent dans une seule transaction.
 *
 * CE QUE LA MISE À JOUR NE TOUCHE PAS :
 * - les consignes ajoutées par l'administration (`configuration.addedInstructions`) ;
 * - une règle d'équipe que l'administrateur a posée à la main sur ce collègue : seules les règles de
 *   `rule_ids` sont révoquées, et `rule_ids` reçoit celles que la mise à jour écrit ;
 * - un droit accordé à la main : seul un droit marqué du catalogue est retiré sans conflit.
 *
 * LA CORRECTION D'UNE COMPÉTENCE DÉJÀ ÉCRITE NE SE REPORTE JAMAIS SEULE (#901). Une compétence est
 * partagée : d'autres collègues IA que ceux de la fiche peuvent la tenir, et un administrateur a pu
 * la modifier (Administration → Compétences). Titre, résumé, consignes et outils déclarés sont donc
 * chacun un conflit dès que la fiche les change, même quand rien n'a bougé ici : la version d'ici
 * reste, sauf choix explicite. Une installation d'avant #901 n'a pas gardé le contenu livré
 * (`shipped.skillContents`) : `avant` y est `null`, et tout écart avec la fiche est montré. `avant` est
 * ce que la fiche livrait à la version précédente, pas toujours ce qui a été écrit ici : une
 * correction refusée n'a jamais été écrite. Seule est
 * comparée une compétence qu'un collègue de l'installation tient du catalogue : une autre, au même
 * nom, n'est pas celle de la fiche.
 *
 * UNE RÈGLE SE RECONNAÎT À CE QU'ELLE VISE (outil, effet, portée) : sa valeur est son comportement.
 * Une règle de la fiche modifiée ou révoquée à l'écran Validations est une modification locale, que
 * l'on lit sur les règles de `rule_ids` telles qu'elles sont.
 *
 * UN SPÉCIALISTE RETIRÉ DE L'ÉQUIPE reste installé, sans équipe : ses droits `bot` marqués du
 * catalogue vers les autres collègues de l'installation sont retirés, ceux des autres vers lui aussi
 * (parties « collègue à solliciter »), et son origine reçoit un identifiant d'installation à elle.
 *
 * UNE PLACE QUE PERSONNE N'OCCUPE (#900), ajoutée par la nouvelle version ou d'un collègue supprimé ici,
 * est proposée et ne se crée que sur un choix explicite (`<place>:member` dans `choix`). Ses parties
 * sont en état `ajout` : elles ne valent que si chaque choix de `avec` est fait. Choisi, le collègue
 * est créé comme à l'installation, dans la transaction de la mise à jour, avec un identifiant neuf et
 * l'installation de l'équipe ; chacun de ses droits, et chaque droit de le solliciter donné à un
 * collègue déjà là, porte sa chaîne à confirmer. Une seule manque : rien n'est appliqué.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { HANDOFF_GRANT } from "../agents/handoff";
import { COMPORTEMENTS_DE_FICHE } from "../approvals/regles-de-fiche";
import { revokeTeamRulesWithin } from "../approvals/store";
import type { ApprovalTransaction } from "../approvals/types";
import { createAuditStore } from "../audit";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  approvalTeamRules,
  pluginGrants,
  skills as skillTable,
  skillTools,
} from "../db/schema";
import {
  type CollegueLivre,
  type CompetenceLivree,
  catalogueInstalls,
} from "../db/schema/catalogue";
import { currentEdition } from "../edition";
import { catalogueEntry } from "../plugins/catalogue";
import { isAlwaysOn } from "../plugins/personal-defaults";
import { inscriptions } from "../trace-obligatoire";
import type { Fiche, MembreDeFiche } from "./fiches";
import {
  CATALOGUE_GRANT,
  type CatalogueDeps,
  CatalogueRefus,
  type CatalogueService,
  collegueLivre,
  createCatalogueService,
  creerCollegueDeFiche,
  ficheDeLaMiseAJour,
  type Installateur,
  planDInstallation,
  reglesQuiResserrent,
} from "./installation";

/** Ce qu'une partie décrit. */
export type GenreDePartie =
  | "name"
  | "title"
  | "roleDescription"
  | "avatarSeed"
  | "systemPrompt"
  | "tool"
  | "skill"
  | "canAsk"
  | "rule"
  | "member"
  // Escouade (#900) : un collègue déjà là qui pourra solliciter celui qu'on ajoute.
  | "askedBy"
  // Escouade (#901) : le contenu d'une compétence déjà écrite.
  | "skillTitle"
  | "skillSummary"
  | "skillInstructions"
  | "skillTools";

/** `ajout` (#900) : une partie d'un collègue à ajouter, appliquée si chaque choix de `avec` est fait. */
export type EtatDePartie =
  | "reportee"
  | "deja"
  | "conflit"
  | "manquante"
  | "ajout";

/**
 * Une partie que la nouvelle version change. `avant` : la version installée ; `apres` : la nouvelle ;
 * `local` : le collègue tel qu'il est. Pour un texte, le texte. Pour un outil, une compétence ou un
 * collègue à solliciter : `present` ou `null` dans la fiche ; `catalogue` (accordé par le catalogue),
 * `main` (accordé à la main) ou `null` sur le collègue. Pour une règle : `ask`, `hand_off` ou `null`.
 * Pour le contenu d'une compétence : le texte, ou les outils déclarés, un par ligne ; `avant` y est
 * `null` quand l'installation n'a pas gardé ce que la fiche livrait (avant #901).
 */
export type PartieDuDifferentiel = {
  /**
   * Stable d'un affichage à l'autre : `<place>:<genre>` ou `<place>:<genre>:<clé>`, et
   * `competence:<slug>:<genre>` pour le contenu d'une compétence.
   */
  id: string;
  genre: GenreDePartie;
  /** L'outil (`type/outil`), la compétence (`slug`), le collègue (sa place), la règle (sa cible). */
  cle: string | null;
  /** Ce que l'écran nomme : l'application d'un outil, le titre d'une compétence, le nom d'un collègue. */
  libelle: string | null;
  /** Ce qu'une règle vise. */
  regle: { toolRef: string; effect: string; scope: string } | null;
  avant: string | null;
  apres: string | null;
  local: string | null;
  etat: EtatDePartie;
  /** Pourquoi une partie ajoutée n'est pas accordée. */
  manque: "application" | "competence" | "collegue" | null;
  /** Prendre la version de la fiche accorde ou relâche quelque chose : à confirmer. */
  elargit: boolean;
  /** La chaîne que la confirmation renvoie pour une partie qui élargit, sinon `null`. */
  droit: string | null;
  /** Les choix (`<place>:member`) dont dépend une partie en état `ajout` ; vide pour les autres. */
  avec: string[];
};

export type MembreDuDifferentiel = {
  /** Sa place dans la fiche. */
  key: string;
  /** Le collègue installé, ou `null` pour une place de la fiche qui n'est pas installée. */
  agentId: string | null;
  name: string;
  avatarSeed: string;
  /** Ce que fait un collègue à ajouter (`absent`), pour que l'écran le présente ; sinon `null`. */
  roleDescription: string | null;
  /**
   * `mis_a_jour` : ses parties suivent ; `absent` : la nouvelle version a cette place, mais aucun
   * collègue de l'installation ne l'occupe (ajoutée, ou supprimée par l'administrateur), et la mise à
   * jour ne le crée que si l'administrateur le choisit ; `retire` : la nouvelle version n'a plus sa place, il reste installé sans
   * équipe.
   */
  statut: "mis_a_jour" | "absent" | "retire";
  parties: PartieDuDifferentiel[];
};

/** Escouade (#901) : une compétence déjà écrite, dont la nouvelle version change le contenu. */
export type CompetenceDuDifferentiel = {
  slug: string;
  /** Son titre ici. */
  title: string;
  parties: PartieDuDifferentiel[];
};

export type Differentiel = {
  installId: string;
  entryId: string;
  entryName: string;
  /** La version installée. */
  depuis: number;
  /** La version que la mise à jour appliquerait. */
  vers: number;
  membres: MembreDuDifferentiel[];
  /** Les compétences déjà écrites que la fiche corrige ; vide si elle n'en corrige aucune. */
  competences: CompetenceDuDifferentiel[];
  /** L'empreinte de ce différentiel, que la confirmation renvoie. */
  empreinte: string;
};

/** Ce que l'administrateur confirme. */
export type ConfirmationDeMiseAJour = {
  version: number;
  empreinte: string;
  /**
   * Les parties en conflit qu'il tranche pour la version de la fiche, les autres restant à lui, et
   * chaque collègue qu'il ajoute (`<place>:member`).
   */
  choix: readonly string[];
  /** Chaque droit montré qu'il accorde, une chaîne par partie qui élargit. */
  droits: readonly string[];
};

/** Ce qu'une mise à jour a écrit. */
export type MiseAJourFaite = {
  installId: string;
  entryId: string;
  depuis: number;
  vers: number;
  collegues: { agentId: string; key: string; name: string }[];
  /** Les collègues ajoutés à l'équipe (#900). */
  ajoutes: { agentId: string; key: string; name: string }[];
  /** Les parties appliquées. */
  appliquees: string[];
  /** Les parties en conflit gardées telles que l'administrateur les avait. */
  gardees: string[];
};

/** Lit la base : le pool, ou la transaction de la mise à jour. */
type Lecteur = Pick<Database, "select">;

type Regle = CollegueLivre["actionRules"][number];
type Cible = { toolRef: string; effect: string; scope: string };

/** La force d'une règle : ne rien demander, demander une validation, laisser la personne le faire. */
function rang(comportement: string | null): number {
  return comportement === "hand_off" ? 2 : comportement === "ask" ? 1 : 0;
}

function cleDeCible({ toolRef, effect, scope }: Cible): string {
  return `${toolRef}|${effect}|${scope}`;
}

/** Les règles par ce qu'elles visent, la plus stricte quand deux visent la même chose. */
function parCible<T extends Cible & { behaviour: string }>(
  regles: readonly T[],
): Map<string, T> {
  const vues = new Map<string, T>();
  for (const regle of regles) {
    const cle = cleDeCible(regle);
    const deja = vues.get(cle);
    if (!deja || rang(regle.behaviour) > rang(deja.behaviour))
      vues.set(cle, regle);
  }
  return vues;
}

function objet(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Le collègue livré tel que `catalogue_installs.shipped` le garde, lu sans lever : une partie absente
 * ou d'une autre forme compte comme vide. Une ligne abîmée donne des conflits, jamais une erreur.
 */
export function lireLivre(value: unknown): CollegueLivre {
  const livre = objet(value) ? value : {};
  const texte = (v: unknown) => (typeof v === "string" ? v : "");
  const liste = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((element): element is string => typeof element === "string")
      : [];
  const regles: Regle[] = Array.isArray(livre.actionRules)
    ? livre.actionRules.flatMap((regle) =>
        objet(regle) &&
        typeof regle.toolRef === "string" &&
        (regle.behaviour === "ask" || regle.behaviour === "hand_off")
          ? [
              {
                toolRef: regle.toolRef,
                effect: typeof regle.effect === "string" ? regle.effect : "*",
                scope: typeof regle.scope === "string" ? regle.scope : "*",
                behaviour: regle.behaviour,
              },
            ]
          : [],
      )
    : [];
  // Un contenu incomplet ne compte pas : on ne sait alors pas ce que la fiche avait livré (#901).
  const contenus = objet(livre.skillContents)
    ? Object.fromEntries(
        Object.entries(livre.skillContents).flatMap(
          ([slug, contenu]): [string, CompetenceLivree][] =>
            objet(contenu) &&
            typeof contenu.title === "string" &&
            typeof contenu.summary === "string" &&
            typeof contenu.instructions === "string" &&
            Array.isArray(contenu.tools)
              ? [
                  [
                    slug,
                    {
                      title: contenu.title,
                      summary: contenu.summary,
                      instructions: contenu.instructions,
                      tools: liste(contenu.tools),
                    },
                  ],
                ]
              : [],
        ),
      )
    : null;
  return {
    name: texte(livre.name),
    title: texte(livre.title),
    roleDescription: texte(livre.roleDescription),
    avatarSeed: texte(livre.avatarSeed),
    systemPrompt: texte(livre.systemPrompt),
    skills: liste(livre.skills),
    ...(contenus === null ? {} : { skillContents: contenus }),
    tools: liste(livre.tools),
    actionRules: regles,
    canAsk: liste(livre.canAsk),
  };
}

/** Un collègue de l'installation, tel que la base le garde maintenant. */
type Installe = {
  agentId: string;
  installId: string;
  entryId: string;
  memberKey: string;
  version: number;
  shipped: CollegueLivre;
  ruleIds: string[];
  name: string;
  configuration: Record<string, unknown>;
  title: string;
  roleDescription: string;
  avatarSeed: string;
};

type Droit = {
  kind: string;
  ref: string;
  agentId: string;
  grantedBy: string | null;
};

type RegleEnBase = {
  id: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: string;
  revokedAt: Date | null;
};

/** Ce que le calcul a lu, pour que l'application écrive sans relire. */
type Lu = {
  fiche: Fiche;
  installes: Installe[];
  droits: Droit[];
  regles: RegleEnBase[];
  /** Les compétences de la fiche que l'installation donnerait parce qu'elle les écrit. */
  competencesAEcrire: Set<string>;
};

/** Les lignes de l'installation `installId`, sans les collègues supprimés. */
async function lireInstallation(
  lecteur: Lecteur,
  installId: string,
): Promise<Installe[]> {
  const lignes = await lecteur
    .select({
      agentId: catalogueInstalls.agentId,
      installId: catalogueInstalls.installId,
      entryId: catalogueInstalls.entryId,
      memberKey: catalogueInstalls.memberKey,
      version: catalogueInstalls.version,
      shipped: catalogueInstalls.shipped,
      ruleIds: catalogueInstalls.ruleIds,
      name: agents.name,
      configuration: agents.configuration,
      title: agentProfiles.title,
      roleDescription: agentProfiles.roleDescription,
      avatarSeed: agentProfiles.avatarSeed,
    })
    .from(catalogueInstalls)
    .innerJoin(agents, eq(agents.id, catalogueInstalls.agentId))
    .innerJoin(
      agentProfiles,
      eq(agentProfiles.agentId, catalogueInstalls.agentId),
    )
    .where(
      and(
        eq(catalogueInstalls.installId, installId),
        isNull(agentProfiles.deletedAt),
      ),
    )
    .orderBy(
      asc(catalogueInstalls.installedAt),
      asc(catalogueInstalls.memberKey),
    );
  return lignes.map((ligne) => ({
    ...ligne,
    shipped: lireLivre(ligne.shipped),
    configuration: objet(ligne.configuration) ? ligne.configuration : {},
  }));
}

/**
 * Escouade (#900) : les compétences que des collègues supprimés de cette équipe tenaient du catalogue.
 * La suppression est douce et retire l'origine, pas les droits : un collègue supprimé est de cette
 * équipe si un droit de solliciter marqué du catalogue le lie encore à l'un de ses collègues. Sans ce
 * lien, rien ne prouve que la compétence est celle de la fiche, et son nom compte comme pris.
 * Supprimer une compétence retire tous ses droits : une autre, réécrite au même nom, n'y est pas.
 */
async function competencesDesSupprimes(
  lecteur: Lecteur,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const liens = await lecteur
    .select({ agentId: pluginGrants.agentId, ref: pluginGrants.ref })
    .from(pluginGrants)
    .where(
      and(
        eq(pluginGrants.kind, HANDOFF_GRANT),
        eq(pluginGrants.grantedBy, CATALOGUE_GRANT),
        or(
          inArray(pluginGrants.agentId, [...ids]),
          inArray(pluginGrants.ref, [...ids]),
        ),
      ),
    );
  const lies = liens
    .flatMap(({ agentId, ref }) => [agentId, ref])
    .filter((id) => !ids.includes(id));
  if (lies.length === 0) return new Set();
  const tenues = await lecteur
    .select({ ref: pluginGrants.ref })
    .from(pluginGrants)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, pluginGrants.agentId))
    .where(
      and(
        inArray(pluginGrants.agentId, lies),
        eq(pluginGrants.kind, "skill"),
        eq(pluginGrants.grantedBy, CATALOGUE_GRANT),
        isNotNull(agentProfiles.deletedAt),
      ),
    );
  return new Set(tenues.map(({ ref }) => ref));
}

/**
 * Escouade (#901) : les compétences déjà écrites que `fiche` corrige, champ par champ. Seulement
 * celles qu'un collègue de l'installation tient du catalogue et que la nouvelle version donne encore,
 * à lui ou à un autre.
 */
async function competencesCorrigees(
  lecteur: Lecteur,
  fiche: Fiche,
  installes: readonly Installe[],
  droits: readonly Droit[],
  desSupprimes: ReadonlySet<string>,
): Promise<CompetenceDuDifferentiel[]> {
  const porteurs = (slug: string) =>
    installes.filter(({ agentId }) =>
      droits.some(
        (droit) =>
          droit.agentId === agentId &&
          droit.kind === "skill" &&
          droit.ref === slug &&
          droit.grantedBy === CATALOGUE_GRANT,
      ),
    );
  const candidates = fiche.skills.filter(
    ({ slug }) =>
      fiche.agents.some(({ skills }) => skills.includes(slug)) &&
      (porteurs(slug).length > 0 || desSupprimes.has(slug)),
  );
  if (candidates.length === 0) return [];
  const ecrites = await lecteur
    .select({
      id: skillTable.id,
      slug: skillTable.slug,
      title: skillTable.title,
      summary: skillTable.summary,
      instructions: skillTable.instructions,
    })
    .from(skillTable)
    .where(
      inArray(
        skillTable.slug,
        candidates.map(({ slug }) => slug),
      ),
    );
  if (ecrites.length === 0) return [];
  const declares = await lecteur
    .select({ skillId: skillTools.skillId, ref: skillTools.ref })
    .from(skillTools)
    .where(
      inArray(
        skillTools.skillId,
        ecrites.map(({ id }) => id),
      ),
    );
  const outils = (refs: readonly string[]) =>
    [...new Set(refs)].sort().join("\n");

  return candidates.flatMap((livree) => {
    const ecrite = ecrites.find(({ slug }) => slug === livree.slug);
    if (!ecrite) return [];
    const avant = porteurs(livree.slug)
      .map(({ shipped }) => shipped.skillContents?.[livree.slug])
      .find((contenu) => contenu !== undefined);
    const champs: [GenreDePartie, string | null, string, string][] = [
      ["skillTitle", avant?.title ?? null, livree.title, ecrite.title],
      ["skillSummary", avant?.summary ?? null, livree.summary, ecrite.summary],
      [
        "skillInstructions",
        avant?.instructions ?? null,
        livree.instructions,
        ecrite.instructions,
      ],
      [
        "skillTools",
        avant ? outils(avant.tools) : null,
        outils(livree.tools),
        outils(
          declares
            .filter(({ skillId }) => skillId === ecrite.id)
            .map(({ ref }) => ref),
        ),
      ],
    ];
    const parties = champs.flatMap(
      ([genre, a, n, l]): PartieDuDifferentiel[] => {
        const [av, ap, lo] = [a === null ? null : a.trim(), n.trim(), l.trim()];
        // La fiche ne le change pas, ou rien ne dit qu'elle l'ait changé et il est déjà ainsi.
        if (av === ap || (av === null && lo === ap)) return [];
        return [
          {
            id: `competence:${livree.slug}:${genre}`,
            genre,
            cle: livree.slug,
            libelle: ecrite.title,
            regle: null,
            avant: av,
            apres: ap,
            local: lo,
            etat: lo === ap ? "deja" : "conflit",
            avec: [],
            manque: null,
            elargit: false,
            droit: null,
          },
        ];
      },
    );
    return parties.length === 0
      ? []
      : [{ slug: livree.slug, title: ecrite.title, parties }];
  });
}

/** Toutes les parties d'un différentiel : celles des collègues, puis celles des compétences. */
function partiesDe({ membres, competences }: Differentiel) {
  return [...membres, ...competences].flatMap(({ parties }) => parties);
}

function texteDe(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Le différentiel de l'installation `installId` vers la fiche que l'écran propose, ou `null` s'il n'y
 * a pas de mise à jour : installation inconnue, fiche écartée, en attente ou absente, version plus
 * ancienne ou égale.
 */
async function calculer(
  lecteur: Lecteur,
  installId: string,
  proposees: readonly Fiche[],
): Promise<{ differentiel: Differentiel; lu: Lu } | null> {
  const installes = await lireInstallation(lecteur, installId);
  const premier = installes[0];
  if (!premier) return null;
  const depuis = Math.min(...installes.map(({ version }) => version));
  const fiche = ficheDeLaMiseAJour(
    proposees,
    premier.entryId,
    depuis,
    installes.map(({ memberKey }) => memberKey),
  );
  if (!fiche) return null;

  const ids = installes.map(({ agentId }) => agentId);
  const droits: Droit[] = await lecteur
    .select({
      kind: pluginGrants.kind,
      ref: pluginGrants.ref,
      agentId: pluginGrants.agentId,
      grantedBy: pluginGrants.grantedBy,
    })
    .from(pluginGrants)
    .where(inArray(pluginGrants.agentId, ids));
  const idsDeRegles = installes.flatMap(({ ruleIds }) => ruleIds);
  const regles: RegleEnBase[] =
    idsDeRegles.length === 0
      ? []
      : await lecteur
          .select({
            id: approvalTeamRules.id,
            botId: approvalTeamRules.botId,
            toolRef: approvalTeamRules.toolRef,
            effect: approvalTeamRules.effect,
            scope: approvalTeamRules.scope,
            behaviour: approvalTeamRules.behaviour,
            revokedAt: approvalTeamRules.revokedAt,
          })
          .from(approvalTeamRules)
          .where(inArray(approvalTeamRules.id, idsDeRegles));
  // Ce que ce déploiement accorderait des outils de la nouvelle version : application branchée, outil annoncé.
  const plan = await planDInstallation(lecteur, fiche, []);
  const slugs = fiche.skills.map(({ slug }) => slug);
  const existantes = new Set(
    slugs.length === 0
      ? []
      : (
          await lecteur
            .select({ slug: skillTable.slug })
            .from(skillTable)
            .where(inArray(skillTable.slug, slugs))
        ).map(({ slug }) => slug),
  );

  const parPlace = new Map(installes.map((ligne) => [ligne.memberKey, ligne]));
  const accordeA = (agentId: string, kind: string, ref: string) =>
    droits.find(
      (droit) =>
        droit.agentId === agentId && droit.kind === kind && droit.ref === ref,
    );
  const localDe = (agentId: string, kind: string, ref: string) => {
    const droit = accordeA(agentId, kind, ref);
    return droit === undefined
      ? null
      : droit.grantedBy === CATALOGUE_GRANT
        ? "catalogue"
        : "main";
  };
  /*
   * Une compétence que la fiche ajoute se donne si elle n'existe pas encore (la mise à jour l'écrit),
   * ou si un collègue de cette installation la tient déjà du catalogue, ou la tenait avant d'être
   * supprimé (#900) : c'est celle de la fiche.
   * Sinon une compétence au même nom, écrite par quelqu'un d'autre, serait donnée à sa place.
   */
  const competencesAEcrire = new Set(slugs.filter((s) => !existantes.has(s)));
  const desSupprimes = await competencesDesSupprimes(lecteur, ids);
  const competenceDeLaFiche = (slug: string) =>
    competencesAEcrire.has(slug) ||
    desSupprimes.has(slug) ||
    droits.some(
      (droit) =>
        droit.kind === "skill" &&
        droit.ref === slug &&
        droit.grantedBy === CATALOGUE_GRANT,
    );
  const titreDe = new Map(fiche.skills.map((s) => [s.slug, s.title]));
  const nomDePlace = new Map(fiche.agents.map((m) => [m.key, m.name]));

  /** Les outils de la fiche que ce déploiement accorde à cette place. */
  const outilsAccordes = (place: string) =>
    new Set(
      plan.membres
        .find(({ key }) => key === place)
        ?.applications.flatMap(({ accordes }) => accordes) ?? [],
    );

  /*
   * Escouade (#900) : ce que l'ajout de ce collègue accorderait et poserait. Un droit vers un autre
   * collègue absent ne vaut que si les deux sont ajoutés ; il est montré du côté de celui qui sollicite.
   */
  const partiesDUnAjout = (membre: MembreDeFiche): PartieDuDifferentiel[] => {
    const choixDe = (place: string) => `${place}:member`;
    const base = {
      regle: null,
      avant: null,
      apres: "present",
      local: null,
      etat: "ajout",
      manque: null,
      elargit: false,
      droit: null,
      avec: [choixDe(membre.key)],
    } as const;
    const droit = (
      genre: "tool" | "skill" | "canAsk" | "askedBy",
      cle: string,
      libelle: string,
      chaine: string,
      manque: PartieDuDifferentiel["manque"],
      avec: string[] = [choixDe(membre.key)],
    ): PartieDuDifferentiel => ({
      ...base,
      id: `${membre.key}:${genre}:${cle}`,
      genre,
      cle,
      libelle,
      ...(manque === null
        ? { elargit: true, droit: chaine, avec }
        : { etat: "manquante", manque, avec: [] }),
    });
    const accordes = outilsAccordes(membre.key);
    return [
      {
        ...base,
        id: choixDe(membre.key),
        genre: "member",
        cle: membre.key,
        libelle: null,
        avec: [...base.avec],
      },
      ...collegueLivre(fiche, membre)
        // Les Routines sont données à chaque collègue IA par le serveur lui-même.
        .tools.filter((ref) => !isAlwaysOn(ref))
        .map((ref) => {
          const type = ref.slice(0, ref.indexOf("/"));
          return droit(
            "tool",
            ref,
            catalogueEntry(type)?.title ?? type,
            `${membre.key} mcp ${ref}`,
            accordes.has(ref) ? null : "application",
          );
        }),
      ...membre.skills.map((slug) =>
        droit(
          "skill",
          slug,
          titreDe.get(slug) ?? slug,
          `${membre.key} skill ${slug}`,
          competenceDeLaFiche(slug) ? null : "competence",
        ),
      ),
      ...membre.canAsk.map((place) =>
        droit(
          "canAsk",
          place,
          parPlace.get(place)?.name ?? nomDePlace.get(place) ?? place,
          `${membre.key} bot ${place}`,
          null,
          parPlace.has(place)
            ? [choixDe(membre.key)]
            : [choixDe(membre.key), choixDe(place)],
        ),
      ),
      ...fiche.agents
        .filter(
          ({ key, canAsk }) => parPlace.has(key) && canAsk.includes(membre.key),
        )
        .map(({ key, name }) =>
          droit(
            "askedBy",
            key,
            parPlace.get(key)?.name ?? name,
            `${key} bot ${membre.key}`,
            null,
          ),
        ),
      ...[...parCible(reglesQuiResserrent(membre))].map(
        ([
          cle,
          { toolRef, effect, scope, behaviour },
        ]): PartieDuDifferentiel => ({
          ...base,
          id: `${membre.key}:rule:${cle}`,
          genre: "rule",
          cle,
          libelle: null,
          regle: { toolRef, effect, scope },
          apres: behaviour,
          avec: [...base.avec],
        }),
      ),
    ];
  };

  const membres: MembreDuDifferentiel[] = [];
  for (const membre of fiche.agents) {
    const installe = parPlace.get(membre.key);
    if (!installe) {
      membres.push({
        key: membre.key,
        agentId: null,
        name: membre.name,
        avatarSeed: membre.avatarSeed ?? fiche.description.avatarSeed,
        roleDescription: membre.roleDescription,
        statut: "absent",
        parties: partiesDUnAjout(membre),
      });
      continue;
    }
    const avant = installe.shipped;
    const apres = collegueLivre(fiche, membre);
    const agentId = installe.agentId;
    const parties: PartieDuDifferentiel[] = [];
    const partie = (
      genre: GenreDePartie,
      cle: string | null,
      valeurs: Pick<
        PartieDuDifferentiel,
        "avant" | "apres" | "local" | "etat"
      > &
        Partial<
          Pick<
            PartieDuDifferentiel,
            "libelle" | "regle" | "manque" | "elargit" | "droit"
          >
        >,
    ) =>
      parties.push({
        id:
          cle === null
            ? `${membre.key}:${genre}`
            : `${membre.key}:${genre}:${cle}`,
        genre,
        cle,
        libelle: null,
        regle: null,
        manque: null,
        elargit: false,
        droit: null,
        avec: [],
        ...valeurs,
      });

    // Les textes : nom, titre, ce qu'il fait, avatar, consignes de la fiche.
    const textes: [GenreDePartie, string, string, string][] = [
      ["name", avant.name, apres.name, installe.name],
      ["title", avant.title, apres.title, installe.title],
      [
        "roleDescription",
        avant.roleDescription,
        apres.roleDescription,
        installe.roleDescription,
      ],
      ["avatarSeed", avant.avatarSeed, apres.avatarSeed, installe.avatarSeed],
      [
        "systemPrompt",
        avant.systemPrompt,
        apres.systemPrompt,
        texteDe(installe.configuration.systemPrompt),
      ],
    ];
    for (const [genre, a, n, l] of textes) {
      const [av, ap, lo] = [a.trim(), n.trim(), l.trim()];
      if (av === ap) continue;
      partie(genre, null, {
        avant: av,
        apres: ap,
        local: lo,
        etat: lo === av ? "reportee" : lo === ap ? "deja" : "conflit",
      });
    }

    /*
     * Les droits : un outil, une compétence, un collègue à solliciter. Ajouté par la fiche : déjà là,
     * accordé (élargit), ou manquant. Retiré par la fiche : retiré s'il vient du catalogue, en conflit
     * s'il a été accordé à la main, déjà ainsi s'il n'est plus là.
     */
    const droitDe = (
      genre: "tool" | "skill" | "canAsk",
      cle: string,
      ajoute: boolean,
      kind: string,
      ref: string | null,
      chaine: string,
      libelle: string,
      accordable:
        | { ok: true }
        | { ok: false; manque: "application" | "competence" | "collegue" },
    ) => {
      const local = ref === null ? null : localDe(agentId, kind, ref);
      if (ajoute) {
        if (local !== null || (genre === "tool" && isAlwaysOn(cle)))
          return partie(genre, cle, {
            libelle,
            avant: null,
            apres: "present",
            local,
            etat: "deja",
          });
        if (!accordable.ok)
          return partie(genre, cle, {
            libelle,
            avant: null,
            apres: "present",
            local,
            etat: "manquante",
            manque: accordable.manque,
          });
        return partie(genre, cle, {
          libelle,
          avant: null,
          apres: "present",
          local,
          etat: "reportee",
          elargit: true,
          droit: chaine,
        });
      }
      return partie(genre, cle, {
        libelle,
        avant: "present",
        apres: null,
        local,
        etat:
          local === "catalogue"
            ? "reportee"
            : local === "main"
              ? "conflit"
              : "deja",
      });
    };

    const accordes = outilsAccordes(membre.key);
    for (const ref of new Set([...avant.tools, ...apres.tools])) {
      const ajoute = apres.tools.includes(ref);
      if (avant.tools.includes(ref) === ajoute) continue;
      const type = ref.slice(0, ref.indexOf("/"));
      droitDe(
        "tool",
        ref,
        ajoute,
        "mcp",
        ref,
        `${membre.key} mcp ${ref}`,
        catalogueEntry(type)?.title ?? type,
        accordes.has(ref) ? { ok: true } : { ok: false, manque: "application" },
      );
    }
    for (const slug of new Set([...avant.skills, ...apres.skills])) {
      const ajoute = apres.skills.includes(slug);
      if (avant.skills.includes(slug) === ajoute) continue;
      droitDe(
        "skill",
        slug,
        ajoute,
        "skill",
        slug,
        `${membre.key} skill ${slug}`,
        titreDe.get(slug) ?? slug,
        competenceDeLaFiche(slug)
          ? { ok: true }
          : { ok: false, manque: "competence" },
      );
    }
    for (const place of new Set([...avant.canAsk, ...apres.canAsk])) {
      const ajoute = apres.canAsk.includes(place);
      if (avant.canAsk.includes(place) === ajoute) continue;
      const cible = parPlace.get(place);
      droitDe(
        "canAsk",
        place,
        ajoute,
        HANDOFF_GRANT,
        cible?.agentId ?? null,
        `${membre.key} bot ${place}`,
        cible?.name ?? nomDePlace.get(place) ?? place,
        cible ? { ok: true } : { ok: false, manque: "collegue" },
      );
    }

    // Les règles, par ce qu'elles visent. Le collègue tel qu'il est : les règles de `rule_ids` en vigueur.
    const reglesAvant = parCible(avant.actionRules);
    const reglesApres = parCible(apres.actionRules);
    const ici = new Set(installe.ruleIds);
    const reglesLocales = parCible(
      regles.filter(
        (regle) =>
          ici.has(regle.id) &&
          regle.botId === agentId &&
          regle.revokedAt === null,
      ),
    );
    for (const cle of new Set([...reglesAvant.keys(), ...reglesApres.keys()])) {
      const a = reglesAvant.get(cle)?.behaviour ?? null;
      const n = reglesApres.get(cle)?.behaviour ?? null;
      if (a === n) continue;
      const l = reglesLocales.get(cle)?.behaviour ?? null;
      const vise = reglesAvant.get(cle) ?? reglesApres.get(cle);
      if (!vise) continue;
      const etat: EtatDePartie =
        l === a ? "reportee" : l === n ? "deja" : "conflit";
      // Prendre la fiche relâche la règle quand elle est moins stricte que celle en vigueur.
      const elargit = etat !== "deja" && rang(n) < rang(l);
      partie("rule", cle, {
        regle: {
          toolRef: vise.toolRef,
          effect: vise.effect,
          scope: vise.scope,
        },
        avant: a,
        apres: n,
        local: l,
        etat,
        elargit,
        droit: elargit
          ? `${membre.key} rule ${vise.toolRef} ${vise.effect} ${vise.scope} ${l ?? "none"}>${n ?? "none"}`
          : null,
      });
    }

    membres.push({
      key: membre.key,
      agentId,
      name: installe.name,
      avatarSeed: installe.avatarSeed || agentId,
      roleDescription: null,
      statut: "mis_a_jour",
      parties,
    });
  }
  // Les collègues de l'installation dont la nouvelle version n'a plus la place.
  for (const installe of installes)
    if (!fiche.agents.some(({ key }) => key === installe.memberKey))
      membres.push({
        key: installe.memberKey,
        agentId: installe.agentId,
        name: installe.name,
        avatarSeed: installe.avatarSeed || installe.agentId,
        roleDescription: null,
        statut: "retire",
        parties: [
          {
            id: `${installe.memberKey}:member`,
            genre: "member",
            cle: installe.memberKey,
            libelle: null,
            regle: null,
            avant: "present",
            apres: null,
            local: "present",
            etat: "reportee",
            manque: null,
            elargit: false,
            droit: null,
            avec: [],
          },
        ],
      });

  const sansEmpreinte = {
    installId,
    entryId: fiche.id,
    entryName: fiche.description.name,
    depuis,
    vers: fiche.version,
    membres,
    competences: await competencesCorrigees(
      lecteur,
      fiche,
      installes,
      droits,
      desSupprimes,
    ),
  };
  return {
    differentiel: {
      ...sansEmpreinte,
      empreinte: createHash("sha256")
        .update(JSON.stringify(sansEmpreinte))
        .digest("hex"),
    },
    lu: { fiche, installes, droits, regles, competencesAEcrire },
  };
}

export type MiseAJourService = {
  /** Le différentiel de l'installation `installId`, ou `null` s'il n'y a pas de mise à jour. */
  differentiel(installId: string): Promise<Differentiel | null>;
  /**
   * Applique la mise à jour au nom de `par`, sur la confirmation de l'administrateur. Lève
   * {@link CatalogueRefus} sans rien écrire si elle n'existe pas, si le différentiel a changé depuis
   * l'affichage, ou si un droit montré n'est pas confirmé.
   */
  mettreAJour(
    installId: string,
    par: Installateur,
    confirmation: ConfirmationDeMiseAJour,
  ): Promise<MiseAJourFaite>;
};

/** Le service de l'écran Catalogue, installation et mise à jour. */
export type CatalogueAdmin = CatalogueService & MiseAJourService;

/** L'écran Catalogue entier : l'installation (`installation.ts`) et la mise à jour. */
export function createCatalogueAdmin(deps: CatalogueDeps): CatalogueAdmin {
  const service = createCatalogueService(deps);
  return { ...service, ...createMiseAJour(deps, service.proposees) };
}

/** La mise à jour seule, sur les fiches que l'écran propose (`proposees`). */
export function createMiseAJour(
  deps: CatalogueDeps,
  proposees: () => Fiche[],
): MiseAJourService {
  const { database, reglesDEquipe } = deps;
  return {
    async differentiel(installId) {
      return (
        (await calculer(database, installId, proposees()))?.differentiel ?? null
      );
    },

    async mettreAJour(installId, par, confirmation) {
      if (currentEdition() === "personal")
        throw new CatalogueRefus("catalogue.team_edition_only", 409);
      return database.transaction(async (transaction) => {
        /*
         * Les collègues de l'installation sont verrouillés avant d'être relus, dans l'ordre d'une
         * modification de profil ou d'une suppression (le collègue, son profil, puis son origine) :
         * une modification faite à côté attend, ou se voit dans l'empreinte. Une seconde mise à jour
         * attend la première, puis ne trouve plus rien à mettre à jour.
         */
        const ids = (
          await transaction
            .select({ agentId: catalogueInstalls.agentId })
            .from(catalogueInstalls)
            .where(eq(catalogueInstalls.installId, installId))
            .orderBy(asc(catalogueInstalls.agentId))
        ).map(({ agentId }) => agentId);
        if (ids.length > 0) {
          await transaction
            .select({ id: agents.id })
            .from(agents)
            .where(inArray(agents.id, ids))
            .orderBy(asc(agents.id))
            .for("update");
          await transaction
            .select({ agentId: agentProfiles.agentId })
            .from(agentProfiles)
            .where(inArray(agentProfiles.agentId, ids))
            .orderBy(asc(agentProfiles.agentId))
            .for("update");
          await transaction
            .select({ agentId: catalogueInstalls.agentId })
            .from(catalogueInstalls)
            .where(eq(catalogueInstalls.installId, installId))
            .orderBy(asc(catalogueInstalls.agentId))
            .for("update");
          /*
           * Escouade (#901) : les compétences que ces collègues tiennent du catalogue, de même : une
           * correction faite à côté dans Administration → Compétences attend, ou se voit dans
           * l'empreinte. Sans ce verrou, un choix pour la fiche écraserait un texte jamais montré.
           */
          const tenues = [
            ...(await competencesDesSupprimes(transaction, ids)),
            ...(
              await transaction
                .select({ ref: pluginGrants.ref })
                .from(pluginGrants)
                .where(
                  and(
                    inArray(pluginGrants.agentId, ids),
                    eq(pluginGrants.kind, "skill"),
                    eq(pluginGrants.grantedBy, CATALOGUE_GRANT),
                  ),
                )
            ).map(({ ref }) => ref),
          ];
          if (tenues.length > 0)
            await transaction
              .select({ id: skillTable.id })
              .from(skillTable)
              .where(inArray(skillTable.slug, tenues))
              .orderBy(asc(skillTable.id))
              .for("update");
        }
        const calcul = await calculer(transaction, installId, proposees());
        if (!calcul) throw new CatalogueRefus("catalogue.update_unknown", 404);
        const { differentiel, lu } = calcul;
        if (
          confirmation.version !== differentiel.vers ||
          confirmation.empreinte !== differentiel.empreinte
        )
          throw new CatalogueRefus("catalogue.update_changed", 409);

        const choisies = new Set(confirmation.choix);
        const appliquee = (partie: PartieDuDifferentiel) =>
          partie.etat === "reportee" ||
          (partie.etat === "ajout" &&
            partie.avec.every((id) => choisies.has(id))) ||
          (partie.etat === "conflit" && choisies.has(partie.id));
        const confirmes = new Set(confirmation.droits);
        const parties = partiesDe(differentiel);
        if (
          parties.some(
            (partie) =>
              appliquee(partie) &&
              partie.elargit &&
              (partie.droit === null || !confirmes.has(partie.droit)),
          )
        )
          throw new CatalogueRefus("catalogue.update_unconfirmed", 409);

        return appliquer(transaction, differentiel, lu, par, appliquee);
      });
    },
  };

  async function appliquer(
    transaction: ApprovalTransaction,
    differentiel: Differentiel,
    lu: Lu,
    par: Installateur,
    appliquee: (partie: PartieDuDifferentiel) => boolean,
  ): Promise<MiseAJourFaite> {
    const { fiche, installes } = lu;
    const now = new Date();
    const parPlace = new Map(
      installes.map((ligne) => [ligne.memberKey, ligne]),
    );
    const contexte = {
      via: "catalogue",
      entry: fiche.id,
      install: differentiel.installId,
      from: differentiel.depuis,
      to: differentiel.vers,
    };
    const aRevoquer: string[] = [];
    const aEcrire: {
      botId: string;
      toolRef: string;
      effect: string;
      scope: string;
      behaviour: "ask" | "hand_off";
    }[] = [];
    const journal = new Map<
      string,
      {
        appliquees: string[];
        gardees: string[];
        accordes: string[];
        retires: string[];
      }
    >();
    const noter = (agentId: string) => {
      const deja = journal.get(agentId);
      if (deja) return deja;
      const neuf = { appliquees: [], gardees: [], accordes: [], retires: [] };
      journal.set(agentId, neuf);
      return neuf;
    };
    const accorder = async (agentId: string, kind: string, ref: string) => {
      await transaction
        .insert(pluginGrants)
        .values({
          kind,
          ref,
          agentId,
          grantedBy: CATALOGUE_GRANT,
          grantedAs: "admin",
        })
        .onConflictDoNothing();
      noter(agentId).accordes.push(`${kind}:${ref}`);
    };
    const retirer = async (agentId: string, kind: string, ref: string) => {
      await transaction
        .delete(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, kind),
            eq(pluginGrants.ref, ref),
            eq(pluginGrants.agentId, agentId),
          ),
        );
      noter(agentId).retires.push(`${kind}:${ref}`);
    };

    for (const membre of differentiel.membres) {
      if (membre.statut !== "mis_a_jour" || membre.agentId === null) continue;
      const agentId = membre.agentId;
      const installe = parPlace.get(membre.key);
      const membreDeFiche = fiche.agents.find(({ key }) => key === membre.key);
      if (!installe || !membreDeFiche) continue;
      const note = noter(agentId);
      const agent: { name?: string; configuration?: Record<string, unknown> } =
        {};
      const profil: {
        title?: string;
        roleDescription?: string;
        avatarSeed?: string;
      } = {};
      for (const partie of membre.parties) {
        if (!appliquee(partie)) {
          if (partie.etat === "conflit") note.gardees.push(partie.id);
          continue;
        }
        note.appliquees.push(partie.id);
        const apres = partie.apres;
        switch (partie.genre) {
          case "name":
            agent.name = apres ?? installe.name;
            break;
          case "systemPrompt":
            // Les consignes ajoutées (`addedInstructions`) et le reste de la configuration restent.
            agent.configuration = {
              ...installe.configuration,
              systemPrompt: apres ?? "",
            };
            break;
          case "title":
            profil.title = apres ?? "";
            break;
          case "roleDescription":
            profil.roleDescription = apres ?? "";
            break;
          case "avatarSeed":
            profil.avatarSeed = apres ?? "";
            break;
          case "tool":
            if (partie.cle === null || isAlwaysOn(partie.cle)) break;
            if (apres !== null) await accorder(agentId, "mcp", partie.cle);
            else await retirer(agentId, "mcp", partie.cle);
            break;
          case "skill":
            if (partie.cle === null) break;
            if (apres !== null) {
              await ecrireCompetence(partie.cle);
              await accorder(agentId, "skill", partie.cle);
            } else await retirer(agentId, "skill", partie.cle);
            break;
          case "canAsk": {
            const cible =
              partie.cle === null ? undefined : parPlace.get(partie.cle);
            if (!cible) break;
            if (apres !== null)
              await accorder(agentId, HANDOFF_GRANT, cible.agentId);
            else await retirer(agentId, HANDOFF_GRANT, cible.agentId);
            break;
          }
          case "rule": {
            if (partie.regle === null) break;
            const cle = cleDeCible(partie.regle);
            const ici = new Set(installe.ruleIds);
            // Les règles de la fiche en vigueur sur cette cible, jamais une règle posée à la main.
            aRevoquer.push(
              ...lu.regles
                .filter(
                  (regle) =>
                    ici.has(regle.id) &&
                    regle.botId === agentId &&
                    regle.revokedAt === null &&
                    cleDeCible(regle) === cle,
                )
                .map(({ id }) => id),
            );
            if (apres !== null) {
              // Revérifiée avant l'écriture : une règle de fiche ne fait que demander ou laisser faire.
              if (
                !(COMPORTEMENTS_DE_FICHE as readonly string[]).includes(apres)
              )
                throw new Error(
                  `Refused: the rule on ${partie.regle.toolRef} would widen what people approved (${apres}). A catalogue entry may only ask or hand off.`,
                );
              aEcrire.push({
                botId: agentId,
                ...partie.regle,
                behaviour: apres as "ask" | "hand_off",
              });
            }
            break;
          }
          default:
            break;
        }
      }
      if (agent.name !== undefined || agent.configuration !== undefined)
        await transaction
          .update(agents)
          .set({ ...agent, updatedAt: now })
          .where(eq(agents.id, agentId));
      if (Object.keys(profil).length > 0)
        await transaction
          .update(agentProfiles)
          .set({ ...profil, updatedAt: now })
          .where(eq(agentProfiles.agentId, agentId));
    }

    /*
     * Escouade (#900) : les collègues que l'administrateur ajoute. Tous créés d'abord : l'un peut
     * solliciter l'autre. Leurs règles partent avec celles de la mise à jour, en une seule écriture.
     */
    const ajouts = differentiel.membres.flatMap((membre) => {
      const membreDeFiche = fiche.agents.find(({ key }) => key === membre.key);
      return membre.statut === "absent" &&
        membreDeFiche &&
        membre.parties.some(
          (partie) => partie.genre === "member" && appliquee(partie),
        )
        ? [{ membre, membreDeFiche, agentId: `agent_${randomUUID()}` }]
        : [];
    });
    const idDePlace = new Map([
      ...installes.map(
        ({ memberKey, agentId }) => [memberKey, agentId] as const,
      ),
      ...ajouts.map(({ membre, agentId }) => [membre.key, agentId] as const),
    ]);
    for (const { membreDeFiche, agentId } of ajouts)
      await creerCollegueDeFiche(transaction, fiche, membreDeFiche, agentId);
    for (const { membre, agentId } of ajouts)
      for (const partie of membre.parties.filter(appliquee)) {
        if (partie.genre === "rule" && partie.regle !== null)
          aEcrire.push({
            botId: agentId,
            ...partie.regle,
            behaviour: partie.apres as "ask" | "hand_off",
          });
        if (partie.cle === null) continue;
        const autre = idDePlace.get(partie.cle);
        if (partie.genre === "tool") await accorder(agentId, "mcp", partie.cle);
        if (partie.genre === "skill") {
          await ecrireCompetence(partie.cle);
          await accorder(agentId, "skill", partie.cle);
        }
        if (partie.genre === "canAsk" && autre)
          await accorder(agentId, HANDOFF_GRANT, autre);
        if (partie.genre === "askedBy" && autre)
          await accorder(autre, HANDOFF_GRANT, agentId);
      }

    // Les compétences corrigées, sur les champs que l'administrateur a pris de la fiche (#901).
    const corrigees: { slug: string; appliquees: string[] }[] = [];
    for (const { slug, parties } of differentiel.competences) {
      const prises = parties.filter(appliquee);
      // Au registre de chaque collègue de l'installation qui la tient, comme ses autres parties.
      for (const { agentId } of installes.filter(({ agentId }) =>
        lu.droits.some(
          (droit) =>
            droit.agentId === agentId &&
            droit.kind === "skill" &&
            droit.ref === slug,
        ),
      )) {
        const note = noter(agentId);
        for (const partie of parties)
          if (appliquee(partie)) note.appliquees.push(partie.id);
          else if (partie.etat === "conflit") note.gardees.push(partie.id);
      }
      if (prises.length === 0) continue;
      await corrigerCompetence(slug, prises);
      corrigees.push({ slug, appliquees: prises.map(({ id }) => id) });
    }

    // Un spécialiste retiré de l'équipe reste installé, sans équipe.
    const idsDeLInstallation = installes.map(({ agentId }) => agentId);
    for (const membre of differentiel.membres) {
      if (membre.statut !== "retire" || membre.agentId === null) continue;
      const sortants = await transaction
        .delete(pluginGrants)
        .where(
          and(
            eq(pluginGrants.agentId, membre.agentId),
            eq(pluginGrants.kind, HANDOFF_GRANT),
            eq(pluginGrants.grantedBy, CATALOGUE_GRANT),
            inArray(pluginGrants.ref, idsDeLInstallation),
          ),
        )
        .returning({ ref: pluginGrants.ref });
      const note = noter(membre.agentId);
      note.appliquees.push(`${membre.key}:member`);
      note.retires.push(
        ...sortants.map(({ ref }) => `${HANDOFF_GRANT}:${ref}`),
      );
      await transaction
        .update(catalogueInstalls)
        .set({ installId: randomUUID(), updatedAt: now })
        .where(eq(catalogueInstalls.agentId, membre.agentId));
    }

    // Les règles : d'abord celles que la fiche retire ou change, puis les siennes, dans cette transaction.
    const revoquees = await revokeTeamRulesWithin(
      transaction,
      par.id,
      aRevoquer,
      contexte,
    );
    const ecrites =
      aEcrire.length === 0
        ? []
        : await reglesDEquipe.createTeamRules(
            par.id,
            aEcrire,
            undefined,
            transaction,
            contexte,
          );

    // La nouvelle version, le collègue tel qu'elle le livre, et ses règles.
    const collegues: MiseAJourFaite["collegues"] = [];
    for (const membre of differentiel.membres) {
      if (membre.statut !== "mis_a_jour" || membre.agentId === null) continue;
      const agentId = membre.agentId;
      const installe = parPlace.get(membre.key);
      const membreDeFiche = fiche.agents.find(({ key }) => key === membre.key);
      if (!installe || !membreDeFiche) continue;
      const revoqueesIci = new Set(revoquees);
      await transaction
        .update(catalogueInstalls)
        .set({
          version: fiche.version,
          shipped: collegueLivre(fiche, membreDeFiche),
          ruleIds: [
            ...installe.ruleIds.filter((id) => !revoqueesIci.has(id)),
            ...ecrites
              .filter((regle) => regle.botId === agentId)
              .map(({ id }) => id),
          ],
          updatedAt: now,
        })
        .where(eq(catalogueInstalls.agentId, agentId));
      collegues.push({ agentId, key: membre.key, name: membre.name });
    }

    const reglesDe = (agentId: string) =>
      ecrites.filter(({ botId }) => botId === agentId).map(({ id }) => id);
    if (ajouts.length > 0)
      await transaction.insert(catalogueInstalls).values(
        ajouts.map(({ membreDeFiche, agentId }) => ({
          agentId,
          installId: differentiel.installId,
          entryId: fiche.id,
          memberKey: membreDeFiche.key,
          version: fiche.version,
          shipped: collegueLivre(fiche, membreDeFiche),
          ruleIds: reglesDe(agentId),
          installedBy: par.id,
          installedAt: now,
          updatedAt: now,
        })),
      );
    // Un collègue ajouté a sa ligne `bot.created`, pas une ligne de mise à jour.
    const accordesA = new Map(
      ajouts.map(({ agentId }) => {
        const accordes = journal.get(agentId)?.accordes ?? [];
        journal.delete(agentId);
        return [agentId, accordes] as const;
      }),
    );

    /*
     * Escouade (#909, septième lot) : les lignes en dernier, sur la transaction de la mise à jour,
     * comme avant ; un refus du registre la défait toute, retraits compris. Il se lève maintenant en
     * `TraceRefuseeError`, que la route rend en 503 `audit.write_failed` au lieu de 500. La mise à
     * jour reste entière ou rien : retirer un collègue IA a son propre geste d'arrêt
     * (`DELETE /api/agents/:id`), qui se fait même registre en panne.
     */
    await inscriptions(
      createAuditStore(transaction as unknown as Database),
      () => [
        // Un collègue ajouté : la même ligne qu'à l'installation.
        ...ajouts.map(({ membre, agentId }) => ({
          eventType: "bot.created" as const,
          targetType: "agent",
          targetId: agentId,
          actorUserId: par.id,
          payload: {
            bot: agentId,
            actor: par.email,
            via: "catalogue",
            entry: fiche.id,
            version: fiche.version,
            install: differentiel.installId,
            member: membre.key,
            change: "joined_team",
            grants: accordesA.get(agentId) ?? [],
            rules: reglesDe(agentId),
          },
        })),
        ...[...journal].map(([agentId, note]) => {
          const membre = differentiel.membres.find(
            (m) => m.agentId === agentId,
          );
          return {
            eventType: "bot.updated" as const,
            targetType: "agent",
            targetId: agentId,
            actorUserId: par.id,
            payload: {
              bot: agentId,
              actor: par.email,
              ...contexte,
              member: membre?.key ?? null,
              ...(membre?.statut === "retire" ? { change: "left_team" } : {}),
              applied: note.appliquees,
              kept: note.gardees,
              grants: { added: note.accordes, removed: note.retires },
              rules: {
                revoked: revoquees.filter((id) =>
                  (parPlace.get(membre?.key ?? "")?.ruleIds ?? []).includes(id),
                ),
                created: ecrites
                  .filter((regle) => regle.botId === agentId)
                  .map(({ id }) => id),
              },
            },
          };
        }),
        // La même ligne qu'une correction faite dans Administration → Compétences, avec sa provenance.
        ...corrigees.map(({ slug, appliquees }) => ({
          eventType: "configuration.changed" as const,
          targetType: "skill",
          targetId: slug,
          actorUserId: par.id,
          payload: {
            actor: par.email,
            change: "skill_installed",
            skill: slug,
            ...contexte,
            applied: appliquees,
          },
        })),
      ],
    )(transaction, undefined);

    const toutes = partiesDe(differentiel);
    return {
      installId: differentiel.installId,
      entryId: fiche.id,
      depuis: differentiel.depuis,
      vers: differentiel.vers,
      collegues,
      ajoutes: ajouts.map(({ membre, agentId }) => ({
        agentId,
        key: membre.key,
        name: membre.name,
      })),
      appliquees: toutes.filter(appliquee).map(({ id }) => id),
      gardees: toutes
        .filter((partie) => partie.etat === "conflit" && !appliquee(partie))
        .map(({ id }) => id),
    };

    /**
     * Escouade (#901) : écrit dans une compétence les champs pris de la fiche, et eux seuls. La ligne
     * est verrouillée depuis le calcul. Une déclaration d'outils n'accorde rien.
     */
    async function corrigerCompetence(
      slug: string,
      prises: readonly PartieDuDifferentiel[],
    ) {
      const livree = fiche.skills.find((s) => s.slug === slug);
      if (!livree) return;
      const prise = (genre: GenreDePartie) =>
        prises.some((partie) => partie.genre === genre);
      const [corrigee] = await transaction
        .update(skillTable)
        .set({
          ...(prise("skillTitle") ? { title: livree.title } : {}),
          ...(prise("skillSummary") ? { summary: livree.summary } : {}),
          ...(prise("skillInstructions")
            ? { instructions: livree.instructions }
            : {}),
          updatedAt: now,
        })
        .where(eq(skillTable.slug, slug))
        .returning({ id: skillTable.id });
      if (!corrigee) throw new CatalogueRefus("catalogue.update_changed", 409);
      if (!prise("skillTools")) return;
      await transaction
        .delete(skillTools)
        .where(eq(skillTools.skillId, corrigee.id));
      if (livree.tools.length > 0)
        await transaction.insert(skillTools).values(
          [...new Set(livree.tools)].map((ref) => ({
            skillId: corrigee.id,
            ref,
            declaredBy: null,
          })),
        );
    }

    /**
     * Une compétence que la fiche ajoute et que ce déploiement n'a pas : écrite comme à
     * l'installation, une compétence du déploiement (`yours`). Une compétence qui existe déjà n'est
     * jamais réécrite ici : seul un choix explicite la corrige (`corrigerCompetence`).
     */
    async function ecrireCompetence(slug: string) {
      if (!lu.competencesAEcrire.has(slug)) return;
      const competence = fiche.skills.find((s) => s.slug === slug);
      if (!competence) return;
      const [ecrite] = await transaction
        .insert(skillTable)
        .values({
          id: competence.slug,
          ownerUserId: null,
          slug: competence.slug,
          title: competence.title,
          summary: competence.summary,
          instructions: competence.instructions,
          origin: "yours",
          installedBy: par.email,
        })
        .onConflictDoNothing()
        .returning({ id: skillTable.id });
      // Écrite entre l'affichage et maintenant par quelqu'un d'autre : rien n'est donné à sa place.
      if (!ecrite) throw new CatalogueRefus("catalogue.update_changed", 409);
      lu.competencesAEcrire.delete(slug);
      if (competence.tools.length > 0)
        await transaction.insert(skillTools).values(
          competence.tools.map((ref) => ({
            skillId: ecrite.id,
            ref,
            declaredBy: null,
          })),
        );
    }
  }
}
