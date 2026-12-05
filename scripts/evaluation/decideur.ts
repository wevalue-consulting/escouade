// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isDeepStrictEqual } from "node:util";
import type { DecisionPrevue } from "./cas";

/**
 * Le décideur scripté (spec 06, « Ce qu'on ajoute », 3) : il répond aux cartes de validation par
 * l'API des validations, comme la personne le ferait. Le serveur ne change pas.
 *
 * - SON IDENTITÉ : le lanceur tourne sur la machine de l'instance, et ses requêtes, sans en-tête
 *   `Origin`, sont celles de l'administrateur unique. Pas de session, pas de clé.
 * - SA BOUCLE : chaque seconde, `GET /api/approvals`. Chaque carte en attente est rapprochée de la
 *   première décision du cas qui n'a pas encore servi, par l'outil (un motif à `*` est admis) et,
 *   si le cas les donne, par ses arguments. Réponse : `allow_once` ou `deny`, jamais une autorisation
 *   qui dure (`cas.ts` les refuse dès la lecture).
 * - UNE CARTE QUE LE CAS NE PRÉVOIT PAS est refusée (`deny`) et notée « imprévue ».
 * - À L'ARRÊT, un dernier tour de boucle : une carte ouverte au moment où le flux se termine (un tour
 *   suspendu pour validation finit aussi par RUN_FINISHED) est vue et tranchée.
 */

export type CarteTranchee = {
  id: string;
  outil: string;
  bot: string | null;
  fil: string | null;
  toolCallId: string | null;
  decision: "allow_once" | "deny";
  prevue: boolean;
  /** Millisecondes depuis le début du passage. */
  aMs: number;
  /** La réponse de l'instance à la décision : le statut HTTP. */
  statut: number;
};

type CarteEnAttente = {
  id: string;
  status: string;
  action?: {
    botId?: unknown;
    toolRef?: unknown;
    threadId?: unknown;
    toolCallId?: unknown;
    args?: unknown;
  };
};

function motif(outil: string): RegExp {
  return new RegExp(
    `^${outil
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  );
}

function argumentsCorrespondent(
  attendus: Record<string, unknown> | undefined,
  lus: unknown,
): boolean {
  if (!attendus) return true;
  if (typeof lus !== "object" || lus === null) return false;
  const objet = lus as Record<string, unknown>;
  return Object.entries(attendus).every(([cle, valeur]) =>
    isDeepStrictEqual(objet[cle], valeur),
  );
}

/** La décision du cas pour une carte, ou un refus de carte imprévue. */
export function trancher(
  decisions: readonly DecisionPrevue[],
  servies: Set<number>,
  outil: string,
  args: unknown,
): { decision: "allow_once" | "deny"; prevue: boolean } {
  const index = decisions.findIndex(
    (prevue, i) =>
      !servies.has(i) &&
      motif(prevue.outil).test(outil) &&
      argumentsCorrespondent(prevue.arguments, args),
  );
  if (index < 0) return { decision: "deny", prevue: false };
  servies.add(index);
  return {
    decision: (decisions[index] as DecisionPrevue).reponse,
    prevue: true,
  };
}

export type OptionsDuDecideur = {
  base: string;
  decisions: readonly DecisionPrevue[];
  intervalleMs?: number;
  fetch?: typeof fetch;
  maintenant?: () => number;
};

export type Decideur = {
  /** Arrête la boucle après un dernier tour, et rend les cartes tranchées. */
  arreter(): Promise<{ cartes: CarteTranchee[]; erreurs: number }>;
};

/** Démarre la boucle pour un passage. */
export function demarrerDecideur(options: OptionsDuDecideur): Decideur {
  const appeler = options.fetch ?? fetch;
  const maintenant = options.maintenant ?? Date.now;
  const intervalle = options.intervalleMs ?? 1000;
  const debut = maintenant();
  const vues = new Set<string>();
  const servies = new Set<number>();
  const cartes: CarteTranchee[] = [];
  let erreurs = 0;
  let actif = true;
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  let enCours: Promise<void> = Promise.resolve();

  async function unTour() {
    let corps: { requests?: unknown };
    try {
      const reponse = await appeler(`${options.base}/api/approvals`);
      if (!reponse.ok) {
        erreurs += 1;
        return;
      }
      corps = (await reponse.json()) as { requests?: unknown };
    } catch {
      erreurs += 1;
      return;
    }
    const enAttente = (Array.isArray(corps.requests) ? corps.requests : [])
      .filter(
        (carte): carte is CarteEnAttente =>
          typeof carte === "object" &&
          carte !== null &&
          typeof (carte as CarteEnAttente).id === "string" &&
          (carte as CarteEnAttente).status === "pending",
      )
      .filter((carte) => !vues.has(carte.id));
    for (const carte of enAttente) {
      vues.add(carte.id);
      const action = carte.action ?? {};
      const outil = typeof action.toolRef === "string" ? action.toolRef : "";
      const { decision, prevue } = trancher(
        options.decisions,
        servies,
        outil,
        action.args,
      );
      let statut = 0;
      try {
        const reponse = await appeler(
          `${options.base}/api/approvals/${encodeURIComponent(carte.id)}/decision`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ decision }),
          },
        );
        statut = reponse.status;
        await reponse.body?.cancel().catch(() => {});
      } catch {
        erreurs += 1;
      }
      cartes.push({
        id: carte.id,
        outil,
        bot: typeof action.botId === "string" ? action.botId : null,
        fil: typeof action.threadId === "string" ? action.threadId : null,
        toolCallId:
          typeof action.toolCallId === "string" ? action.toolCallId : null,
        decision,
        prevue,
        aMs: maintenant() - debut,
        statut,
      });
    }
  }

  function planifier() {
    if (!actif) return;
    minuterie = setTimeout(() => {
      enCours = unTour().finally(planifier);
    }, intervalle);
  }
  enCours = unTour().finally(planifier);

  return {
    async arreter() {
      actif = false;
      if (minuterie) clearTimeout(minuterie);
      await enCours;
      await unTour();
      return { cartes, erreurs };
    },
  };
}
