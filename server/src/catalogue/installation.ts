// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#97, spec 02 §2 et §3) : installer une fiche du catalogue, et ce que l'écran Catalogue
 * en montre avant.
 *
 * UN GESTE D'ADMINISTRATEUR, SUR CE QU'IL A VU. L'écran montre, avant la confirmation, chaque
 * application, chaque outil accordé, chaque collègue que l'un peut solliciter et chaque règle
 * d'action ({@link planDInstallation}). La confirmation renvoie la version de la fiche et la liste des
 * droits montrés ; l'installation refait le plan dans sa transaction et refuse tout droit que
 * l'administrateur n'a pas vu ({@link CatalogueRefus}, `catalogue.grants_changed`). Une application
 * débranchée entre les deux donne moins, jamais plus.
 *
 * TOUT OU RIEN. Les collègues, leurs droits, leurs règles d'équipe et leur origine
 * (`catalogue_installs`) s'écrivent dans une seule transaction. Les règles passent par
 * `createTeamRules` du magasin des validations, qui prend cette transaction (`within`) et écrit une
 * seule ligne au registre pour toutes les règles de la fiche.
 *
 * UN IDENTIFIANT NEUF par collègue (`agent_<uuid>`), jamais celui de la fiche : pas de collision
 * possible avec un collègue du paquet de l'instance, et une fiche s'installe plusieurs fois. Ni
 * `packageId` ni droit marqué du paquet : la synchronisation du paquet au démarrage ne le touche pas.
 * Ses droits portent la marque du catalogue ({@link CATALOGUE_GRANT}) dans `granted_by`.
 *
 * UN COLLÈGUE DE L'INSTANCE. Visible de tous (`public`), sans propriétaire : seuls les
 * administrateurs le modifient ou le suppriment (`canManageAgent`). Ses règles valent pour toutes les
 * personnes, comme une règle posée à l'écran Validations.
 *
 * L'INSTALLATION NE FAIT QUE RESSERRER. Les règles écrites sont celles de la fiche, `ask` ou
 * `hand_off` seulement (`approvals/regles-de-fiche.ts`), revérifiées ici avant l'écriture
 * ({@link reglesQuiResserrent}) : une règle d'équipe qui autorise ferait passer sans carte une
 * écriture qu'une personne a demandé de valider. Chacune porte l'identifiant créé pour son collègue,
 * jamais un motif.
 *
 * UNE APPLICATION ABSENTE N'EST PAS UNE ERREUR (spec 02 §2) : la fiche s'installe sans ses outils,
 * et le plan dit lesquels manquent. Une application est branchée quand ce déploiement l'a ajoutée
 * (`mcp_servers`, à l'identifiant de son type) et qu'elle n'est pas fermée par sa configuration
 * (`closedEntryRefusal`) ; seuls les outils qu'elle annonce (`mcp_tools`) sont accordés.
 *
 * L'ÉDITION D'ÉQUIPE SEULEMENT. L'édition personnelle ne lit aucune règle d'équipe
 * (`teamRules` de `approvals/store.ts`) : les règles de la fiche n'y vaudraient rien, et le collègue
 * agirait sans elles. L'installation y est refusée.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { HANDOFF_GRANT } from "../agents/handoff";
import {
  COMPORTEMENTS_DE_FICHE,
  RegleDeFicheRefusee,
  regleDeFiche,
} from "../approvals/regles-de-fiche";
import type {
  ApprovalPolicyStore,
  ApprovalTransaction,
} from "../approvals/types";
import { createAuditStore } from "../audit";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  approvalTeamRules,
  mcpServers,
  mcpTools,
  pluginGrants,
  skills as skillTable,
  skillTools,
} from "../db/schema";
import { type CollegueLivre, catalogueInstalls } from "../db/schema/catalogue";
import { currentEdition } from "../edition";
import { catalogueEntry, closedEntryRefusal } from "../plugins/catalogue";
import { isAlwaysOn } from "../plugins/personal-defaults";
import { inscriptions } from "../trace-obligatoire";
import type { Catalogue, Fiche, FicheEcartee, MembreDeFiche } from "./fiches";

/**
 * La marque des droits qu'une installation du catalogue a donnés, dans `plugin_grants.granted_by`.
 * Toute autre valeur y est l'adresse de la personne qui a pressé le bouton, ou la marque du paquet
 * (`tenant-package`) : celle-ci ne peut se confondre avec aucune.
 */
