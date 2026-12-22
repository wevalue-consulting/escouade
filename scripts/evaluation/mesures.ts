// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { SQL } from "bun";
// Par son chemin, pas `@openbot/shared` : la racine du dépôt n'est pas un espace de travail qui en
// dépend, et dans l'image le lanceur tourne depuis `/app/scripts/evaluation`, à côté de `/app/shared`.
import {
  readSubagentResult,
  SUBAGENT_TOOL,
  subagentThreadId,
} from "../../shared/subagent";
import { type Usage, usageDe } from "./tour";

/**
 * Ce que le lanceur lit après un passage (spec 06, « Les mesures ») : le livrable et les jetons en
 * base, la part en cache et le raisonnement des spécialistes dans `local_thread_runs.events`, les
 * refus du fournisseur dans le journal du serveur. Et la remise à zéro entre deux passages.
 *
 * LA BASE EST CELLE DE L'INSTANCE JETABLE. Une erreur de la base n'est jamais recopiée : elle peut
 * porter l'adresse de connexion et son mot de passe. Le lanceur dit quelle lecture a échoué, pas
 * pourquoi.
 */

/** L'administrateur unique d'une instance en mode un seul administrateur (`server/src/auth/dev-actor.ts`). */
export const ADMINISTRATEUR_UNIQUE = "dev-local-user";

export type LigneDeJetons = {
  agent: string;
  mesure: "mesure" | "inconnu";
  entree: number;
  sortie: number;
  lignes: number;
};

export type RemiseAZero = {
  memoires: number;
  sources: number;
  suivis: number;
  objectifs: number;
  taches: number;
};

/** Ce que le lanceur demande à la base. Une fausse base le remplace dans les tests. */
export interface Base {
  /** Le run est-il écrit (`local_thread_runs`) ? Attend au plus `delaiMs`. */
  attendreRun(fil: string, run: string, delaiMs: number): Promise<boolean>;
  /** Les messages du fil (`local_threads.messages`), ou null s'il n'existe pas. */
  messages(fil: string): Promise<unknown[] | null>;
  /** Les événements des runs du fil, dans l'ordre. */
  evenements(fil: string): Promise<unknown[][]>;
  /** Les jetons de ces fils depuis `depuis`, par collègue et par mesure. */
  jetonsDesFils(
    fils: readonly string[],
    depuis: Date,
  ): Promise<LigneDeJetons[]>;
  /** Tous les jetons d'une personne dans la fenêtre : le filet du plafond. */
  jetonsDeLaFenetre(
    personne: string,
    depuis: Date,
    jusqua: Date,
  ): Promise<{
    entree: number;
    sortie: number;
    inconnus: number;
    lignes: number;
  }>;
  /** Vide la mémoire, les suivis, les objectifs et les tâches programmées d'une personne. */
  remettreAZero(personne: string): Promise<RemiseAZero>;
  fermer(): Promise<void>;
}

export class LectureImpossible extends Error {
  override name = "LectureImpossible";
}

async function lire<T>(quoi: string, lecture: () => Promise<T>): Promise<T> {
  try {
    return await lecture();
  } catch {
    throw new LectureImpossible(`lecture de la base impossible : ${quoi}`);
  }
}

