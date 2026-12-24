// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#84, spec 03 §2 et §3) : ce que l'accueil montre à une personne. L'étape « Vos collègues
 * IA », le collègue que vise son bouton, et les propositions de première tâche de la conversation de
 * départ. Le serveur calcule la liste ; le navigateur ne filtre rien.
 *
 * Deux filtres, à deux moments :
 * - AU CHARGEMENT DU PAQUET (`propositionsRelues`) : une proposition dont un outil n'est pas dans la
 *   liste de lecture relue de son application (`reviewedRead` sur les listes du catalogue) est
 *   écartée, et le journal le dit. Le serveur démarre quand même. Un outil intégré, sans entrée au
 *   catalogue, ne passe pas.
 * - POUR CHAQUE PERSONNE (`createAccueil`) : une proposition n'est retenue que si chacun de ses outils
 *   est accordé au collègue qui le lit, annoncé par son application, toujours une lecture relue,
 *   et utilisable par la personne : l'application est ouverte sur ce déploiement, connectée par la
 *   personne quand elle demande son propre compte, munie de l'accès de la personne au coffre pour la
 *   messagerie et l'agenda (#1902), et sinon de la clé du déploiement (pour Grist, sa configuration).
 *   Une proposition sans outil est toujours retenue.
 *
 * Lu sans rien écrire : ni `listForAgent` ni `grantedTools`, qui sèment des droits dans l'édition
 * personnelle. Les installations du catalogue ne donnent aucun droit en consultant l'accueil.
 */
import { BUILT_IN_STARTERS } from "@openbot/shared/starter-tour";
import {
  catalogueEntry,
  closedEntryRefusal,
  reviewedRead,
} from "../plugins/catalogue";
import type { StarterSuggestion } from "../tenant-package";
import type { InstalleAccueil } from "./catalogue";

/** Une proposition telle que la personne la voit : son collègue, son titre, son message. */
export type PropositionMontree = {
  agentId: string;
  title: string;
  message: string;
};

/** Un collègue de l'étape « Vos collègues IA ». */
export type CollegueAccueil = {
  id: string;
  name: string;
  roleDescription: string;
  avatarSeed: string;
  catalogue?: true;
  rangCatalogue?: number;
};

export type Accueil = {
  /** Le paquet dans son ordre, puis les installations visibles les plus récentes d'abord. */
  collegues: CollegueAccueil[];
  /** Le collègue qu'ouvre le bouton de « Vos collègues IA » : le premier, dans l'ordre du paquet. */
  cible: string | null;
  /** Trois au plus, dans l'ordre du §3 ; sinon les trois tâches générales, adressées à `cible`. */
  propositions: PropositionMontree[];
  /**
   * Toutes les propositions retenues, collègue par collègue dans l'ordre de `collegues` : une fois la
   * conversation de départ retenue, elle montre celles de son collègue (spec 03 §3), même celles que
   * les trois montrées laissaient de côté.
   */
  retenues: PropositionMontree[];
  /** Aucune proposition retenue : `propositions` sont les tâches générales. */
  generales: boolean;
  /**
   * Les collègues dont la première conversation seule devient la conversation de départ : ceux qui
   * portent une proposition retenue, ou, sans proposition retenue, le collègue du bouton. Sans
   * paquet, les deux collègues intégrés de départ y gardent leur place (`BUILT_IN_STARTERS`).
   */
  depart: string[];
};

/** Trois au plus (spec 03 §3). */
const MONTREES = 3;

/**
 * Les trois tâches générales, sans application, quand aucune proposition n'est retenue (spec 03,
 * question ouverte 1 : un texte collé par la personne, à reformuler, ou dont extraire les dates).
 *
 * Escouade (#576) : la première est la synthèse d'un document que la personne joint (un PDF ou un
 * fichier texte, lu page par page sur le serveur), ou dont elle colle le texte. Chaque chiffre, date
 * ou nom y porte sa page, et ce qui n'en a pas est marqué « à vérifier » : la règle du guide,
 * « Faire la synthèse d'un document ».
 */
export const TACHES_GENERALES: readonly Omit<PropositionMontree, "agentId">[] =
  [
    {
      title: "Faire la synthèse d'un document",
      message:
        "Je vais joindre un document à mon prochain message (un PDF ou un fichier texte), ou en coller le texte. Faites-en une synthèse en dix lignes au plus. Après chaque chiffre, date ou nom, indiquez entre parenthèses la page d'où il vient, par exemple (p. 4), ou le passage si le texte n'a pas de pages. Ce que vous ne retrouvez pas dans le document, marquez-le « à vérifier ».",
    },
    {
      title: "Reformuler un courrier",
      message:
        "Je vais coller un texte dans mon prochain message. Reformulez-le dans un registre administratif clair et courtois, sans en changer le sens.",
    },
    {
      title: "Extraire les dates d'un texte",
      message:
        "Je vais coller un texte dans mon prochain message. Relevez-en chaque date et chaque échéance dans un tableau : la date, ce qui est attendu, et qui est concerné.",
    },
  ];

