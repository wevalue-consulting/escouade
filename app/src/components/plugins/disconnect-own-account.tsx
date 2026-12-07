// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import {
  disconnectConfirmation,
  disconnectOutcome,
} from "@/lib/plugins/disconnect-words";
import { disconnectConnectionMutationOptions } from "@/lib/plugins/mutations";
import type { DisconnectRevocation } from "@/lib/plugins/queries";

/**
 * Escouade (#75, #464) : la confirmation de la déconnexion d'un connecteur OAuth personnel, avec la
 * déconnexion elle-même.
 *
 * UNE SEULE, pour les deux pages qui montrent « Votre compte » : la page de l'application d'une
 * personne (`connections.$key.tsx`), et la page d'administration du connecteur (`plugin-page.tsx`),
 * où l'administrateur voit son propre compte. Le texte et la route sont les mêmes partout ; seule la
 * page dit, à sa place, ce que la déconnexion a fait (`onDisconnected`).
 *
 * Elle dit ce que le fournisseur révoque, ou ce qui reste à faire chez lui, avant que la personne ne
 * confirme. La sortie sûre (Annuler) prend le focus. Un refus du serveur est dit dans le dialogue,
 * où la personne a demandé ; il reste ouvert tant que la demande est en cours. Fermer efface le
 * refus précédent.
 */
export function DisconnectOwnAccountDialog({
  connector,
  open,
  onOpenChange,
  onDisconnected,
}: {
  connector: {
    key: string;
    title: string;
    vendor: string;
    disconnect?: DisconnectRevocation | null;
  };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ce que la déconnexion a fait, en une phrase, pour la page qui l'a demandée. */
  onDisconnected: (said: string) => void;
}) {
  const queryClient = useQueryClient();
  const disconnect = useMutation(
    disconnectConnectionMutationOptions(queryClient),
  );
  const keepFocus = useRef<HTMLButtonElement>(null);
  const close = () => {
    disconnect.reset();
    onOpenChange(false);
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (disconnect.isPending) return;
        if (next) onOpenChange(true);
        else close();
      }}
      open={open}
    >
      <DialogContent initialFocus={keepFocus}>
        <DialogHeader>
          <DialogTitle>
            {t(
              `Déconnecter votre compte ${connector.title} ?`,
              `Disconnect your ${connector.title} account?`,
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 text-sm">
          <p>{disconnectConfirmation(connector, connector.disconnect)}</p>
          {disconnect.error ? (
            <p className="mt-2 text-destructive" role="alert">
              {disconnect.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={disconnect.isPending}
            onClick={close}
            ref={keepFocus}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={disconnect.isPending}
            onClick={() =>
              disconnect.mutate(connector.key, {
                onSuccess: (outcome) => {
                  onDisconnected(disconnectOutcome(connector, outcome));
                  close();
                },
              })
            }
            size="sm"
            type="button"
            variant="destructive"
          >
            {disconnect.isPending
              ? t("Déconnexion…", "Disconnecting…")
              : t("Déconnecter", "Disconnect")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
