// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { WorkQueue } from "../work/queue";
import {
  type ApprentissageConfig,
  CARACTERES_PERSONNE_MIN,
  MESSAGES_PERSONNE_MIN,
} from "./config";
import { construireExtrait } from "./extrait";
import type { Modele } from "./modele";
import type { ApprentissageStore } from "./store";

/**
 * L'analyse des conversations terminées : offrir, puis prendre, comme le titreur
 * (`channels/summary.ts`). L'offre est tirée de la base à chaque balayage, pas d'un événement :
 * un balayage manqué coûte quelques minutes, jamais une conversation.
 *
 * Pas de `setInterval` sur chaque réplica : une analyse dépense de l'argent. La file `work_items`
 * la fait faire une fois, quel que soit le nombre de réplicas, et la clé
 * `<conversation>:<messages de la personne>` rend une offre en double inoffensive.
 */

export const APPRENTISSAGE_KIND = "apprentissage.analyse";

const BAIL_MS = 2 * 60_000;
const TENTATIVES = 3;

/**
 * Le nombre de messages de la personne que porte la clé d'une offre (`<conversation>:<nombre>`), ou
 * null si elle n'a pas cette forme.
 */
export function messagesDeLaCle(cle: string): number | null {
  const suffixe = /:(\d+)$/.exec(cle)?.[1];
  return suffixe === undefined ? null : Number(suffixe);
}

/**
 * Un appel coupé par son délai (`AbortSignal.timeout`, `modele.ts`). Le fournisseur a pu le traiter,
 * et le facturer : il n'est pas retenté.
 */
function delaiDepasse(error: unknown): boolean {
  // Un `DOMException`, que tous les moteurs ne rangent pas parmi les `Error` : son nom suffit.
  const nom =
    typeof error === "object" && error !== null && "name" in error
      ? error.name
      : null;
  return nom === "TimeoutError" || nom === "AbortError";
}

export type AnalyseOptions = {
  magasin: ApprentissageStore;
  queue: WorkQueue;
  /** Null sans modèle configuré : rien n'est analysé. */
  modele: Modele | null;
  config: ApprentissageConfig;
  /** Qui est ce réplica, pour le bail. */
  owner: string;
  /** Combien de conversations un passage offre, et combien il prend. */
  limite?: number;
};

export type RapportAnalyse = {
  offertes: number;
  analysees: number;
  proposees: number;
};

/** Offre les conversations prêtes. Rien quand l'instance est coupée ou au plafond du jour. */
export async function offrirConversations(
  options: AnalyseOptions,
): Promise<number> {
  const { config, magasin, queue } = options;
  if (!config.actif || !options.modele) return 0;
  if (config.analysesParInstance === 0 || config.analysesParPersonne === 0)
    return 0;
  if ((await magasin.analysesDuJourInstance()) >= config.analysesParInstance)
    return 0;
  const pretes = await magasin.conversationsPretes(options.limite ?? 10);
  let offertes = 0;
  for (const conversation of pretes) {
    const reponse = await queue.offer({
      kind: APPRENTISSAGE_KIND,
      key: `${conversation.threadId}:${conversation.messagesPersonne}`,
      payload: {
        threadId: conversation.threadId,
        userId: conversation.userId,
      },
    });
    if (reponse === "queued") offertes++;
  }
  return offertes;
}

