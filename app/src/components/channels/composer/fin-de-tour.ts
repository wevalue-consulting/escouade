// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { TAB_TURN_WINDOW_MS } from "@openbot/shared/file-d-attente";
import { outboxSession } from "./offline-outbox";

/** Le rythme des nouveaux essais, pour un serveur revenu sans que le navigateur dise « en ligne ». */
export const REDIRE_MS = 5_000;

type Envoi = {
  channelId: string;
  busy: boolean;
  turn: string;
};

/** Écoute le retour du réseau. Rend l'arrêt de l'écoute. */
function auRetourDuReseau(run: () => void): () => void {
  window.addEventListener("online", run);
  return () => window.removeEventListener("online", run);
}

/**
 * Escouade (#2122) : « a fini » redit jusqu'à ce que le serveur l'ait reçu.
 *
 * Une coupure du réseau pendant une réponse finit le tour de l'onglet, et l'appel qui le dit se perd
 * avec elle. Le serveur tenait alors la conversation « au travail » jusqu'à la fin de la fenêtre de
 * l'onglet, et le message suivant attendait pour rien.
 *
 * - **Rend la main après le premier essai**, raté ou non : les signaux du tour suivant ne l'attendent
 *   pas (`tabTurnSignals`).
 * - **Redit au retour du réseau**, et toutes les {@link REDIRE_MS}. Au-delà de la fenêtre de l'onglet
 *   (`TAB_TURN_WINDOW_MS`), le serveur a oublié ce tour : plus rien à dire.
 * - **Avant le « travaille » d'un tour suivant** dans la même conversation : arrivé après lui, « a fini »
 *   éteindrait le point « au travail » de ce tour.
 * - **Jamais sous une autre session** (#1101) : rien d'une personne ne part après sa déconnexion.
 *
 * `envoyer` rend vrai quand le serveur a répondu, refus compris, et faux ou une erreur sinon.
 */
export function redireLaFin(
  envoyer: (envoi: Envoi) => Promise<boolean>,
  options: {
    maintenant?: () => number;
    dans?: (run: () => void, ms: number) => () => void;
    auRetour?: (run: () => void) => () => void;
  } = {},
): (channelId: string, busy: boolean, turn: string) => Promise<void> {
  const maintenant = options.maintenant ?? (() => performance.now());
  const dans =
    options.dans ??
    ((run, ms) => {
      const minuteur = setTimeout(run, ms);
      return () => clearTimeout(minuteur);
    });
  const auRetour = options.auRetour ?? auRetourDuReseau;
  /** Les fins que le serveur n'a pas reçues, par tour. */
  const perdues = new Map<
    string,
    { channelId: string; session: number; jusqua: number }
  >();
  let enCours: Promise<void> | undefined;
  let arreter: (() => void) | undefined;

  const recu = (envoi: Envoi) => envoyer(envoi).catch(() => false);

  const passer = async () => {
    for (const [turn, fin] of [...perdues]) {
      if (fin.session !== outboxSession() || maintenant() >= fin.jusqua) {
        perdues.delete(turn);
        continue;
      }
      if (await recu({ channelId: fin.channelId, busy: false, turn }))
        perdues.delete(turn);
    }
  };
  /** Un passage à la fois : le retour du réseau et le minuteur peuvent tomber ensemble. */
  const redire = (): Promise<void> => {
    enCours ??= passer().finally(() => {
      enCours = undefined;
      attendre();
    });
    return enCours;
  };
  const attendre = () => {
    arreter?.();
    arreter = undefined;
    if (perdues.size === 0) return;
    const run = () => void redire();
    const minuteur = dans(run, REDIRE_MS);
    const ecoute = auRetour(run);
    arreter = () => {
      minuteur();
      ecoute();
    };
  };

  return async (channelId, busy, turn) => {
    if (busy) {
      const session = outboxSession();
      if ([...perdues.values()].some((fin) => fin.channelId === channelId))
        await redire();
      if (session === outboxSession()) await recu({ channelId, busy, turn });
      return;
    }
    const fin = {
      channelId,
      session: outboxSession(),
      jusqua: maintenant() + TAB_TURN_WINDOW_MS,
    };
    if (await recu({ channelId, busy, turn })) return;
    perdues.set(turn, fin);
    attendre();
  };
}