export const CATALOGUE_GRANT = "catalogue";

/**
 * Les fiches livrées que l'écran ne montre pas, et pourquoi. La spec 02 lie l'entrée d'une fiche au
 * catalogue à ses cas d'évaluation (spec 06, #93) : tant qu'ils ne sont pas faits, les deux fiches de
 * Grist restent dans `catalogue/`, vérifiées par la suite de tests, mais ni montrées ni installables.
 * Une décision écrite ici, qu'on retire quand #93 est fait.
 */
export const FICHES_EN_ATTENTE: Readonly<Record<string, string>> =
  Object.freeze({
    "equipe-subventions": "#93",
    "suivi-subventions": "#93",
  });

/** Si l'écran montre cette fiche et la laisse installer. */
export function ficheProposee(id: string): boolean {
  return !Object.hasOwn(FICHES_EN_ATTENTE, id);
}

/**
 * Escouade (#98, spec 02 §4) : la version de la fiche qu'une mise à jour appliquerait à des collègues
 * installés depuis `entryId` à la version `version`, ou `null`. Seulement une fiche que l'écran
 * propose (`proposees`, ni en attente ni écartée), seulement une version plus récente, et seulement
 * si l'une de leurs places (`member_key`) y est encore : un spécialiste retiré de l'équipe, resté
 * installé sans équipe, n'a plus de mise à jour.
 */
export function ficheDeLaMiseAJour(
  proposees: readonly Fiche[],
  entryId: string,
  version: number,
  places: readonly string[],
): Fiche | null {
  const fiche = proposees.find(({ id }) => id === entryId);
  if (!fiche || fiche.version <= version) return null;
  return fiche.agents.some(({ key }) => places.includes(key)) ? fiche : null;
}

/** Une installation refusée, avec le code que l'écran dit dans sa langue. */
export class CatalogueRefus extends Error {
  constructor(
    readonly code:
      | "catalogue.entry_unknown"
      | "catalogue.team_edition_only"
      | "catalogue.entry_changed"
      | "catalogue.grants_changed"
      // Escouade (#98) : la mise à jour d'un collègue installé (`mise-a-jour.ts`).
      | "catalogue.update_unknown"
      | "catalogue.update_changed"
      | "catalogue.update_unconfirmed",
    readonly status: 404 | 409,
  ) {
    super(code);
    this.name = "CatalogueRefus";
  }
}

/** Un collègue du paquet de l'instance, tel que l'installation le compare. */
export type CollegueDuPaquet = { id: string; name: string; title: string };

/** Une application qu'un collègue de la fiche demande, et ce que l'installation en accordera. */
export type ApplicationDuPlan = {
  type: string;
  title: string;
  /** Ajoutée sur ce déploiement et ouverte par sa configuration. */
  branchee: boolean;
  /** Les outils accordés, `type/outil`. */
  accordes: string[];
  /** Les outils demandés et non accordés : application absente, ou outil qu'elle n'annonce pas. */
  manquants: string[];
};

export type MembreDuPlan = {
  key: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  applications: ApplicationDuPlan[];
  /** Les collègues de la fiche qu'il pourra solliciter (droits `bot`). */
  peutSolliciter: { key: string; name: string }[];
  /** Les compétences de la fiche qu'il reçoit ; `prise` : son nom est déjà pris, il ne la reçoit pas. */
  competences: { slug: string; title: string; prise: boolean }[];
  /** Ses règles d'action, écrites pour toutes les personnes. */
  regles: {
    toolRef: string;
    effect: string;
    scope: string;
    behaviour: string;
  }[];
  /** Les collègues du paquet de l'instance au rôle proche : même place, même nom ou même titre. */
  proches: { id: string; name: string }[];
};

export type PlanDInstallation = {
  entryId: string;
  version: number;
  membres: MembreDuPlan[];
  /**
   * Chaque droit que l'installation donnerait, une chaîne par droit : `<place> mcp <type/outil>`,
   * `<place> bot <place>`, `<place> skill <slug>`. L'écran les renvoie à la confirmation.
   */
  droits: string[];
};

