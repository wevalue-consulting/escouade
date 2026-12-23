// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type PersonError,
  type PersonMessageCode,
  personError,
} from "@openbot/shared/person-messages";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { Database } from "../db/client";
import {
  type AlertePartage,
  apprentissageAnalyses,
  apprentissagePartages,
  apprentissagePropositions,
  apprentissageReglages,
  type IssueAnalyse,
  type StatutPartage,
} from "../db/schema/apprentissage";
import { agents, channelThreads, users } from "../db/schema/core";
import { agentProfiles } from "../db/schema/coworker";
import { pluginGrants, skills, skillTools } from "../db/schema/plugins";
import { colleguesQuiServent } from "../plugins/competence-service";
import {
  type ApprentissageConfig,
  MESSAGES_PERSONNE_MIN,
  NOUVEAUX_MESSAGES_MIN,
} from "./config";
import type { Proposee } from "./modele";
import { relire } from "./relecture";
import {
  commandeDepuis,
  commandesCandidates,
  empreinte,
  FORME_COMMANDE,
} from "./texte";

/**
 * Tout ce que l'apprentissage lit et écrit dans la base. Conception :
 * `docs/souverainete/apprentissage.md`.
 *
 * DEUX RÈGLES TIENNENT ICI, ET NULLE PART AILLEURS.
 *
 * 1. Jamais les conversations d'autrui. Une conversation n'est lue que pour la personne qui la
 *    possède (`local_threads.owner_id`), dans une conversation privée dont elle est le seul membre.
 *    Les propositions ne sont lues et décidées que pour la personne de la session : chaque requête
 *    porte `user_id = <personne>`, jamais un identifiant venu d'un paramètre.
 * 2. Jamais de partage sans un admin. La seule écriture qui rend une compétence apprise commune
 *    (`skills.owner_user_id = NULL`) est `validerPartage`, que seule la route admin appelle. Une
 *    demande n'écrit que dans `apprentissage_partages`.
 */

/** Jours de conservation du texte d'une proposition décidée, et de vie d'une proposition en attente. */
const JOURS_TEXTE = 30;

export type ConversationPrete = {
  threadId: string;
  userId: string;
  /** Messages de rôle `user` dans la conversation : l'état analysé. */
  messagesPersonne: number;
};

export type ConversationChargee = ConversationPrete & {
  messages: unknown[];
};

export type Reglage = { actif: boolean; actifDepuis: string | null };

export type PropositionVue = {
  id: string;
  titre: string;
  resume: string;
  consignes: string;
  commande: string | null;
  statut: string;
  /** La conversation d'origine, pour la personne seule. Nulle si elle a été supprimée. */
  conversation: { channelId: string } | null;
  createdAt: string;
  decidedAt: string | null;
};

export type TexteCompetence = {
  titre: string;
  resume: string;
  consignes: string;
};

export type DemandeVue = TexteCompetence & {
  id: string;
  skillSlug: string;
  alertes: AlertePartage[];
  statut: StatutPartage;
  motif: string | null;
  createdAt: string;
  decidedAt: string | null;
};

/** Ce que voit l'admin d'une demande : le texte figé, les alertes, qui et quand. Pas de provenance. */
export type DemandeAdmin = DemandeVue & {
  demandeur: { id: string; nom: string | null; email: string } | null;
};

export type Consommation = {
  jour: { analyses: number; entree: number; caches: number; sortie: number };
  mois: { analyses: number; entree: number; caches: number; sortie: number };
  plafonds: { parPersonne: number; parInstance: number };
  propositions: { faites: number; acceptees: number };
  demandesEnAttente: number;
};

/** Une compétence telle qu'un run la lit (`plugins/selection.ts`, `SelectableSkill`). */
export type CompetenceApprise = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  tools: string[];
};

export class RefusApprentissage extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    /**
     * Escouade (#630) : le refus du catalogue (`shared/person-messages.ts`), pour une erreur
     * nouvelle. La route le rend tel quel, et l'application le dit dans la langue de l'interface.
     */
    readonly codee?: PersonError<PersonMessageCode>,
  ) {
    super(message);
    this.name = "RefusApprentissage";
  }
}

/** Escouade (#630) : un refus codé du catalogue. Le message est sa phrase anglaise. */
function refusCode(
  status: 400 | 403 | 404 | 409,
  erreur: PersonError<PersonMessageCode>,
): RefusApprentissage {
  return new RefusApprentissage(status, erreur.error, erreur);
}

const LIMITES = { titre: 80, resume: 200, consignes: 4_000 } as const;

/** Un texte de compétence propre, ou un refus qui dit quoi corriger. */
export function texteValide(texte: Partial<TexteCompetence>): TexteCompetence {
  const titre = texte.titre?.trim() ?? "";
  const resume = texte.resume?.trim() ?? "";
  const consignes = texte.consignes?.trim() ?? "";
  if (!titre || titre.length > LIMITES.titre)
    throw new RefusApprentissage(
      400,
      `Le titre est obligatoire et tient en ${LIMITES.titre} caractères.`,
    );
  if (resume.length > LIMITES.resume)
    throw new RefusApprentissage(
      400,
      `Le résumé tient en ${LIMITES.resume} caractères.`,
    );
  if (!consignes || consignes.length > LIMITES.consignes)
    throw new RefusApprentissage(
      400,
      `Les consignes sont obligatoires et tiennent en ${LIMITES.consignes} caractères.`,
    );
  return { titre, resume, consignes };
}

