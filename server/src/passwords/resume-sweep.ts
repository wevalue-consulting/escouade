// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1856) : LA REPRISE D'UN TOUR QUI ATTENDAIT UNE CONNEXION À UN SITE.
 *
 * Un tour sans écran s'arrête sur une connexion (`computer_request_sign_in`), et reprend quand la
 * demande est close : connectée, annulée ou échue. Il reprenait dans la requête même de la personne.
 * Deux défauts : elle attendait la fin de la réponse pour voir sa connexion faite ; et pendant un
 * autre tour de la conversation, le verrou refusait la reprise, qui était notée au journal et jamais
 * retentée.
 *
 * La reprise est écrite dans la transaction qui clôt la demande (`resume-queue.ts`), et faite par la
 * boucle commune (`work/reprise-d-une-attente.ts`). La ligne de file ne porte que la personne et la
 * demande. Ce que lit le collègue IA est relu sur la demande (`signInToolResult`), qui ne porte ni
 * identifiant ni mot de passe.
 */
import { z } from "zod";
import { connexionNonRepriseParce } from "../people/ecart";
import type { WorkQueue } from "../work/queue";
import {
  createRepriseTick,
  type DependancesDeReprise,
  purgerLesReprises,
} from "../work/reprise-d-une-attente";
import { SIGN_IN_RESUME_KIND } from "./resume-queue";
import { signInToolResult } from "./service";
import type { PasswordStore } from "./types";

const payloadSchema = z.object({
  ownerUserId: z.string().min(1),
  requestId: z.string().min(1),
});

export const NON_REPRISE =
  "Je n'ai pas pu reprendre mon travail après la demande de connexion. Demandez-moi de continuer.";
export const REPRISE_COUPEE =
  "J'ai été interrompu en reprenant mon travail après la demande de connexion. Une partie est peut-être déjà faite : vérifiez avant de me la redemander.";
export const REPRISE_AU_DELAI =
  "J'ai repris mon travail après la demande de connexion, mais le délai a expiré avant la fin. Certaines actions ont pu aboutir.";

export const purgeSettledSignInResumes = (queue: Pick<WorkQueue, "purge">) =>
  purgerLesReprises(queue, SIGN_IN_RESUME_KIND);

export function createSignInResumeTick(
  deps: DependancesDeReprise & { requests: Pick<PasswordStore, "request"> },
): () => Promise<void> {
  return createRepriseTick(deps, {
    kind: SIGN_IN_RESUME_KIND,
    champ: "signInRequestId",
    nom: "sign-in",
    work: "sign_in_resume",
    textes: {
      nonReprise: NON_REPRISE,
      coupee: REPRISE_COUPEE,
      auDelai: REPRISE_AU_DELAI,
    },
    raisons: {
      coupee:
        "The turn resumed after the sign-in was cut off partway through, by a restart or a crash, and is never run again.",
      conversationPartie:
        "The conversation is gone, so the work was not picked up after the sign-in.",
      demandePartie: "The sign-in request is gone, so nothing was picked up.",
      ecart: connexionNonRepriseParce,
    },
    lire: async (item) => {
      const { ownerUserId, requestId } = payloadSchema.parse(item.payload);
      const request = await deps.requests.request(ownerUserId, requestId);
      if (!request?.continuation) return null;
      return {
        id: request.id,
        ownerUserId: request.ownerUserId,
        botId: request.botId,
        continuation: request.continuation,
        resultat: () => JSON.stringify(signInToolResult(request)),
      };
    },
  });
}