/** Une fiche telle que l'écran Catalogue la montre. */
export type FicheALEcran = {
  id: string;
  version: number;
  description: Fiche["description"];
  propositions: { agent: string; title: string; message: string }[];
  propositionsEcartees: { agent: string; title: string; raison: string }[];
  applications: { type: string; title: string; branchee: boolean }[];
  plan: PlanDInstallation;
};

/** Un collègue installé depuis le catalogue, tel que l'écran le liste. */
export type CollegueInstalle = {
  agentId: string;
  name: string;
  avatarSeed: string;
  entryId: string;
  /** Le nom de la fiche, ou son identifiant si elle n'est plus au catalogue. */
  entryName: string;
  memberKey: string;
  version: number;
  installId: string;
  installedAt: string;
  /** Les règles d'équipe de l'installation encore en vigueur. */
  regles: number;
  /**
   * Escouade (#98) : la version plus récente de sa fiche que l'écran propose d'appliquer, ou `null`.
   * Jamais une version plus ancienne ou égale, ni celle d'une fiche écartée ou que l'écran tait.
   */
  miseAJour: { version: number } | null;
};

export type EcranCatalogue = {
  fiches: FicheALEcran[];
  ecartees: FicheEcartee[];
  installations: CollegueInstalle[];
};

/** Ce qu'une installation a écrit. */
export type InstallationFaite = {
  installId: string;
  entryId: string;
  version: number;
  collegues: { agentId: string; key: string; name: string; regles: string[] }[];
};

/** Lit la base : le pool, ou la transaction de l'installation. */
type Lecteur = Pick<Database, "select">;

/** Une chaîne de droit, telle que le plan la donne et que la confirmation la renvoie. */
function droit(key: string, kind: "mcp" | "bot" | "skill", ref: string) {
  return `${key} ${kind} ${ref}`;
}

function memeTexte(a: string, b: string) {
  return a.trim().toLocaleLowerCase("fr") === b.trim().toLocaleLowerCase("fr");
}

/**
 * Les règles de ce collègue, telles que l'installation les écrit : seulement `ask` et `hand_off`.
 * La fiche a déjà été lue par `reglesDeFiche`, qui refuse tout autre comportement ; une règle qui
 * passerait quand même (une fiche construite à la main, un changement du lecteur) arrête
 * l'installation au lieu d'être écrite.
 */
export function reglesQuiResserrent(membre: MembreDeFiche) {
  for (const regle of membre.actionRules)
    if (
      !(COMPORTEMENTS_DE_FICHE as readonly string[]).includes(regle.behaviour)
    )
      throw new Error(
        `Refused: the rule on ${regle.toolRef} for "${membre.name}" would widen what people approved (${String(regle.behaviour)}). A catalogue entry may only ask or hand off.`,
      );
  return membre.actionRules.map(({ toolRef, effect, scope, behaviour }) => ({
    toolRef,
    effect,
    scope,
    behaviour,
  }));
}

/**
 * La raison d'écarter à l'écran une fiche dont une règle élargirait, ou `null` si chacune resserre.
 * Le chargement (`reglesDeFiche`) refuse déjà une telle fiche ; une fiche qui passerait quand même
 * est écartée seule, avec la phrase du chargement, sans faire échouer l'écran entier ni s'installer.
 * Le contrôle est celui de l'installation ({@link reglesQuiResserrent}), règle par règle.
 */
export function raisonDEcarter(fiche: Fiche): string | null {
  const equipe = fiche.agents.length > 1;
  for (const membre of fiche.agents)
    for (const [rang, regle] of membre.actionRules.entries()) {
      try {
        reglesQuiResserrent({ ...membre, actionRules: [regle] });
      } catch {
        const lieu = equipe
          ? `la règle ${rang + 1} de « ${membre.name} »`
          : `la règle ${rang + 1}`;
        try {
          regleDeFiche(
            {
              tool_ref: regle.toolRef,
              effect: regle.effect,
              scope: regle.scope,
              behaviour: regle.behaviour,
            },
            lieu,
          );
        } catch (error) {
          if (error instanceof RegleDeFicheRefusee)
            return `Fiche écartée : ${error.raison}`;
        }
        return `Fiche écartée : ${lieu} élargirait ce que les personnes ont validé.`;
      }
    }
  return null;
}

/**
 * Ce que l'installation de cette fiche accorderait et écrirait, lu sur ce déploiement maintenant. Ne
 * lève pas pour une application absente : elle est dans le plan, non branchée, ses outils manquants.
 */