const iso = (date: Date | string | null | undefined) =>
  date ? new Date(date).toISOString() : null;

/** Minuit, heure de Paris, aujourd'hui : le début du jour des plafonds. */
const DEBUT_JOUR = sql`(date_trunc('day', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris')`;
const DEBUT_MOIS = sql`(date_trunc('month', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris')`;

/**
 * La correspondance entre une conversation et son canal (`channel_threads`), par l'objet du schéma
 * plutôt que par son nom écrit en SQL : un renommage se voit ici à `tsc`, au lieu que la requête casse
 * en service.
 */
const CT = channelThreads;

/**
 * Escouade (#143) : combien de conversations une passe du balayage lit au plus. La passe reprend
 * où la précédente s'est arrêtée (le curseur du magasin), et repart du début une fois au bout.
 * Mesuré par `server/scripts/mesure-balayage-apprentissage.ts`.
 */
export const FENETRE_BALAYAGE = 500;

/** Où la passe suivante reprend : la dernière conversation lue, dans l'ordre du balayage. */
type Curseur = { quand: string; id: string };

/** Les messages de rôle `user` d'une conversation, comptés en SQL. */
const NB_MESSAGES_PERSONNE = sql`(SELECT count(*)::int FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.messages) = 'array' THEN t.messages ELSE '[]'::jsonb END) AS m WHERE m->>'role' = 'user')`;