function entier(valeur: unknown): number {
  const n = typeof valeur === "string" ? Number(valeur) : valeur;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/** La base de l'instance, par le client SQL de Bun. */
export function baseSql(url: string): Base {
  const sql = new SQL({ url, max: 2 });
  return {
    async attendreRun(fil, run, delaiMs) {
      const limite = Date.now() + delaiMs;
      while (true) {
        const lignes = await lire(
          "runs du fil",
          () =>
            sql`SELECT 1 FROM local_thread_runs WHERE thread_id = ${fil} AND run_id = ${run} LIMIT 1`,
        );
        if (lignes.length > 0) return true;
        if (Date.now() >= limite) return false;
        await Bun.sleep(500);
      }
    },
    async messages(fil) {
      const lignes = await lire(
        "messages du fil",
        () => sql`SELECT messages FROM local_threads WHERE id = ${fil}`,
      );
      const brut = lignes[0]?.messages;
      if (brut === undefined) return null;
      const lu: unknown = typeof brut === "string" ? JSON.parse(brut) : brut;
      return Array.isArray(lu) ? lu : [];
    },
    async evenements(fil) {
      const lignes = await lire(
        "événements du fil",
        () =>
          sql`SELECT events FROM local_thread_runs WHERE thread_id = ${fil} ORDER BY created_at`,
      );
      return lignes.map((ligne: { events: unknown }) => {
        const lu: unknown =
          typeof ligne.events === "string"
            ? JSON.parse(ligne.events)
            : ligne.events;
        return Array.isArray(lu) ? lu : [];
      });
    },
    async jetonsDesFils(fils, depuis) {
      if (fils.length === 0) return [];
      const lignes = await lire(
        "jetons des fils",
        () =>
          sql`SELECT agent_id, mesure,
              coalesce(sum(jetons_entree), 0) AS entree,
              coalesce(sum(jetons_sortie), 0) AS sortie,
              count(*) AS lignes
            FROM consommation_jetons
            WHERE agent_id <> 'channel.summary' AND thread_id IN ${sql(fils as string[])} AND created_at >= ${depuis}
            GROUP BY agent_id, mesure`,
      );
      return lignes.map((ligne: Record<string, unknown>) => ({
        agent: String(ligne.agent_id),
        mesure: ligne.mesure === "inconnu" ? "inconnu" : "mesure",
        entree: entier(ligne.entree),
        sortie: entier(ligne.sortie),
        lignes: entier(ligne.lignes),
      }));
    },
    async jetonsDeLaFenetre(personne, depuis, jusqua) {
      const [ligne] = await lire(
        "jetons de la fenêtre",
        () =>
          sql`SELECT coalesce(sum(jetons_entree), 0) AS entree,
              coalesce(sum(jetons_sortie), 0) AS sortie,
              count(*) FILTER (WHERE mesure = 'inconnu') AS inconnus,
              count(*) AS lignes
            FROM consommation_jetons
            WHERE agent_id <> 'channel.summary' AND user_id = ${personne} AND created_at >= ${depuis} AND created_at <= ${jusqua}`,
      );
      return {
        entree: entier(ligne?.entree),
        sortie: entier(ligne?.sortie),
        inconnus: entier(ligne?.inconnus),
        lignes: entier(ligne?.lignes),
      };
    },
    async remettreAZero(personne) {
      const compte = await lire("remise à zéro", () =>
        sql.begin(async (tx) => {
          const memoires =
            await tx`DELETE FROM personal_memories WHERE owner_user_id = ${personne} RETURNING 1`;
          const sources =
            await tx`DELETE FROM memory_sources WHERE owner_user_id = ${personne} RETURNING 1`;
          const suivis =
            await tx`DELETE FROM work_items WHERE kind = 'bot.wakeup' AND finished_at IS NULL AND payload->>'ownerUserId' = ${personne} RETURNING 1`;
          const objectifs =
            await tx`DELETE FROM responsibilities WHERE owner_user_id = ${personne} RETURNING 1`;
          const taches =
            await tx`DELETE FROM routines WHERE owner_user_id = ${personne} RETURNING 1`;
          return {
            memoires: memoires.length,
            sources: sources.length,
            suivis: suivis.length,
            objectifs: objectifs.length,
            taches: taches.length,
          };
        }),
      );
      const [reste] = await lire(
        "vérification de la remise à zéro",
        () =>
          sql`SELECT
              (SELECT count(*) FROM personal_memories WHERE owner_user_id = ${personne}) +
              (SELECT count(*) FROM memory_sources WHERE owner_user_id = ${personne}) +
              (SELECT count(*) FROM work_items WHERE kind = 'bot.wakeup' AND finished_at IS NULL AND payload->>'ownerUserId' = ${personne}) +
              (SELECT count(*) FROM responsibilities WHERE owner_user_id = ${personne}) +
              (SELECT count(*) FROM routines WHERE owner_user_id = ${personne}) AS reste`,
      );
      if (entier(reste?.reste) !== 0)
        throw new LectureImpossible(
          "la remise à zéro n'a pas tout retiré : un tour tourne encore",
        );
      return compte;
    },
    async fermer() {
      await sql.close({ timeout: 5 }).catch(() => {});
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Le livrable et les consultations, lus dans les messages du fil.
 * ---------------------------------------------------------------------------------------------- */

function texteDuContenu(contenu: unknown): string {
  if (typeof contenu === "string") return contenu;
  if (Array.isArray(contenu))
    return contenu
      .map((partie) =>
        typeof partie === "object" &&
        partie !== null &&
        (partie as { type?: unknown }).type === "text" &&
        typeof (partie as { text?: unknown }).text === "string"
          ? (partie as { text: string }).text
          : "",
      )
      .join("");
  return "";
}

/** Le livrable : le dernier message du collègue appelé qui porte du texte. */
export function livrableDesMessages(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as { role?: unknown; content?: unknown };
    if (message?.role !== "assistant") continue;
    const texte = texteDuContenu(message.content).trim();
    if (texte) return texte;
  }
  return "";
}

export type AppelEnBase = {
  toolCallId: string;
  arguments: string;
  resultat: string | null;
};

/** Les appels à `run_subagent` d'un fil, avec leur résultat, lus dans ses messages. */
export function appelsDesMessages(messages: readonly unknown[]): AppelEnBase[] {
  const appels = new Map<string, AppelEnBase>();
  for (const brut of messages) {
    const message = brut as {
      role?: unknown;
      toolCalls?: unknown;
      toolCallId?: unknown;
      content?: unknown;
    };
    if (message?.role === "assistant" && Array.isArray(message.toolCalls))
      for (const appel of message.toolCalls as {
        id?: unknown;
        function?: { name?: unknown; arguments?: unknown };
      }[])
        if (
          typeof appel?.id === "string" &&
          appel.function?.name === SUBAGENT_TOOL
        )
          appels.set(appel.id, {
            toolCallId: appel.id,
            arguments:
              typeof appel.function.arguments === "string"
                ? appel.function.arguments
                : JSON.stringify(appel.function.arguments ?? {}),
            resultat: null,
          });
    if (message?.role === "tool" && typeof message.toolCallId === "string") {
      const appel = appels.get(message.toolCallId);
      if (appel) appel.resultat = texteDuContenu(message.content);
    }
  }
  return [...appels.values()];
}

/** Les noms d'outils appelés dans les messages d'un fil (pour compter les écritures). */
export function outilsDesMessages(
  messages: readonly unknown[],
): { nom: string; toolCallId: string }[] {
  const outils: { nom: string; toolCallId: string }[] = [];
  for (const brut of messages) {
    const message = brut as { role?: unknown; toolCalls?: unknown };
    if (message?.role !== "assistant" || !Array.isArray(message.toolCalls))
      continue;
    for (const appel of message.toolCalls as {
      id?: unknown;
      function?: { name?: unknown };
    }[])
      if (typeof appel?.function?.name === "string")
        outils.push({
          nom: appel.function.name,
          toolCallId: typeof appel.id === "string" ? appel.id : "",
        });
  }
  return outils;
}

export type EtatDeConsultation =
  | "rendue"
  | "délai"
  | "quota"
  | "arrêtée"
  | "refusée"
  | "autre échec"
  | "sans résultat";

/**
 * L'état d'une consultation ou d'un sous-agent, d'après le résultat de `run_subagent` (textes de
 * `server/src/agents/equipe.ts`, `echecs`) : rendue, délai, quota, arrêtée avant une validation,
 * refusée avant de partir, autre échec.
 */
export function etatDeConsultation(resultat: string | null): {
  etat: EtatDeConsultation;
  collegue: string | null;
  fil: string | null;
} {
  if (resultat === null)
    return { etat: "sans résultat", collegue: null, fil: null };
  const lu = readSubagentResult(resultat);
  if (!lu) return { etat: "refusée", collegue: null, fil: null };
  const collegue = lu.colleague?.id ?? null;
  if ("answer" in lu) return { etat: "rendue", collegue, fil: lu.threadId };
  if ("handedBack" in lu)
    return { etat: "arrêtée", collegue, fil: lu.threadId };
  const personne = (lu.personne ?? "").toLowerCase();
  const etat: EtatDeConsultation = personne.includes("n'a pas répondu")
    ? "délai"
    : personne.includes("quota")
      ? "quota"
      : "autre échec";
  return { etat, collegue, fil: lu.threadId };
}

/** Le collègue nommé dans les arguments d'un appel à `run_subagent`, s'il y en a un. */
export function collegueDesArguments(argumentsDeLAppel: string): string | null {
  try {
    const lu: unknown = JSON.parse(argumentsDeLAppel);
    const collegue = (lu as { colleague?: unknown })?.colleague;
    return typeof collegue === "string" && collegue ? collegue : null;
  } catch {
    return null;
  }
}

export type FilDeSousAgent = {
  fil: string;
  parent: string;
  toolCallId: string;
  collegue: string | null;
  etat: EtatDeConsultation;
  profondeur: number;
};

/**
 * Les fils de tous les appels à `run_subagent` d'un passage, en descendant d'un fil à l'autre (trois
 * niveaux au plus) : les consultations du chef, et les sous-agents du collègue seul. Leur fil est
 * `subagentThreadId(fil, toolCallId)` (`shared/subagent.ts`).
 */
export async function filsDesSousAgents(
  base: Pick<Base, "messages">,
  fil: string,
  messages: readonly unknown[],
  profondeur = 1,
): Promise<FilDeSousAgent[]> {
  if (profondeur > 3) return [];
  const trouves: FilDeSousAgent[] = [];
  for (const appel of appelsDesMessages(messages)) {
    const sousFil = await subagentThreadId(fil, appel.toolCallId);
    const lu = etatDeConsultation(appel.resultat);
    trouves.push({
      fil: sousFil,
      parent: fil,
      toolCallId: appel.toolCallId,
      collegue: lu.collegue ?? collegueDesArguments(appel.arguments),
      etat: lu.etat,
      profondeur,
    });
    const sousMessages = await base.messages(sousFil);
    if (sousMessages)
      trouves.push(
        ...(await filsDesSousAgents(
          base,
          sousFil,
          sousMessages,
          profondeur + 1,
        )),
      );
  }
  return trouves;
}

/** La part en cache et le raisonnement lus sur les fins de run d'un fil (relayées exclues). */
export function usageDesEvenements(runs: readonly unknown[][]): Usage | null {
  let total: Usage | null = null;
  for (const evenements of runs)
    for (const brut of evenements) {
      const evenement = brut as Record<string, unknown>;
      if (evenement?.type !== "RUN_FINISHED" && evenement?.type !== "RUN_ERROR")
        continue;
      if (
        typeof evenement.subagentRunId === "string" &&
        evenement.subagentRunId
      )
        continue;
      const usage = usageDe(evenement);
      if (!usage) continue;
      // Par `as` : sans lui, TypeScript garde le `null` du départ et ne voit pas la boucle.
      const avant = total as Usage | null;
      total = {
        entree: somme(avant?.entree, usage.entree),
        sortie: somme(avant?.sortie, usage.sortie),
        cache: somme(avant?.cache, usage.cache),
        raisonnement: somme(avant?.raisonnement, usage.raisonnement),
      };
    }
  return total;
}

function somme(a: number | null | undefined, b: number | null): number | null {
  return (a ?? null) === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

/* ------------------------------------------------------------------------------------------------
 * Les refus du fournisseur.
 * ---------------------------------------------------------------------------------------------- */

/** Les `kind` d'un refus (`server/src/agents/provider-refusal.ts`). */
export const GENRES_DE_REFUS = [
  "key",
  "billing",
  "rate_limit",
  "model",
  "too_many_tools",
  "too_long",
  "too_large",
  "image",
  "too_many_images",
  "provider_down",
  "other",
] as const;
export type GenreDeRefus = (typeof GENRES_DE_REFUS)[number];

export type RefusLu = {
  genre: GenreDeRefus;
  bot: string | null;
  statut: number | null;
  /** D'où vient le signal : le journal du serveur, sûr, ou la phrase d'un RUN_ERROR. */
  source: "journal" | "flux";
};

function estGenre(valeur: unknown): valeur is GenreDeRefus {
  return (
    typeof valeur === "string" &&
    (GENRES_DE_REFUS as readonly string[]).includes(valeur)
  );
}

/**
 * Les lignes `model-provider-refused` du journal du serveur écrites depuis `octet`. Ne garde que le
 * genre, le collègue et le statut : jamais le texte du fournisseur. Rend aussi l'octet où reprendre :
 * une ligne pas encore finie sera relue au passage suivant.
 */
export function lireRefusDuJournal(
  chemin: string,
  octet: number,
): { refus: RefusLu[]; octet: number } {
  let taille: number;
  try {
    taille = statSync(chemin).size;
  } catch {
    return { refus: [], octet };
  }
  if (taille <= octet) return { refus: [], octet: taille < octet ? 0 : octet };
  const tampon = Buffer.alloc(taille - octet);
  const fd = openSync(chemin, "r");
  try {
    readSync(fd, tampon, 0, tampon.length, octet);
  } finally {
    closeSync(fd);
  }
  const dernier = tampon.lastIndexOf(0x0a);
  if (dernier < 0) return { refus: [], octet };
  const texte = tampon.subarray(0, dernier).toString("utf8");
  const refus: RefusLu[] = [];
  for (const ligne of texte.split("\n")) {
    const debut = ligne.indexOf("{");
    if (debut < 0 || !ligne.includes("model-provider-refused")) continue;
    try {
      const lu = JSON.parse(ligne.slice(debut)) as Record<string, unknown>;
      if (lu.type !== "model-provider-refused" || !estGenre(lu.kind)) continue;
      refus.push({
        genre: lu.kind,
        bot: typeof lu.bot === "string" ? lu.bot : null,
        statut: typeof lu.status === "number" ? lu.status : null,
        source: "journal",
      });
    } catch {
      // Une ligne qui n'est pas du JSON n'est pas un refus.
    }
  }
  return { refus, octet: octet + dernier + 1 };
}

/**
 * Le genre d'un refus d'après la phrase que la personne lit (`refusalSentence`), quand le RUN_ERROR
 * du collègue appelé en porte une. Le journal reste le signal sûr ; ceci le recoupe.
 */
export function genreDeLaPhrase(message: string): GenreDeRefus | null {
  const phrases: [GenreDeRefus, RegExp][] = [
    ["key", /didn't accept (?:the API key|your sign-in)/],
    ["billing", /is out of credit or has reached its spending limit/],
    ["rate_limit", /is limiting how many requests/],
    ["model", /doesn't offer the model this Bot uses/],
    ["too_many_tools", /has more tools than the model accepts/],
    ["too_long", /conversation is too long for the model/],
    ["too_large", /because it was too large/],
    ["image", /because this model can't read images/],
    ["too_many_images", /has more images than the model accepts/],
    ["provider_down", /is having problems right now/],
    ["other", /turned down the request\. Try again/],
  ];
  return phrases.find(([, motif]) => motif.test(message))?.[0] ?? null;
}

/** Le refus du budget journalier de l'instance (`server/src/consommation/budget.ts`). */
export function estRefusDuBudget(message: string | null): boolean {
  return (
    message !== null &&
    /plafond de [\d\s  .,]+ jetons sur 24 heures glissantes/.test(message)
  );
}

/* ------------------------------------------------------------------------------------------------
 * Le coût.
 * ---------------------------------------------------------------------------------------------- */

/** Dollars par million de jetons : entrée, sortie, entrée lue en cache. */
export type Prix = { entree: number; sortie: number; cache: number };

/** Toute l'entrée au prix plein : la borne haute, ce que la table permet (spec 06). */
export function coutHaut(entree: number, sortie: number, prix: Prix): number {
  return (entree * prix.entree + sortie * prix.sortie) / 1_000_000;
}

/** Avec la part en cache, quand elle est connue. */
export function coutAvecCache(
  entree: number,
  sortie: number,
  cache: number,
  prix: Prix,
): number {
  const enCache = Math.min(cache, entree);
  return (
    ((entree - enCache) * prix.entree +
      enCache * prix.cache +
      sortie * prix.sortie) /
    1_000_000
  );
}
