// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { AbstractAgent } from "@copilotkit/react-core/v2";
import {
  lirePiecesEcartees,
  type PieceEcartee,
  type PiecesEcartees,
} from "@openbot/shared/pieces-ecartees";
import type { RefusalPlace } from "@openbot/shared/provider-refusal";
import { useCallback, useEffect, useState } from "react";
import { locale, t } from "@/lib/i18n";

/**
 * Escouade (#1838) : les pièces jointes que le dernier tour terminé ou en cours n'a pas envoyées au
 * collègue IA, ou null quand elles sont toutes parties.
 *
 * L'état du dernier tour, pas une ligne par tour : tant que la liste ne change pas, l'avis reste tel
 * quel, et un lecteur d'écran ne le relit pas. Il n'est pas retiré au début d'un tour, mais à sa fin
 * si ce tour n'a rien écarté. Un tour en échec ne dit rien des pièces : l'avis d'avant reste.
 *
 * Rejoindre le fil rejoue les évènements de chaque tour gardé : l'avis revient donc après un
 * rechargement, à condition que cet abonnement soit posé avant la jonction. Rend aussi de quoi oublier
 * l'avis, pour un rejeu coupé avant le dernier tour.
 */
export function usePiecesEcartees(
  agent: Pick<AbstractAgent, "subscribe">,
): [ecartees: PiecesEcartees | null, oublier: () => void] {
  const [ecartees, setEcartees] = useState<PiecesEcartees | null>(null);
  useEffect(() => {
    let dites = false;
    const abonnement = agent.subscribe?.({
      onRunStartedEvent: () => {
        dites = false;
      },
      onCustomEvent: ({ event }) => {
        const lues = lirePiecesEcartees(event);
        if (!lues) return;
        dites = true;
        setEcartees(lues);
      },
      onRunFinishedEvent: () => {
        if (!dites) setEcartees(null);
      },
    });
    return () => abonnement?.unsubscribe();
  }, [agent]);
  const oublier = useCallback(() => setEcartees(null), []);
  return [ecartees, oublier];
}

function nommer({ nom, nombre, precedent }: PieceEcartee): string {
  if (nom === undefined)
    return nombre === 1
      ? t("une pièce sans nom", "an unnamed file")
      : t(`${nombre} pièces sans nom`, `${nombre} unnamed files`);
  const cite = t(`« ${nom} »`, `"${nom}"`);
  if (precedent)
    return nombre === 1
      ? t(`${cite} (envoi précédent)`, `${cite} (sent earlier)`)
      : t(
          `${cite} (${nombre} envois précédents)`,
          `${cite} (${nombre} sent earlier)`,
        );
  return nombre === 1
    ? cite
    : t(`${cite} (${nombre} fichiers)`, `${cite} (${nombre} files)`);
}

/**
 * Ce que la personne lit : quelles pièces, pourquoi, et quoi faire.
 *
 * Quand une pièce du même nom part avec le tour, le serveur ne sait pas si c'est la même, jointe de
 * nouveau, ou une autre : une capture collée s'appelle toujours `image.png`. Le conseil devient alors
 * une condition, vraie dans les deux cas, au lieu de disparaître.
 */
export function avisPiecesEcartees(
  { pieces, total, limitBytes }: PiecesEcartees,
  place: RefusalPlace,
): string {
  const sujet = place === "subject";
  const autres = total - pieces.reduce((somme, p) => somme + p.nombre, 0);
  const haut = sujet
    ? "plus haut dans le sujet"
    : "plus haut dans la conversation";
  const liste = new Intl.ListFormat(locale(), { type: "conjunction" }).format([
    ...pieces.map(nommer),
    ...(autres === 1
      ? [t(`une autre ${haut}`, "one more above")]
      : autres > 1
        ? [t(`${autres} autres ${haut}`, `${autres} more above`)]
        : []),
  ]);
  const mo = Math.round(limitBytes / (1024 * 1024));
  const constat = t(
    `${sujet ? "Ce sujet" : "Cette conversation"} dépasse ${mo} Mo de pièces jointes : le collègue IA ne reçoit plus ${liste}.`,
    `This ${sujet ? "topic" : "conversation"} has more than ${mo} MB of attachments: the Bot no longer receives ${liste}.`,
  );
  const seule = total === 1;
  const joindre =
    autres <= 0 && pieces.every((piece) => piece.precedent)
      ? t(
          `Si votre question porte sur ${seule ? "cet envoi" : "l'un de ces envois"}, joignez le fichier de nouveau`,
          `If your question is about ${seule ? "that earlier file" : "one of those earlier files"}, attach it again`,
        )
      : seule
        ? t(
            "Pour en reparler, joignez-la de nouveau",
            "To discuss it, attach it again",
          )
        : t(
            "Pour en reparler, joignez de nouveau celles qu'il vous faut",
            "To discuss them, attach the ones you need again",
          );
  const ailleurs = sujet
    ? t(
        ", ou commencez un nouveau sujet avec les seules pièces utiles",
        ", or start a new topic with only the files you need",
      )
    : "";
  return `${constat} ${joindre}${ailleurs}.`;
}