export function creerMagasin(
  database: Database,
  auditStore: AuditStore,
  config: ApprentissageConfig,
  /**
   * Escouade (#630) : les services déclarés (`OPENBOT_SERVICES`). Vide, ou absent, sur une instance
   * sans services ou avec `OPENBOT_SERVICES=instance` : une compétence se partage commune, comme
   * avant.
   */
  services: readonly string[] = [],
) {
  /**
   * Les conversations prêtes à l'analyse, ou celle-ci seulement. Une seule requête dit qui peut être
   * analysé, pour le balayage comme pour la prise : la règle « jamais d'autrui » n'a pas deux
   * écritures qui pourraient diverger.
   */
  async function eligibles(filtre: {
    limit: number;
    threadId?: string;
    userId?: string;
    avecMessages?: boolean;
    /** Les conversations de la fenêtre du balayage, et elles seules. */
    parmi?: readonly string[];
  }): Promise<ConversationChargee[]> {
    const inactiviteS = config.inactiviteMs / 1_000;
    // La fenêtre, lue une fois et d'abord (MATERIALIZED). Laissée en simple filtre, le planificateur
    // partait de tous les liens de canaux et passait la liste à l'index des conversations à chaque
    // ligne : 9 s par passe à 10 000 conversations, quand la fenêtre ne rendait rien (#143).
    const fenetreLue = filtre.parmi
      ? sql`fenetre AS MATERIALIZED (
          SELECT * FROM local_threads WHERE id IN (${sql.join(
            filtre.parmi.map((id) => sql`${id}`),
            sql`, `,
          )})
        ),`
      : sql``;
    const rows = (await database.execute(sql`
      WITH ${fenetreLue} candidates AS (
        SELECT t.id AS thread_id, t.owner_id AS user_id, t.updated_at,
          ${NB_MESSAGES_PERSONNE} AS nb
          ${filtre.avecMessages ? sql`, t.messages` : sql``}
        FROM ${filtre.parmi ? sql`fenetre t` : sql`local_threads t`}
        JOIN users u ON u.id = t.owner_id
        JOIN apprentissage_reglages r
          ON r.user_id = t.owner_id AND r.actif AND r.actif_depuis IS NOT NULL
        JOIN ${CT}
          ON ${CT.threadId} = t.id AND ${CT.userId} = t.owner_id
        JOIN channels c ON c.id = ${CT.channelId} AND c.deleted_at IS NULL
        WHERE t.updated_at < now() - make_interval(secs => ${inactiviteS})
          AND t.updated_at > r.actif_depuis
          AND (SELECT count(*) FROM channel_memberships cm WHERE cm.channel_id = c.id) = 1
          AND EXISTS (
            SELECT 1 FROM channel_memberships cm
            WHERE cm.channel_id = c.id AND cm.user_id = t.owner_id
          )
          ${filtre.threadId ? sql`AND t.id = ${filtre.threadId}` : sql``}
          ${filtre.userId ? sql`AND t.owner_id = ${filtre.userId}` : sql``}
      )
      SELECT * FROM candidates k
      WHERE k.nb >= ${MESSAGES_PERSONNE_MIN}
        AND NOT EXISTS (
          SELECT 1 FROM apprentissage_analyses a
          WHERE a.thread_id = k.thread_id
            AND a.messages_personne > k.nb - ${NOUVEAUX_MESSAGES_MIN}
        )
        AND (
          SELECT count(*) FROM apprentissage_propositions p
          WHERE p.user_id = k.user_id AND p.statut = 'en_attente'
        ) < ${config.propositionsEnAttente}
        AND (
          SELECT count(*) FROM apprentissage_analyses a
          WHERE a.user_id = k.user_id AND a.created_at >= ${DEBUT_JOUR}
        ) < ${config.analysesParPersonne}
      ORDER BY k.updated_at ASC, k.thread_id ASC
      LIMIT ${filtre.limit}
    `)) as Record<string, unknown>[];
    return rows.map((row) => ({
      threadId: String(row.thread_id),
      userId: String(row.user_id),
      messagesPersonne: Number(row.nb),
      messages: Array.isArray(row.messages) ? (row.messages as unknown[]) : [],
    }));
  }

  /** Où la passe suivante du balayage reprend ; null, au début. Propre à ce réplica. */
  let curseur: Curseur | null = null;

  /**
   * La fenêtre d'une passe du balayage (#143) : au plus `taille` conversations, après le curseur,
   * dans l'ordre de leur dernier message. Sans elle, chaque passe dépliait les messages de toutes
   * les conversations des personnes actives depuis leur activation, et sa durée grandissait avec
   * leur historique.
   *
   * ELLE NE FAIT QUE RÉDUIRE ce que `eligibles` lit ; c'est `eligibles` qui décide. Ses conditions
   * sont donc plus larges que les siennes (ni canal, ni membres, ni plafonds) : une fenêtre plus
   * stricte écarterait des conversations sans que personne le voie.
   *
   * Elle saute, par un index, une conversation analysée plus de `inactivite` après son dernier
   * message : la prise l'a lue dans cet état, et `eligibles` l'écarterait de toute façon, au même
   * nombre de messages. Une conversation reprise depuis repasse.
   *
   * Cela suppose qu'une analyse est notée moins d'un délai d'inactivité après avoir lu la
   * conversation : l'appel au modèle est coupé au bout de `DELAI_APPEL_MODELE_MS`, et le délai ne
   * descend pas sous `INACTIVITE_MIN_MINUTES` (`config.ts`). Seule exception : l'échec noté à la
   * dernière tentative quand une erreur a précédé la lecture. Il prend le nombre de messages de la
   * clé de l'offre (`analyse.ts`), et peut être noté plus d'un délai après une reprise : la
   * conversation attend alors sa prochaine écriture pour repasser.
   */
  async function fenetre(taille: number): Promise<Curseur[]> {
    const inactiviteS = config.inactiviteMs / 1_000;
    const apres = curseur;
    const rows = (await database.execute(sql`
      SELECT f.id, f.updated_at::text AS quand
      FROM local_threads f
      JOIN apprentissage_reglages rf
        ON rf.user_id = f.owner_id AND rf.actif AND rf.actif_depuis IS NOT NULL
      WHERE f.updated_at < now() - make_interval(secs => ${inactiviteS})
        AND f.updated_at > rf.actif_depuis
        AND NOT EXISTS (SELECT 1 FROM apprentissage_analyses deja WHERE deja.thread_id = f.id AND deja.created_at > f.updated_at + make_interval(secs => ${inactiviteS}))
        ${apres ? sql`AND (f.updated_at, f.id) > (${apres.quand}::timestamptz, ${apres.id})` : sql``}
      ORDER BY f.updated_at ASC, f.id ASC
      LIMIT ${taille}
    `)) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      quand: String(row.quand),
    }));
  }

  /**
   * Une passe du balayage : la fenêtre, puis la règle d'éligibilité sur elle seule. Le curseur
   * avance jusqu'à la dernière conversation lue, ou jusqu'à la dernière rendue si la limite a coupé
   * la liste, et repart du début une fois au bout.
   */
  async function balayer(
    limit: number,
    taille: number,
  ): Promise<{ pretes: ConversationPrete[]; lues: string[] }> {
    const lues = await fenetre(taille);
    if (lues.length === 0) {
      curseur = null;
      return { pretes: [], lues: [] };
    }
    const rows = await eligibles({
      limit,
      parmi: lues.map((conversation) => conversation.id),
    });
    const derniere = rows.at(-1);
    if (derniere && rows.length >= limit)
      curseur =
        lues.find((conversation) => conversation.id === derniere.threadId) ??
        null;
    else curseur = lues.length < taille ? null : (lues.at(-1) ?? null);
    return {
      pretes: rows.map(({ threadId, userId, messagesPersonne }) => ({
        threadId,
        userId,
        messagesPersonne,
      })),
      lues: lues.map((conversation) => conversation.id),
    };
  }

  async function analysesDuJourInstance(): Promise<number> {
    const [row] = await database
      .select({ n: sql<number>`count(*)::int` })
      .from(apprentissageAnalyses)
      .where(sql`${apprentissageAnalyses.createdAt} >= ${DEBUT_JOUR}`);
    return row?.n ?? 0;
  }

  /**
   * La relecture d'un texte, et de sa commande quand il y en a une. La commande se lit avec la
   * demande et se tape après `/` dans les conversations de ceux qui reçoivent la compétence : un nom
   * de client y fuit autant que dans les consignes. Ses tirets sont lus comme des espaces, pour
   * qu'un « Jean Dupont » se retrouve dans `relance-jean-dupont`.
   */
  async function relireTexte(
    texte: TexteCompetence,
    commande?: string,
  ): Promise<AlertePartage[]> {
    const personnes = await database
      .select({ nom: users.name, email: users.email })
      .from(users);
    return relire(
      [
        commande?.replaceAll("-", " ") ?? "",
        texte.titre,
        texte.resume,
        texte.consignes,
      ].join("\n"),
      personnes,
      config.termesSensibles,
    );
  }

  /**
   * Escouade (#630) : le service que l'administrateur choisit à la validation, ou null pour
   * « commune ». Sur une instance à services, le choix est exigé : une compétence ne devient pas
   * commune par oubli. Ailleurs, il n'y a rien à choisir.
   */
  function serviceChoisi(choix: string | null | undefined): string | null {
    if (services.length === 0) {
      if (choix === undefined || choix === null) return null;
      throw refusCode(
        400,
        personError("apprentissage.service_unknown", { service: choix }),
      );
    }
    if (choix === undefined)
      throw refusCode(400, personError("apprentissage.service_required"));
    if (choix === null) return null;
    if (!services.includes(choix))
      throw refusCode(
        400,
        personError("apprentissage.service_unknown", { service: choix }),
      );
    return choix;
  }

  async function auditer(
    actor: { id: string; email: string },
    change: string,
    targetId: string,
    payload: Record<string, unknown>,
    targetType = "skill",
  ) {
    await recordAuditEvent(auditStore, {
      eventType: "configuration.changed",
      targetType,
      targetId,
      actorUserId: actor.id,
      payload: { actor: actor.email, change, ...payload },
    });
  }

  return {
    // --- Réglage de la personne -------------------------------------------------------------

    async reglage(userId: string): Promise<Reglage> {
      const [row] = await database
        .select()
        .from(apprentissageReglages)
        .where(eq(apprentissageReglages.userId, userId))
        .limit(1);
      return { actif: row?.actif ?? false, actifDepuis: iso(row?.actifDepuis) };
    },

    /** Activer pose `actif_depuis` à maintenant : rien d'antérieur n'est analysé. */
    async definirReglage(userId: string, actif: boolean): Promise<Reglage> {
      const [row] = await database
        .insert(apprentissageReglages)
        .values({
          userId,
          actif,
          actifDepuis: actif ? sql`now()` : null,
        })
        .onConflictDoUpdate({
          target: apprentissageReglages.userId,
          set: {
            actif,
            // Rester activé garde la date ; réactiver la repose.
            actifDepuis: actif
              ? sql`CASE WHEN ${apprentissageReglages.actif} THEN ${apprentissageReglages.actifDepuis} ELSE now() END`
              : null,
            updatedAt: sql`now()`,
          },
        })
        .returning();
      return { actif: row?.actif ?? actif, actifDepuis: iso(row?.actifDepuis) };
    },

    // --- Analyse ------------------------------------------------------------------------------

    analysesDuJourInstance,

    /** Les conversations prêtes, pour le balayage. */
    async conversationsPretes(
      limit: number,
      taille = FENETRE_BALAYAGE,
    ): Promise<ConversationPrete[]> {
      return (await balayer(limit, taille)).pretes;
    },

    /** La même passe, avec les conversations qu'elle a lues : pour les tests et la mesure. */
    balayer: (limit: number, taille = FENETRE_BALAYAGE) =>
      balayer(limit, taille),

    /**
     * Au moment de la prise : la conversation de cette personne, si elle est encore prête. Tout est
     * relu (interrupteur, propriétaire, membres, inactivité, plafonds), parce que des minutes ont pu
     * passer depuis l'offre.
     */
    async charger(
      threadId: string,
      userId: string,
    ): Promise<ConversationChargee | null> {
      const [row] = await eligibles({
        limit: 1,
        threadId,
        userId,
        avecMessages: true,
      });
      return row ?? null;
    },

    /** Les titres que le modèle doit éviter : compétences de la personne et ses propositions. */
    async titresConnus(userId: string): Promise<string[]> {
      const siennes = await database
        .select({ titre: skills.title })
        .from(skills)
        .where(eq(skills.ownerUserId, userId))
        .orderBy(desc(skills.updatedAt))
        .limit(30);
      const proposees = await database
        .select({ titre: apprentissagePropositions.titre })
        .from(apprentissagePropositions)
        .where(
          and(
            eq(apprentissagePropositions.userId, userId),
            sql`${apprentissagePropositions.titre} IS NOT NULL`,
          ),
        )
        .orderBy(desc(apprentissagePropositions.createdAt))
        .limit(20);
      return [
        ...new Set(
          [...siennes, ...proposees]
            .map((row) => row.titre?.trim())
            .filter((titre): titre is string => Boolean(titre)),
        ),
      ];
    },

    /**
     * Le filtre côté serveur : vrai si la proposition double une compétence de la personne ou de
     * l'instance, une proposition en attente, ou une proposition refusée (même effacée, son
     * empreinte reste).
     */
    async dejaConnue(userId: string, proposee: Proposee): Promise<boolean> {
      const cible = empreinte(proposee.titre);
      const commande = proposee.commande ?? commandeDepuis(proposee.titre);
      const [proposition] = await database
        .select({ id: apprentissagePropositions.id })
        .from(apprentissagePropositions)
        .where(
          and(
            eq(apprentissagePropositions.userId, userId),
            or(
              eq(apprentissagePropositions.empreinte, cible),
              commande
                ? eq(apprentissagePropositions.commande, commande)
                : sql`false`,
            ),
          ),
        )
        .limit(1);
      if (proposition) return true;
      const visibles = await database
        .select({ slug: skills.slug, title: skills.title })
        .from(skills)
        .where(or(isNull(skills.ownerUserId), eq(skills.ownerUserId, userId)));
      return visibles.some(
        (skill) =>
          (commande !== null && skill.slug === commande) ||
          empreinte(skill.title) === cible,
      );
    },

    /** Note l'analyse et, s'il y en a une, la proposition, d'un seul coup. */
    async noterAnalyse(input: {
      threadId: string;
      userId: string;
      messagesPersonne: number;
      issue: IssueAnalyse;
      jetons: { entree: number; caches: number; sortie: number };
      proposee?: Proposee;
    }): Promise<void> {
      await database.transaction(async (transaction) => {
        const ecrite = await transaction
          .insert(apprentissageAnalyses)
          .values({
            threadId: input.threadId,
            userId: input.userId,
            messagesPersonne: input.messagesPersonne,
            issue: input.issue,
            jetonsEntree: input.jetons.entree,
            jetonsCaches: input.jetons.caches,
            jetonsSortie: input.jetons.sortie,
          })
          .onConflictDoNothing()
          .returning({ threadId: apprentissageAnalyses.threadId });
        // Déjà notée par un autre réplica : pas de seconde proposition.
        if (ecrite.length === 0 || !input.proposee) return;
        await transaction.insert(apprentissagePropositions).values({
          userId: input.userId,
          threadId: input.threadId,
          titre: input.proposee.titre,
          resume: input.proposee.resume,
          consignes: input.proposee.consignes,
          commande: input.proposee.commande,
          empreinte: empreinte(input.proposee.titre),
        });
      });
    },

    // --- Propositions (la personne seule) -----------------------------------------------------

    async propositions(userId: string): Promise<PropositionVue[]> {
      const rows = await database
        .select({
          proposition: apprentissagePropositions,
          channelId: sql<
            string | null
          >`(SELECT ${CT.channelId} FROM ${CT} WHERE ${CT.threadId} = ${apprentissagePropositions.threadId} AND ${CT.userId} = ${userId} LIMIT 1)`,
        })
        .from(apprentissagePropositions)
        .where(
          and(
            eq(apprentissagePropositions.userId, userId),
            or(
              eq(apprentissagePropositions.statut, "en_attente"),
              and(
                eq(apprentissagePropositions.statut, "refusee"),
                sql`${apprentissagePropositions.decidedAt} > now() - make_interval(days => ${JOURS_TEXTE})`,
              ),
            ),
            sql`${apprentissagePropositions.titre} IS NOT NULL`,
          ),
        )
        .orderBy(desc(apprentissagePropositions.createdAt))
        .limit(50);
      return rows.map(({ proposition, channelId }) => ({
        id: proposition.id,
        titre: proposition.titre ?? "",
        resume: proposition.resume ?? "",
        consignes: proposition.consignes ?? "",
        commande: proposition.commande,
        statut: proposition.statut,
        conversation: channelId ? { channelId } : null,
        createdAt: iso(proposition.createdAt) ?? "",
        decidedAt: iso(proposition.decidedAt),
      }));
    },

    /**
     * Accepter : la proposition devient une compétence personnelle, sous une commande libre. Le texte
     * peut avoir été corrigé par la personne. Une proposition d'autrui répond comme une proposition
     * inexistante.
     */
    async accepter(
      actor: { id: string; email: string },
      id: string,
      corrections: Partial<TexteCompetence> & { commande?: string },
    ): Promise<{ slug: string }> {
      const slug = await database.transaction(async (transaction) => {
        const [proposition] = await transaction
          .select()
          .from(apprentissagePropositions)
          .where(
            and(
              eq(apprentissagePropositions.id, id),
              eq(apprentissagePropositions.userId, actor.id),
            ),
          )
          .limit(1)
          .for("update");
        if (!proposition)
          throw new RefusApprentissage(404, "Cette proposition n'existe pas.");
        if (proposition.statut !== "en_attente")
          throw new RefusApprentissage(
            409,
            "Cette proposition a déjà été traitée.",
          );
        const texte = texteValide({
          titre: corrections.titre ?? proposition.titre ?? "",
          resume: corrections.resume ?? proposition.resume ?? "",
          consignes: corrections.consignes ?? proposition.consignes ?? "",
        });
        const voulue = corrections.commande?.trim().toLowerCase();
        if (
          voulue !== undefined &&
          voulue !== "" &&
          !FORME_COMMANDE.test(voulue)
        )
          throw new RefusApprentissage(
            400,
            "Une commande s'écrit en minuscules, chiffres et tirets, en 40 caractères au plus.",
          );
        const base =
          voulue ||
          proposition.commande ||
          commandeDepuis(texte.titre) ||
          "competence";
        let pris: string | undefined;
        for (const candidate of commandesCandidates(base)) {
          const ecrite = await transaction
            .insert(skills)
            .values({
              id: candidate,
              slug: candidate,
              ownerUserId: actor.id,
              title: texte.titre,
              summary: texte.resume,
              instructions: texte.consignes,
              origin: "apprentissage",
              installedBy: actor.email,
            })
            .onConflictDoNothing()
            .returning({ slug: skills.slug });
          if (ecrite[0]) {
            pris = ecrite[0].slug;
            break;
          }
        }
        if (!pris)
          throw new RefusApprentissage(
            409,
            "Aucune commande libre n'a été trouvée : choisissez-en une autre.",
          );
        /*
         * Un accord peut être resté sur cette commande : les accords nomment une commande, sans clé
         * vers la compétence, et une compétence supprimée avec sa propriétaire laisse les siens. La
         * nouvelle compétence en hériterait, posée sur un collègue IA sans que personne l'ait voulu.
         */
        await transaction
          .delete(pluginGrants)
          .where(
            and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, pris)),
          );
        await transaction
          .update(apprentissagePropositions)
          .set({ statut: "acceptee", skillSlug: pris, decidedAt: sql`now()` })
          .where(eq(apprentissagePropositions.id, proposition.id));
        return pris;
      });
      /*
       * Ni la commande ni le texte au registre d'audit, que lisent les admins : la compétence n'est
       * pas partagée. L'événement nomme la proposition. Une correction faite ensuite depuis la page
       * Compétences y inscrit la commande, comme pour toute compétence personnelle (`installSkill`).
       */
      await auditer(
        actor,
        "apprentissage_proposition_acceptee",
        id,
        { proposition: id },
        "apprentissage_proposition",
      );
      return { slug };
    },

    async refuser(userId: string, id: string): Promise<void> {
      const changees = await database
        .update(apprentissagePropositions)
        .set({ statut: "refusee", decidedAt: sql`now()` })
        .where(
          and(
            eq(apprentissagePropositions.id, id),
            eq(apprentissagePropositions.userId, userId),
            eq(apprentissagePropositions.statut, "en_attente"),
          ),
        )
        .returning({ id: apprentissagePropositions.id });
      if (changees.length === 0)
        throw new RefusApprentissage(
          404,
          "Cette proposition n'existe pas ou a déjà été traitée.",
        );
    },

    // --- Partage : la personne -----------------------------------------------------------------

    /** La relecture d'un texte, sans rien écrire. */
    relire: relireTexte,

    /**
     * Demander le partage d'une de ses compétences personnelles. Le texte est figé dans la demande.
     * Rien ne change dans `skills` : seule la validation d'un admin le fera.
     */
    async demanderPartage(
      actor: { id: string; email: string },
      slug: string,
      brut: Partial<TexteCompetence>,
    ): Promise<DemandeVue> {
      const texte = texteValide(brut);
      const [skill] = await database
        .select({ ownerUserId: skills.ownerUserId })
        .from(skills)
        .where(eq(skills.slug, slug))
        .limit(1);
      if (!skill || skill.ownerUserId !== actor.id)
        throw new RefusApprentissage(
          404,
          "Vous n'avez pas de compétence personnelle sous cette commande.",
        );
      const alertes = await relireTexte(texte, slug);
      const ecrites = await database
        .insert(apprentissagePartages)
        .values({
          skillSlug: slug,
          demandeurId: actor.id,
          ...texte,
          alertes,
        })
        .onConflictDoNothing()
        .returning();
      const demande = ecrites[0];
      if (!demande)
        throw new RefusApprentissage(
          409,
          "Une demande de partage attend déjà la décision de l'administrateur pour cette compétence.",
        );
      await auditer(actor, "apprentissage_partage_demande", slug, {
        skill: slug,
        demande: demande.id,
        alertes: alertes.length,
      });
      return vueDemande(demande);
    },

    async mesDemandes(userId: string): Promise<DemandeVue[]> {
      const rows = await database
        .select()
        .from(apprentissagePartages)
        .where(eq(apprentissagePartages.demandeurId, userId))
        .orderBy(desc(apprentissagePartages.createdAt))
        .limit(50);
      return rows.map(vueDemande);
    },

    async retirerDemande(userId: string, id: string): Promise<void> {
      const changees = await database
        .update(apprentissagePartages)
        .set({ statut: "retiree", decidedAt: sql`now()` })
        .where(
          and(
            eq(apprentissagePartages.id, id),
            eq(apprentissagePartages.demandeurId, userId),
            eq(apprentissagePartages.statut, "demandee"),
          ),
        )
        .returning({ id: apprentissagePartages.id });
      if (changees.length === 0)
        throw new RefusApprentissage(
          404,
          "Cette demande n'existe pas ou a déjà été traitée.",
        );
    },

    // --- Partage : l'admin ---------------------------------------------------------------------

    /**
     * Les demandes, pour l'admin. Jamais une demande retirée : la personne a repris son texte, peut-être
     * parce qu'il portait une donnée de mission, et il n'est plus à l'admin de le lire.
     */
    async demandes(statut?: StatutPartage): Promise<DemandeAdmin[]> {
      const rows = await database
        .select({
          demande: apprentissagePartages,
          nom: users.name,
          email: users.email,
        })
        .from(apprentissagePartages)
        .leftJoin(users, eq(users.id, apprentissagePartages.demandeurId))
        .where(
          and(
            ne(apprentissagePartages.statut, "retiree"),
            statut ? eq(apprentissagePartages.statut, statut) : undefined,
          ),
        )
        .orderBy(
          statut === "demandee"
            ? asc(apprentissagePartages.createdAt)
            : desc(apprentissagePartages.createdAt),
        )
        .limit(100);
      return rows.map(({ demande, nom, email }) => ({
        ...vueDemande(demande),
        demandeur:
          demande.demandeurId && email
            ? { id: demande.demandeurId, nom, email }
            : null,
      }));
    },

    /**
     * Escouade (#630) : les services qu'un administrateur peut choisir à la validation, et pour
     * chacun les collègues IA qui le servent (`colleguesQuiServent`), pour que l'écran ne propose
     * que ceux-là. Vide sur une instance sans services : la compétence se partage commune.
     */
    async servicesDuPartage(): Promise<{ nom: string; collegues: string[] }[]> {
      const reponse: { nom: string; collegues: string[] }[] = [];
      for (const nom of services)
        reponse.push({
          nom,
          collegues: [...(await colleguesQuiServent(database, nom))].sort(),
        });
      return reponse;
    },

    /**
     * LA SEULE ÉCRITURE QUI REND UNE COMPÉTENCE APPRISE COMMUNE. La compétence passe à l'instance avec
     * le texte figé de la demande (corrigé par l'admin s'il l'a fait), et elle est accordée aux
     * collègues IA choisis. Le demandeur n'en est plus propriétaire : la règle existante lui refuse
     * toute modification, ce qui est partagé est exactement ce que l'admin a validé.
     *
     * Escouade (#630) : sur une instance à services, partagée à un service ou commune, au choix de
     * l'admin (`serviceChoisi`). Une compétence d'un service ne s'accorde qu'aux collègues IA qui le
     * servent, et son texte ne va qu'aux personnes de ce service (`plugins/competence-service.ts`).
     */
    async validerPartage(
      admin: { id: string; email: string },
      id: string,
      input: Partial<TexteCompetence> & {
        collegues: string[];
        /**
         * Escouade (#630) : le service de la compétence, ou null pour « commune ». Exigé sur une
         * instance à services ; ailleurs, absent ou null.
         */
        service?: string | null;
      },
    ): Promise<DemandeVue> {
      const collegues = [
        ...new Set(input.collegues.map((c) => c.trim())),
      ].filter(Boolean);
      if (collegues.length === 0)
        throw new RefusApprentissage(
          400,
          "Choisissez au moins un collègue IA qui recevra la compétence.",
        );
      const service = serviceChoisi(input.service);
      const validee = await database.transaction(async (transaction) => {
        const [demande] = await transaction
          .select()
          .from(apprentissagePartages)
          .where(eq(apprentissagePartages.id, id))
          .limit(1)
          .for("update");
        if (!demande)
          throw new RefusApprentissage(404, "Cette demande n'existe pas.");
        if (demande.statut !== "demandee")
          throw new RefusApprentissage(
            409,
            "Cette demande a déjà été traitée.",
          );
        const texte = texteValide({
          titre: input.titre ?? demande.titre,
          resume: input.resume ?? demande.resume,
          consignes: input.consignes ?? demande.consignes,
        });
        const existants = await transaction
          .select({ id: agents.id, name: agents.name })
          .from(agents)
          .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
          .where(
            and(inArray(agents.id, collegues), isNull(agentProfiles.deletedAt)),
          );
        if (existants.length !== collegues.length)
          throw new RefusApprentissage(
            400,
            "Un des collègues IA choisis n'existe pas.",
          );
        /*
         * Escouade (#630) : une compétence d'un service ne s'accorde qu'aux collègues IA qu'une
         * personne de ce service peut utiliser (`colleguesQuiServent`). Rien n'est écrit sinon.
         */
        if (service !== null) {
          const servent = await colleguesQuiServent(
            transaction,
            service,
            collegues,
          );
          const horsService = existants.find((bot) => !servent.has(bot.id));
          if (horsService)
            throw refusCode(
              400,
              personError("skill.service_not_served", {
                service,
                bot: horsService.name,
              }),
            );
        }
        const passees = demande.demandeurId
          ? await transaction
              .update(skills)
              .set({
                ownerUserId: null,
                title: texte.titre,
                summary: texte.resume,
                instructions: texte.consignes,
                serviceName: service,
                updatedAt: sql`now()`,
              })
              .where(
                and(
                  eq(skills.slug, demande.skillSlug),
                  eq(skills.ownerUserId, demande.demandeurId),
                ),
              )
              .returning({ id: skills.id })
          : [];
        const [passee] = passees;
        if (!passee)
          throw new RefusApprentissage(
            409,
            "La compétence n'existe plus ou n'appartient plus à la personne qui l'a proposée.",
          );
        /*
         * Ce qui est partagé, c'est le texte figé et rien d'autre. Les outils que la personne a pu
         * déclarer sur sa compétence ne font pas partie de la demande que l'admin a lue : ils
         * partent (`docs/souverainete/apprentissage.md`, section 5 : aucune déclaration d'outils
         * sur une compétence apprise en v1).
         */
        await transaction
          .delete(skillTools)
          .where(eq(skillTools.skillId, passee.id));
        for (const agentId of collegues) {
          await transaction
            .insert(pluginGrants)
            .values({
              kind: "skill",
              ref: demande.skillSlug,
              agentId,
              grantedBy: admin.email,
              grantedAs: "admin",
            })
            .onConflictDoUpdate({
              target: [
                pluginGrants.kind,
                pluginGrants.ref,
                pluginGrants.agentId,
              ],
              set: {
                grantedBy: admin.email,
                grantedAs: "admin",
                updatedAt: sql`now()`,
              },
            });
        }
        const [ecrite] = await transaction
          .update(apprentissagePartages)
          .set({
            ...texte,
            statut: "validee",
            adminId: admin.id,
            decidedAt: sql`now()`,
          })
          .where(eq(apprentissagePartages.id, demande.id))
          .returning();
        if (!ecrite)
          throw new RefusApprentissage(404, "Cette demande n'existe pas.");
        return ecrite;
      });
      await auditer(admin, "apprentissage_partage_valide", validee.skillSlug, {
        skill: validee.skillSlug,
        demande: validee.id,
        bots: collegues,
        // Escouade (#630) : sur une instance à services, le service choisi, ou commune (null).
        ...(services.length > 0 ? { service } : {}),
      });
      return vueDemande(validee);
    },

    async refuserPartage(
      admin: { id: string; email: string },
      id: string,
      motif: string,
    ): Promise<DemandeVue> {
      const propre = motif.trim();
      if (!propre || propre.length > 500)
        throw new RefusApprentissage(
          400,
          "Le motif est obligatoire et tient en 500 caractères : la personne le lira.",
        );
      const [refusee] = await database
        .update(apprentissagePartages)
        .set({
          statut: "refusee",
          motif: propre,
          adminId: admin.id,
          decidedAt: sql`now()`,
        })
        .where(
          and(
            eq(apprentissagePartages.id, id),
            eq(apprentissagePartages.statut, "demandee"),
          ),
        )
        .returning();
      if (!refusee)
        throw new RefusApprentissage(
          404,
          "Cette demande n'existe pas ou a déjà été traitée.",
        );
      await auditer(admin, "apprentissage_partage_refuse", refusee.skillSlug, {
        skill: refusee.skillSlug,
        demande: refusee.id,
      });
      return vueDemande(refusee);
    },

    /** Des totaux d'instance seulement : aucun détail par personne. */
    async consommation(): Promise<Consommation> {
      const total = async (depuis: ReturnType<typeof sql>) => {
        const [row] = await database
          .select({
            analyses: sql<number>`count(*)::int`,
            entree: sql<number>`coalesce(sum(${apprentissageAnalyses.jetonsEntree}), 0)::int`,
            caches: sql<number>`coalesce(sum(${apprentissageAnalyses.jetonsCaches}), 0)::int`,
            sortie: sql<number>`coalesce(sum(${apprentissageAnalyses.jetonsSortie}), 0)::int`,
          })
          .from(apprentissageAnalyses)
          .where(sql`${apprentissageAnalyses.createdAt} >= ${depuis}`);
        return row ?? { analyses: 0, entree: 0, caches: 0, sortie: 0 };
      };
      const [propositions] = await database
        .select({
          faites: sql<number>`count(*)::int`,
          acceptees: sql<number>`count(*) FILTER (WHERE ${apprentissagePropositions.statut} = 'acceptee')::int`,
        })
        .from(apprentissagePropositions)
        .where(sql`${apprentissagePropositions.createdAt} >= ${DEBUT_MOIS}`);
      const [attente] = await database
        .select({ n: sql<number>`count(*)::int` })
        .from(apprentissagePartages)
        .where(eq(apprentissagePartages.statut, "demandee"));
      return {
        jour: await total(DEBUT_JOUR),
        mois: await total(DEBUT_MOIS),
        plafonds: {
          parPersonne: config.analysesParPersonne,
          parInstance: config.analysesParInstance,
        },
        propositions: propositions ?? { faites: 0, acceptees: 0 },
        demandesEnAttente: attente?.n ?? 0,
      };
    },

    // --- Livraison et entretien ----------------------------------------------------------------

    /**
     * Les compétences apprises d'une personne, pour ses propres runs (livraison par personne). Celles
     * déjà partagées n'en font plus partie : elles passent par les accords des collègues IA.
     */
    async competencesApprisesDe(userId: string): Promise<CompetenceApprise[]> {
      const rows = await database
        .select({
          slug: skills.slug,
          title: skills.title,
          summary: skills.summary,
          instructions: skills.instructions,
        })
        .from(skills)
        .where(
          and(
            eq(skills.ownerUserId, userId),
            eq(skills.origin, "apprentissage"),
          ),
        )
        .orderBy(asc(skills.title));
      return rows.map((row) => ({ ...row, tools: [] }));
    },

    /**
     * Les propositions en attente depuis 30 jours expirent ; le texte des propositions décidées depuis
     * 30 jours est effacé, commande comprise, et l'empreinte reste. La commande est tirée du titre et
     * en dit autant que lui. Rejouer ne change rien.
     */
    async entretenir(): Promise<void> {
      await database
        .update(apprentissagePropositions)
        .set({ statut: "expiree", decidedAt: sql`now()` })
        .where(
          and(
            eq(apprentissagePropositions.statut, "en_attente"),
            sql`${apprentissagePropositions.createdAt} < now() - make_interval(days => ${JOURS_TEXTE})`,
          ),
        );
      await database
        .update(apprentissagePropositions)
        .set({
          titre: null,
          resume: null,
          consignes: null,
          commande: null,
          skillSlug: null,
        })
        .where(
          and(
            inArray(apprentissagePropositions.statut, [
              "acceptee",
              "refusee",
              "expiree",
            ]),
            sql`${apprentissagePropositions.decidedAt} < now() - make_interval(days => ${JOURS_TEXTE})`,
            sql`${apprentissagePropositions.titre} IS NOT NULL`,
          ),
        );
    },
  };
}

function vueDemande(
  demande: typeof apprentissagePartages.$inferSelect,
): DemandeVue {
  return {
    id: demande.id,
    skillSlug: demande.skillSlug,
    titre: demande.titre,
    resume: demande.resume,
    consignes: demande.consignes,
    alertes: Array.isArray(demande.alertes)
      ? (demande.alertes as AlertePartage[])
      : [],
    statut: demande.statut,
    motif: demande.motif,
    createdAt: iso(demande.createdAt) ?? "",
    decidedAt: iso(demande.decidedAt),
  };
}

export type ApprentissageStore = ReturnType<typeof creerMagasin>;