/** `serveur/outil`, coupé à la première barre : le serveur est la clé du catalogue. */
function parts(ref: string): { server: string; tool: string } {
  const slash = ref.indexOf("/");
  return { server: ref.slice(0, slash), tool: ref.slice(slash + 1) };
}

/** L'outil figure dans la liste de lecture relue de son application, et pas dans sa liste d'écriture. */
export function lectureRelue(ref: string): boolean {
  const { server, tool } = parts(ref);
  if (!server || !tool) return false;
  return reviewedRead(catalogueEntry(server), tool, { destructive: false });
}

/** Une proposition écartée au chargement : l'outil qui l'écarte, et la phrase qui le dit. */
export type PropositionEcartee = {
  title: string;
  tool: string;
  raison: string;
};

/**
 * Les propositions dont chaque outil est une lecture relue, et les autres avec leur raison, dans la
 * phrase de la spec. Escouade (#96) : la fiche du catalogue garde la raison pour l'écran Catalogue.
 */
export function trierPropositions(propositions: readonly StarterSuggestion[]): {
  retenues: StarterSuggestion[];
  ecartees: PropositionEcartee[];
} {
  const retenues: StarterSuggestion[] = [];
  const ecartees: PropositionEcartee[] = [];
  for (const proposition of propositions) {
    const horsLecture = proposition.tools.find((ref) => !lectureRelue(ref));
    if (horsLecture === undefined) retenues.push(proposition);
    else
      ecartees.push({
        title: proposition.title,
        tool: horsLecture,
        raison: `Proposition “${proposition.title}” écartée : elle demande ${horsLecture}, qui n'est pas une lecture relue.`,
      });
  }
  return { retenues, ecartees };
}

/**
 * Au chargement du paquet : les propositions de ce collègue dont chaque outil est une lecture relue.
 * Les autres sont écartées, chacune dite au journal, dans la phrase de la spec.
 */
export function propositionsRelues(
  agentId: string,
  propositions: readonly StarterSuggestion[],
  journal: (line: string) => void = console.warn,
): StarterSuggestion[] {
  const { retenues, ecartees } = trierPropositions(propositions);
  for (const ecartee of ecartees)
    journal(
      JSON.stringify({
        type: "starter-suggestion-skipped",
        agentId,
        title: ecartee.title,
        tool: ecartee.tool,
        reason: ecartee.raison,
      }),
    );
  return retenues;
}

/** Une application telle que `listServers` la rend, pour ce que l'accueil en lit. */
export type ServeurAccueil = {
  id: string;
  hasCredential: boolean;
  ownCredential: boolean;
  tools: readonly { ref: string; reviewedRead: boolean; grantedTo: string[] }[];
};

/** Un collègue que la personne voit, tel que le magasin des profils le rend. */
export type ProfilAccueil = {
  id: string;
  name: string;
  roleDescription: string;
  avatarSeed: string;
  systemOwned: boolean;
  catalogue?: { entryId: string };
  rangCatalogue?: number;
};

export type AccueilDeps = {
  /** Les collègues du paquet, dans son ordre, avec leurs propositions déjà filtrées au chargement. */
  paquet: readonly {
    id: string;
    starterSuggestions?: readonly StarterSuggestion[];
  }[];
  /** Lecture des seuls profils visibles issus du catalogue, dans l’édition d’équipe. */
  catalogue?: (actorId: string, ids: string[]) => Promise<InstalleAccueil[]>;
  /** En mode services, l’organisation Grist ou le périmètre de la source. */
  sourceOuverte?: (
    actorId: string,
    serverId: string,
    toolName: string,
  ) => Promise<boolean>;
  /** Les collègues que cette personne voit. */
  collegues: (actor: {
    id: string;
    role: "admin" | "user";
  }) => Promise<readonly ProfilAccueil[]>;
  /** Les applications du déploiement, leurs outils et leurs droits (`listServers`). */
  serveurs: () => Promise<readonly ServeurAccueil[]>;
  /** Les applications que la personne a connectées avec son propre compte. */
  connexions: (userId: string) => Promise<ReadonlySet<string>>;
  /** L'accès de cette personne à cette application est au coffre, non retiré (`person-vault`). */
  accesAuCoffre: (userId: string, serverId: string) => Promise<boolean>;
  /** L'application est ouverte sur ce déploiement. Par défaut, `closedEntryRefusal` de son entrée. */
  ouverte?: (serverId: string) => boolean;
};