export async function planDInstallation(
  lecteur: Lecteur,
  fiche: Fiche,
  paquet: readonly CollegueDuPaquet[],
): Promise<PlanDInstallation> {
  const types = fiche.applications;
  const serveurs =
    types.length === 0
      ? []
      : await lecteur
          .select({ id: mcpServers.id, provenance: mcpServers.provenance })
          .from(mcpServers)
          .where(inArray(mcpServers.id, types));
  const outils =
    types.length === 0
      ? []
      : await lecteur
          .select({ serverId: mcpTools.serverId, name: mcpTools.name })
          .from(mcpTools)
          .where(inArray(mcpTools.serverId, types));
  const branchees = new Set(
    serveurs
      // Une application du catalogue, pas une application d'un courtier qui porterait le même nom.
      .filter(({ provenance }) => provenance === "first-party")
      .map(({ id }) => id)
      .filter((id) => closedEntryRefusal(catalogueEntry(id)) === null),
  );
  const annonces = new Set(
    outils.map(({ serverId, name }) => `${serverId}/${name}`),
  );
  const slugs = fiche.skills.map(({ slug }) => slug);
  const prises = new Set(
    slugs.length === 0
      ? []
      : (
          await lecteur
            .select({ slug: skillTable.slug })
            .from(skillTable)
            .where(inArray(skillTable.slug, slugs))
        ).map(({ slug }) => slug),
  );
  const nomDe = new Map(fiche.agents.map((agent) => [agent.key, agent.name]));
  const titreDe = new Map(
    fiche.skills.map((skill) => [skill.slug, skill.title]),
  );

  const membres: MembreDuPlan[] = fiche.agents.map((membre) => ({
    key: membre.key,
    name: membre.name,
    title: membre.title,
    roleDescription: membre.roleDescription,
    avatarSeed: membre.avatarSeed ?? fiche.description.avatarSeed,
    applications: membre.applications.map(({ type, tools }) => {
      const branchee = branchees.has(type);
      const refs = tools.map((tool) => `${type}/${tool}`);
      return {
        type,
        title: catalogueEntry(type)?.title ?? type,
        branchee,
        accordes: branchee ? refs.filter((ref) => annonces.has(ref)) : [],
        manquants: branchee ? refs.filter((ref) => !annonces.has(ref)) : refs,
      };
    }),
    peutSolliciter: membre.canAsk.map((key) => ({
      key,
      name: nomDe.get(key) ?? key,
    })),
    competences: membre.skills.map((slug) => ({
      slug,
      title: titreDe.get(slug) ?? slug,
      prise: prises.has(slug),
    })),
    regles: reglesQuiResserrent(membre),
    proches: paquet
      .filter(
        (collegue) =>
          collegue.id === membre.key ||
          memeTexte(collegue.name, membre.name) ||
          memeTexte(collegue.title, membre.title),
      )
      .map(({ id, name }) => ({ id, name })),
  }));

  return {
    entryId: fiche.id,
    version: fiche.version,
    membres,
    droits: membres.flatMap((membre) => [
      ...membre.applications.flatMap(({ accordes }) =>
        accordes.map((ref) => droit(membre.key, "mcp", ref)),
      ),
      ...membre.peutSolliciter.map(({ key }) => droit(membre.key, "bot", key)),
      ...membre.competences
        .filter(({ prise }) => !prise)
        .map(({ slug }) => droit(membre.key, "skill", slug)),
    ]),
  };
}

/** Le collègue tel que la fiche le livre, découpé en parties (`catalogue_installs.shipped`). */
export function collegueLivre(
  fiche: Fiche,
  membre: MembreDeFiche,
): CollegueLivre {
  return {
    name: membre.name,
    title: membre.title,
    roleDescription: membre.roleDescription,
    avatarSeed: membre.avatarSeed ?? fiche.description.avatarSeed,
    systemPrompt: membre.systemPrompt,
    skills: [...membre.skills],
    skillContents: Object.fromEntries(
      fiche.skills
        .filter(({ slug }) => membre.skills.includes(slug))
        .map(({ slug, title, summary, instructions, tools }) => [
          slug,
          { title, summary, instructions, tools: [...tools] },
        ]),
    ),
    tools: membre.applications.flatMap(({ type, tools }) =>
      tools.map((tool) => `${type}/${tool}`),
    ),
    actionRules: membre.actionRules.map(
      ({ toolRef, effect, scope, behaviour }) => ({
        toolRef,
        effect,
        scope,
        behaviour,
      }),
    ),
    canAsk: [...membre.canAsk],
  };
}