/** Prend des conversations offertes et les analyse, une à une. */
export async function analyserConversations(
  options: AnalyseOptions,
): Promise<RapportAnalyse> {
  const { config, magasin, queue, modele, owner } = options;
  const rapport: RapportAnalyse = { offertes: 0, analysees: 0, proposees: 0 };
  const items = await queue.claim({
    kind: APPRENTISSAGE_KIND,
    owner,
    leaseMs: BAIL_MS,
    limit: options.limite ?? 5,
    maxAttempts: TENTATIVES,
  });
  for (const item of items) {
    const payload = item.payload as { threadId?: unknown; userId?: unknown };
    const threadId =
      typeof payload.threadId === "string" ? payload.threadId : null;
    const userId = typeof payload.userId === "string" ? payload.userId : null;
    const finir = () =>
      queue.finish({ kind: APPRENTISSAGE_KIND, key: item.key, owner });
    if (!threadId || !userId || !config.actif || !modele) {
      await finir();
      continue;
    }
    /** Les messages de la personne lus à cette prise, pour noter un échec sans relire. */
    let lus: number | null = null;
    try {
      if (
        (await magasin.analysesDuJourInstance()) >= config.analysesParInstance
      ) {
        // Le plafond de l'instance est atteint : demain, sans compter de tentative.
        await queue.release({
          kind: APPRENTISSAGE_KIND,
          key: item.key,
          owner,
          delayMs: 60 * 60_000,
          reason: "plafond de l'instance atteint",
          uncounted: true,
        });
        continue;
      }
      // Tout est relu ici : interrupteur, propriétaire, membres, inactivité, plafonds de la personne.
      const conversation = await magasin.charger(threadId, userId);
      if (!conversation || conversation.userId !== userId) {
        await finir();
        continue;
      }
      lus = conversation.messagesPersonne;
      const extrait = construireExtrait(conversation.messages);
      const jetonsNuls = { entree: 0, caches: 0, sortie: 0 };
      if (
        extrait.messagesPersonne < MESSAGES_PERSONNE_MIN ||
        extrait.caracteresPersonne < CARACTERES_PERSONNE_MIN
      ) {
        // Trop peu de la personne : noté, pour ne pas y revenir avant qu'elle ait écrit davantage.
        await magasin.noterAnalyse({
          threadId,
          userId,
          messagesPersonne: conversation.messagesPersonne,
          issue: "rien",
          jetons: jetonsNuls,
        });
        await finir();
        continue;
      }
      const titres = await magasin.titresConnus(userId);
      /*
       * Le bail, renouvelé juste avant l'appel : une prise compte jusqu'à cinq conversations, d'une
       * minute d'appel chacune, pour un bail de deux. Perdu, un autre réplica a repris l'élément et
       * c'est lui qui le paie : celui-ci n'appelle pas.
       */
      if (
        !(await queue.renew({
          kind: APPRENTISSAGE_KIND,
          key: item.key,
          owner,
          leaseMs: BAIL_MS,
        }))
      )
        continue;
      const reponse = await modele(extrait.texte, titres);
      if (!reponse) {
        // Pas de clé : rien n'a été envoyé, rien n'est noté.
        await finir();
        continue;
      }
      rapport.analysees++;
      const proposee = reponse.proposition;
      if (!proposee) {
        await magasin.noterAnalyse({
          threadId,
          userId,
          messagesPersonne: conversation.messagesPersonne,
          issue: "rien",
          jetons: reponse.jetons,
        });
      } else if (await magasin.dejaConnue(userId, proposee)) {
        // Le filtre des refus et des doublons, côté serveur.
        await magasin.noterAnalyse({
          threadId,
          userId,
          messagesPersonne: conversation.messagesPersonne,
          issue: "ecartee",
          jetons: reponse.jetons,
        });
      } else {
        await magasin.noterAnalyse({
          threadId,
          userId,
          messagesPersonne: conversation.messagesPersonne,
          issue: "proposee",
          jetons: reponse.jetons,
          proposee,
        });
        rapport.proposees++;
      }
      await finir();
    } catch (error) {
      const raison =
        error instanceof Error ? error.message.slice(0, 200) : "erreur";
      const coupe = delaiDepasse(error);
      if (item.attempts >= TENTATIVES || coupe) {
        /*
         * Dernière tentative, ou un appel coupé par son délai, que le fournisseur a pu facturer :
         * noté, pour compter dans les plafonds et ne pas être repris. Avec le nombre de messages lu à
         * cette prise, ou celui de la clé : relire la conversation réappliquerait toute
         * l'éligibilité, et une conversation reprise ou un plafond atteint entre-temps laisserait
         * l'échec sans trace, réoffert et repayé après la purge.
         */
        const messagesPersonne = lus ?? messagesDeLaCle(item.key);
        if (messagesPersonne !== null)
          await magasin
            .noterAnalyse({
              threadId,
              userId,
              messagesPersonne,
              issue: "echec",
              jetons: { entree: 0, caches: 0, sortie: 0 },
            })
            .catch(() => {});
        if (coupe) {
          await finir().catch(() => false);
          continue;
        }
      }
      await queue.release({
        kind: APPRENTISSAGE_KIND,
        key: item.key,
        owner,
        delayMs: 10 * 60_000,
        reason: raison,
      });
    }
  }
  return rapport;
}

/** Les éléments terminés gardés un jour, ceux abandonnés une semaine. */
export async function oublierAnalysesFinies(queue: WorkQueue): Promise<number> {
  return await queue.purge({
    kind: APPRENTISSAGE_KIND,
    olderThanMs: 7 * 24 * 60 * 60_000,
    finishedOlderThanMs: 24 * 60 * 60_000,
    maxAttempts: TENTATIVES,
  });
}
