// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { IconWifiOff } from "@tabler/icons-react";
import { t } from "@/lib/i18n";
import { useOnline } from "@/lib/online";

/**
 * Escouade (#527) : le bandeau « hors ligne », au-dessus de la zone de saisie d'une conversation.
 *
 * CE QU'IL DIT EST CE QUE FAIT L'APPLICATION, tant que la page reste ouverte :
 * - dans une conversation, un message écrit hors ligne attend dans la file, marqué « Pas encore
 *   envoyé », et va au serveur au retour du réseau (`conversation-view.tsx`). Si la personne ouvre une autre
 *   conversation avant, la file est confiée à `composer/offline-outbox.ts`, et part de là dans sa
 *   conversation (#555) ;
 * - sur l'écran d'une nouvelle conversation, la création de la conversation attend le réseau
 *   (TanStack Query met ses envois en pause hors ligne), puis le premier message part.
 * RÉSEAU REVENU, IL RESTE TANT QUE LE SERVEUR N'A PAS TOUT (`unsent`, #2116) : il disparaissait alors que
 * rien n'était parti, et la personne rechargeait la page.
 *
 * Fermer ou recharger l'onglet perd ce qui attend : rien n'est gardé côté serveur avant l'envoi. D'où
 * « si cette page reste ouverte ». Avant #555, le bandeau disait « si vous restez dans cette
 * conversation » : ouvrir une autre conversation perdait la file.
 *
 * ANNONCÉ POLIMENT. La région `status` est toujours dans la page, vide en ligne, pour qu'un lecteur
 * d'écran lise le bandeau quand il paraît : une région créée avec son texte n'est pas toujours lue.
 * JAMAIS MASQUÉE QUAND ELLE EST VIDE : `display: none` la sortirait de l'arbre d'accessibilité, et
 * elle y entrerait déjà remplie, ce qui revient au même. Vide, elle ne mesure rien : la marge est
 * sur le paragraphe. Rien ne se perd hors ligne, d'où `status` et non `alert`. Une seule région par
 * écran : le bandeau n'est posé qu'ici, une fois par conversation.
 */
export function OfflineNotice({ unsent = false }: { unsent?: boolean }) {
  const online = useOnline();
  return (
    <div data-slot="offline-notice" role="status">
      {online && !unsent ? null : (
        <p className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-foreground text-sm">
          <IconWifiOff aria-hidden className="size-4 shrink-0" />
          {online
            ? t(
                "Vos messages ne sont pas encore envoyés. Ils partiront dès que possible, si cette page reste ouverte.",
                "Your messages haven't been sent yet. They'll go as soon as possible, as long as this page stays open.",
              )
            : t(
                "Vous êtes hors ligne. Vos messages partiront au retour du réseau, si cette page reste ouverte.",
                "You're offline. Your messages will be sent when you're back online, as long as this page stays open.",
              )}
        </p>
      )}
    </div>
  );
}

/** Ce qu'attend un message de groupe qui n'est pas parti : le réseau, et non le collègue IA. */
export function waitingForNetwork(): string {
  return t("En attente du réseau", "Waiting for the network");
}

/** Escouade (#2116) : l'état d'un message que le serveur n'a pas accepté, réseau revenu ou non. */
export function notSentYet(): string {
  return t("Pas encore envoyé", "Not sent yet");
}