/**
 * Écrit le collègue `membre` de la fiche sous l'identifiant neuf `agentId` : visible de toutes les
 * personnes, sans propriétaire. Le même pour l'installation et pour un collègue que la mise à jour
 * ajoute (#900).
 */
export async function creerCollegueDeFiche(
  transaction: ApprovalTransaction,
  fiche: Fiche,
  membre: MembreDeFiche,
  agentId: string,
) {
  await transaction.insert(agents).values({
    id: agentId,
    name: membre.name,
    type: "built_in",
    configuration: { systemPrompt: membre.systemPrompt },
  });
  await transaction.insert(agentProfiles).values({
    agentId,
    ownerUserId: null,
    title: membre.title,
    roleDescription: membre.roleDescription,
    avatarSeed: collegueLivre(fiche, membre).avatarSeed,
    visibility: "public",
  });
}

export type CatalogueDeps = {
  database: Database;
  /** Le catalogue lu au démarrage (`chargerCatalogue`). */
  catalogue: Catalogue;
  /** Les collègues du paquet de l'instance, pour signaler un rôle proche. */
  paquet: readonly CollegueDuPaquet[];
  /** Le magasin des validations : ses règles d'équipe, écrites dans la transaction de l'installation. */
  reglesDEquipe: Required<Pick<ApprovalPolicyStore, "createTeamRules">>;
};

/** L'acteur qui installe : son identifiant (`users.id`) et son adresse, pour le registre. */
export type Installateur = { id: string; email: string };