/**
 * Escouade (#1902) : l'accès de la personne à une application `person-vault` est-il au coffre ? Il y
 * est rangé sous la clé de l'application et l'identifiant de la personne (`messagerie-coffre.ts`,
 * `agenda-coffre.ts`). Seule l'existence d'une ligne non révoquée est lue ; rien n'est déchiffré.
 */
export function accesAuCoffreDans(coffre: {
  findLiveByKey: (cle: {
    kind: "mcp_user_token";
    provider: string;
    keyId: string;
  }) => Promise<{ id: string } | null>;
}): AccueilDeps["accesAuCoffre"] {
  return async (userId, serverId) =>
    (await coffre.findLiveByKey({
      kind: "mcp_user_token",
      provider: serverId,
      keyId: userId,
    })) !== null;
}

export function createAccueil(deps: AccueilDeps) {
  const ouverte =
    deps.ouverte ??
    ((serverId: string) =>
      closedEntryRefusal(catalogueEntry(serverId)) === null);

  /**
   * Le catalogue complète les collègues du paquet (ou les intégrés en son absence)
   * sans changer la cible de départ (spec 16, question 12).
   */
  async function colleguesDe(actor: { id: string; role: "admin" | "user" }) {
    const visibles = await deps.collegues(actor);
    const parId = new Map(visibles.map((profil) => [profil.id, profil]));
    const duPaquet = deps.paquet.flatMap((agent) => {
      const profil = parId.get(agent.id);
      return profil ? [profil] : [];
    });
    // Sans paquet (ou sans collègue du paquet visible), les collègues intégrés.
    const base =
      duPaquet.length > 0
        ? duPaquet
        : visibles.filter((profil) => profil.systemOwned);
    const installes =
      (await deps.catalogue?.(
        actor.id,
        visibles.filter((p) => p.catalogue).map((p) => p.id),
      )) ?? [];
    const catalogue = new Map(installes.map((c) => [c.id, c]));
    const montres = [
      ...base,
      ...installes.flatMap(({ id }) => parId.get(id) ?? []),
    ];
    return {
      catalogue,
      collegues: montres.map(
        (profil): CollegueAccueil => ({
          id: profil.id,
          name: profil.name,
          roleDescription: profil.roleDescription,
          avatarSeed: profil.avatarSeed,
          ...(catalogue.has(profil.id) ? { catalogue: true } : {}),
          ...(profil.rangCatalogue !== undefined
            ? { rangCatalogue: profil.rangCatalogue }
            : {}),
        }),
      ),
      sansPaquet: duPaquet.length === 0,
    };
  }

  return {
    async pour(actor: {
      id: string;
      role: "admin" | "user";
    }): Promise<Accueil> {
      const [{ collegues, sansPaquet, catalogue }, serveurs, connectees] =
        await Promise.all([
          colleguesDe(actor),
          deps.serveurs(),
          deps.connexions(actor.id),
        ]);
      const outils = new Map<
        string,
        {
          reviewedRead: boolean;
          grantedTo: readonly string[];
          utilisable: boolean;
        }
      >();
      for (const serveur of serveurs) {
        /*
         * Le compte qu'un appel prendra, lu comme `unavailableReason` (`plugins/app-access.ts`).
         * Celui de la personne : connecté par elle. Une clé du déploiement en base : posée
         * (`hasCredential`). Une clé dans la configuration du serveur (`deployment-config`, Grist) :
         * jamais en base, et `listServers` la dit absente ; elle est là quand l'application est
         * ouverte, sa configuration posée et valide. Aucune clé à poser (`none`, `builtin`) : rien
         * à attendre. L'accès de chaque personne au coffre (`person-vault`, la messagerie et
         * l'agenda, #1902) : ni connecté par elle ni clé du déploiement, donc demandé au coffre pour
         * cette seule personne.
         */
        const sorte = catalogueEntry(serveur.id)?.auth.kind;
        const cle = async () =>
          sorte === "person-vault"
            ? deps.accesAuCoffre(actor.id, serveur.id)
            : sorte === "deployment-config" ||
              sorte === "none" ||
              sorte === "builtin" ||
              serveur.hasCredential;
        const utilisable =
          ouverte(serveur.id) &&
          (serveur.ownCredential ? connectees.has(serveur.id) : await cle());
        for (const tool of serveur.tools)
          outils.set(tool.ref, {
            reviewedRead: tool.reviewedRead,
            grantedTo: tool.grantedTo,
            utilisable,
          });
      }
      const suggestions = new Map(
        deps.paquet.map((agent) => [agent.id, agent.starterSuggestions ?? []]),
      );
      const sources = new Map<string, Promise<boolean>>();
      // Une source n'est interrogée qu'après le contrôle de lecture et du droit.
      // Le résultat est partagé entre propositions pour cette seule requête.
      const utilisable = async (ref: string, lecteur: string | undefined) => {
        const outil = outils.get(ref);
        if (
          !lecteur ||
          !outil?.utilisable ||
          !outil.reviewedRead ||
          !lectureRelue(ref) ||
          !outil.grantedTo.includes(lecteur)
        )
          return false;
        if (!deps.sourceOuverte) return true;
        const { server, tool } = parts(ref);
        const acces =
          sources.get(ref) ??
          deps.sourceOuverte(actor.id, server, tool).catch(() => false);
        sources.set(ref, acces);
        return acces;
      };
      const retenues = await Promise.all(
        collegues.map(async ({ id: agentId, name }) => {
          const installe = catalogue.get(agentId);
          const candidates =
            installe?.propositions ?? suggestions.get(agentId) ?? [];
          const propositions: StarterSuggestion[] = [];
          for (const proposition of candidates) {
            const lectures = await Promise.all(
              proposition.tools.map((ref) =>
                utilisable(
                  ref,
                  installe ? installe.lecteurs.get(ref) : agentId,
                ),
              ),
            );
            if (lectures.every(Boolean)) propositions.push(proposition);
          }
          return { agentId, name, propositions };
        }),
      );
      const cible = collegues[0]?.id ?? null;
      // Cible inchangée, puis les installés, puis la suite du paquet. Ne
      // pas répéter à l'accueil une tâche homonyme de la fiche et du paquet.
      const priorite = (id: string) =>
        id === cible ? 0 : catalogue.has(id) ? 1 : 2;
      const ordre = [...retenues].sort(
        (a, b) => priorite(a.agentId) - priorite(b.agentId),
      );
      const propositions: PropositionMontree[] = [];
      const vues = new Map<string, boolean>();
      for (
        let rang = 0;
        rang < MONTREES && propositions.length < MONTREES;
        rang++
      ) {
        for (const { agentId, name, propositions: liste } of ordre) {
          const proposition = liste[rang];
          if (!proposition) continue;
          const cle = JSON.stringify([name, proposition.title]);
          const installe = catalogue.has(agentId);
          if (vues.has(cle) && (installe || vues.get(cle))) continue;
          vues.set(cle, installe);
          propositions.push({
            agentId,
            title: proposition.title,
            message: proposition.message,
          });
          if (propositions.length === MONTREES) break;
        }
      }
      // Sans paquet, les deux collègues intégrés de départ gardent leur place (spec 03 §3).
      const avecIntegres = (ids: string[]) =>
        sansPaquet ? [...new Set([...ids, ...BUILT_IN_STARTERS])] : ids;
      if (propositions.length > 0)
        return {
          collegues,
          cible,
          propositions,
          retenues: retenues.flatMap(({ agentId, propositions: liste }) =>
            liste.map(({ title, message }) => ({ agentId, title, message })),
          ),
          generales: false,
          depart: avecIntegres(
            retenues
              .filter((collegue) => collegue.propositions.length > 0)
              .map((collegue) => collegue.agentId),
          ),
        };
      const generales = cible
        ? TACHES_GENERALES.map((tache) => ({ agentId: cible, ...tache }))
        : [];
      return {
        collegues,
        cible,
        propositions: generales,
        retenues: generales,
        generales: true,
        depart: avecIntegres(cible ? [cible] : []),
      };
    },
  };
}

export type AccueilService = ReturnType<typeof createAccueil>;

/**
 * Les collègues dont la première conversation seule devient la conversation de départ de cette
 * personne, au moment où elle crée une conversation (`createChannelRoutes`). Rien une fois qu'elle en
 * a une : l'accueil n'est alors pas recalculé à chaque nouvelle conversation.
 */
export function departPour(
  accueil: AccueilService,
  preferences: {
    read: (userId: string) => Promise<{ starterTourChannelId?: string }>;
  },
) {
  return async (actor: {
    id: string;
    role: "admin" | "user";
  }): Promise<readonly string[]> =>
    (await preferences.read(actor.id)).starterTourChannelId
      ? []
      : (await accueil.pour(actor)).depart;
}