export function createCatalogueService(deps: CatalogueDeps) {
  const { database, catalogue, paquet, reglesDEquipe } = deps;
  const proposees = () =>
    catalogue.fiches.filter(
      (fiche) => ficheProposee(fiche.id) && raisonDEcarter(fiche) === null,
    );
  // Une fiche lue sans faute dont une règle élargirait : écartée seule, à l'écran, avec sa raison.
  const ecarteesALInstallation = (): FicheEcartee[] =>
    catalogue.fiches
      .filter((fiche) => ficheProposee(fiche.id))
      .flatMap((fiche) => {
        const raison = raisonDEcarter(fiche);
        return raison === null
          ? []
          : [{ file: fiche.file, id: fiche.id, raison }];
      });

  async function installations(): Promise<CollegueInstalle[]> {
    const lignes = await database
      .select({
        agentId: catalogueInstalls.agentId,
        name: agents.name,
        avatarSeed: agentProfiles.avatarSeed,
        entryId: catalogueInstalls.entryId,
        memberKey: catalogueInstalls.memberKey,
        version: catalogueInstalls.version,
        installId: catalogueInstalls.installId,
        installedAt: catalogueInstalls.installedAt,
        ruleIds: catalogueInstalls.ruleIds,
      })
      .from(catalogueInstalls)
      .innerJoin(agents, eq(agents.id, catalogueInstalls.agentId))
      .innerJoin(
        agentProfiles,
        eq(agentProfiles.agentId, catalogueInstalls.agentId),
      )
      .where(isNull(agentProfiles.deletedAt))
      .orderBy(asc(catalogueInstalls.installedAt), asc(agents.name));
    const nomDeFiche = new Map(
      catalogue.fiches.map((fiche) => [fiche.id, fiche.description.name]),
    );
    const regles = await enVigueur(lignes.flatMap(({ ruleIds }) => ruleIds));
    return lignes.map(({ ruleIds, installedAt, ...ligne }) => {
      const nouvelle = ficheDeLaMiseAJour(
        proposees(),
        ligne.entryId,
        ligne.version,
        [ligne.memberKey],
      );
      return {
        ...ligne,
        entryName: nomDeFiche.get(ligne.entryId) ?? ligne.entryId,
        installedAt: installedAt.toISOString(),
        regles: ruleIds.filter((id) => regles.has(id)).length,
        miseAJour: nouvelle ? { version: nouvelle.version } : null,
      };
    });
  }

  async function enVigueur(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await database
      .select({ id: approvalTeamRules.id })
      .from(approvalTeamRules)
      .where(
        and(
          inArray(approvalTeamRules.id, ids),
          isNull(approvalTeamRules.revokedAt),
        ),
      );
    return new Set(rows.map(({ id }) => id));
  }

  return {
    /** Ce que l'écran Catalogue montre : les fiches proposées, les écartées, les installés. */
    async ecran(): Promise<EcranCatalogue> {
      const fiches = await Promise.all(
        proposees().map(async (fiche): Promise<FicheALEcran> => {
          const plan = await planDInstallation(database, fiche, paquet);
          const parType = new Map(
            plan.membres.flatMap(({ applications }) =>
              applications.map(({ type, title, branchee }) => [
                type,
                { type, title, branchee },
              ]),
            ),
          );
          const nomDe = new Map(
            fiche.agents.map((agent) => [agent.key, agent.name]),
          );
          return {
            id: fiche.id,
            version: fiche.version,
            description: fiche.description,
            propositions: fiche.agents.flatMap((agent) =>
              agent.starterSuggestions.map(({ title, message }) => ({
                agent: agent.name,
                title,
                message,
              })),
            ),
            propositionsEcartees: fiche.propositionsEcartees.map(
              ({ agent, title, raison }) => ({
                agent: nomDe.get(agent) ?? agent,
                title,
                raison,
              }),
            ),
            applications: fiche.applications.flatMap((type) => {
              const application = parType.get(type);
              return application ? [application] : [];
            }),
            plan,
          };
        }),
      );
      return {
        fiches,
        // Une fiche écartée est montrée avec sa raison, sauf une fiche en attente de ses cas.
        ecartees: [
          ...catalogue.ecartees.filter(
            ({ id }) => id === null || ficheProposee(id),
          ),
          ...ecarteesALInstallation(),
        ],
        installations: await installations(),
      };
    },

    installations,

    /**
     * Escouade (#98) : les fiches que l'écran propose, celles que la mise à jour lit aussi
     * (`mise-a-jour.ts`) : ni une fiche que l'écran tait, ni une fiche dont une règle élargirait.
     */
    proposees,

    /**
     * Installe la fiche `id` au nom de `par`, si la confirmation porte sa version et couvre chaque
     * droit qu'elle donnerait. Lève {@link CatalogueRefus} sinon, sans rien écrire.
     */
    async installer(
      id: string,
      par: Installateur,
      confirmation: { version: number; droits: readonly string[] },
    ): Promise<InstallationFaite> {
      if (currentEdition() === "personal")
        throw new CatalogueRefus("catalogue.team_edition_only", 409);
      const fiche = proposees().find((candidate) => candidate.id === id);
      if (!fiche) throw new CatalogueRefus("catalogue.entry_unknown", 404);
      if (confirmation.version !== fiche.version)
        throw new CatalogueRefus("catalogue.entry_changed", 409);
      return database.transaction((transaction) =>
        installerDans(transaction, fiche, par, confirmation.droits),
      );
    },
  };

  async function installerDans(
    transaction: ApprovalTransaction,
    fiche: Fiche,
    par: Installateur,
    confirmes: readonly string[],
  ): Promise<InstallationFaite> {
    const plan = await planDInstallation(transaction, fiche, paquet);
    const vus = new Set(confirmes);
    if (plan.droits.some((d) => !vus.has(d)))
      throw new CatalogueRefus("catalogue.grants_changed", 409);

    const installId = randomUUID();
    const idDe = new Map(
      fiche.agents.map((membre) => [membre.key, `agent_${randomUUID()}`]),
    );
    const id = (key: string) => {
      const found = idDe.get(key);
      if (!found) throw new Error(`No id was made for "${key}".`);
      return found;
    };
    const now = new Date();

    for (const membre of fiche.agents)
      await creerCollegueDeFiche(transaction, fiche, membre, id(membre.key));

    /*
     * Les compétences de la fiche, comme celles du paquet : des compétences du déploiement, qu'un
     * nom déjà pris ne remplace jamais. Celle dont le nom est pris n'est ni écrite ni accordée ; le
     * plan l'a montrée ainsi.
     *
     * `origin` vaut `yours`, celle d'une compétence écrite ici par un administrateur, jamais
     * `catalogue` : la synchronisation du paquet au démarrage réécrit une compétence `catalogue` qui
     * porte le nom d'une des siennes (`tenant-package.ts`), et remplacerait les consignes que
     * l'administrateur a vues par d'autres. Écrite `yours`, elle garde son nom, et le paquet laisse
     * la sienne de côté, comme devant une compétence écrite par une personne.
     */
    const ecrites = new Set<string>();
    for (const competence of fiche.skills) {
      const voulue = plan.membres.some((membre) =>
        membre.competences.some(
          ({ slug, prise }) => slug === competence.slug && !prise,
        ),
      );
      if (!voulue) continue;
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
      if (!ecrite) continue;
      ecrites.add(competence.slug);
      if (competence.tools.length > 0)
        await transaction.insert(skillTools).values(
          competence.tools.map((ref) => ({
            skillId: ecrite.id,
            ref,
            declaredBy: null,
          })),
        );
    }

    const droits = plan.membres.flatMap((membre) => [
      ...membre.applications.flatMap(({ accordes }) =>
        accordes
          // Les Routines sont données à chaque collègue IA par le serveur lui-même.
          .filter((ref) => !isAlwaysOn(ref))
          .map((ref) => ({ kind: "mcp", ref, agentId: id(membre.key) })),
      ),
      ...membre.peutSolliciter.map(({ key }) => ({
        kind: HANDOFF_GRANT,
        ref: id(key),
        agentId: id(membre.key),
      })),
      ...membre.competences
        .filter(({ slug }) => ecrites.has(slug))
        .map(({ slug }) => ({
          kind: "skill",
          ref: slug,
          agentId: id(membre.key),
        })),
    ]);
    if (droits.length > 0)
      await transaction.insert(pluginGrants).values(
        droits.map((grant) => ({
          ...grant,
          grantedBy: CATALOGUE_GRANT,
          grantedAs: "admin" as const,
        })),
      );

    // Les règles de la fiche, ensemble, avec une ligne au registre, dans cette transaction.
    const aEcrire = plan.membres.flatMap((membre) =>
      membre.regles.map((regle) => ({
        botId: id(membre.key),
        toolRef: regle.toolRef,
        effect: regle.effect,
        scope: regle.scope,
        behaviour: regle.behaviour as "ask" | "hand_off",
      })),
    );
    const regles =
      aEcrire.length === 0
        ? []
        : await reglesDEquipe.createTeamRules(
            par.id,
            aEcrire,
            undefined,
            transaction,
          );
    const reglesDe = (agentId: string) =>
      regles.filter((regle) => regle.botId === agentId).map(({ id }) => id);

    await transaction.insert(catalogueInstalls).values(
      fiche.agents.map((membre) => ({
        agentId: id(membre.key),
        installId,
        entryId: fiche.id,
        memberKey: membre.key,
        version: fiche.version,
        shipped: collegueLivre(fiche, membre),
        ruleIds: reglesDe(id(membre.key)),
        installedBy: par.id,
        installedAt: now,
        updatedAt: now,
      })),
    );

    /*
     * Escouade (#909, septième lot) : les lignes en dernier, sur la transaction de l'installation,
     * comme avant ; un refus du registre la défait toute. Il se lève maintenant en
     * `TraceRefuseeError`, que la route rend en 503 `audit.write_failed` au lieu de 500.
     */
    await inscriptions(
      createAuditStore(transaction as unknown as Database),
      () =>
        fiche.agents.map((membre) => {
          const agentId = id(membre.key);
          return {
            eventType: "bot.created",
            targetType: "agent",
            targetId: agentId,
            actorUserId: par.id,
            payload: {
              bot: agentId,
              actor: par.email,
              via: "catalogue",
              entry: fiche.id,
              version: fiche.version,
              install: installId,
              member: membre.key,
              grants: droits
                .filter((grant) => grant.agentId === agentId)
                .map(({ kind, ref }) => `${kind}:${ref}`),
              rules: reglesDe(agentId),
            },
          };
        }),
    )(transaction, undefined);

    return {
      installId,
      entryId: fiche.id,
      version: fiche.version,
      collegues: fiche.agents.map((membre) => ({
        agentId: id(membre.key),
        key: membre.key,
        name: membre.name,
        regles: reglesDe(id(membre.key)),
      })),
    };
  }
}

export type CatalogueService = ReturnType<typeof createCatalogueService>;
