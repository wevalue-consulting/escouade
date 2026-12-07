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
import { revokeCredentialMutationOptions } from "@/lib/credentials/mutations";
import {
  revokeConfirmation,
  revokeOutcome,
} from "@/lib/credentials/revoke-words";
import { t } from "@/lib/i18n";

/**
 * Escouade (#494) : la confirmation de « Révoquer » sur la page Identifiants, avec la révocation
 * elle-même.
 *
 * Le même dessin que la confirmation d'une déconnexion (`plugins/disconnect-own-account.tsx`, #464),
 * qui ne se reprend pas telle quelle : elle porte sa propre requête et ses propres phrases, celles
 * d'une personne qui se déconnecte. Ici, un administrateur révoque un identifiant de ce déploiement,
 * peut-être le jeton d'une autre personne.
 *
 * Elle dit ce que la révocation fera avant que l'administrateur ne confirme. La sortie sûre
 * (Annuler) prend le focus. Un refus du serveur est dit dans le dialogue, où l'administrateur a
 * demandé ; il reste ouvert tant que la demande est en cours. Fermer efface le refus précédent.
 * La page dit ensuite, à sa place, ce que la révocation a fait (`onRevoked`).
 */
export function RevokeCredentialDialog({
  credential,
  open,
  onOpenChange,
  onRevoked,
}: {
  credential: {
    id: string;
    kind: string;
    provider: string;
    providerName?: string;
    ownerName?: string;
  } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ce que la révocation a fait, en une phrase, pour la page. */
  onRevoked: (said: string) => void;
}) {
  const queryClient = useQueryClient();
  const revoke = useMutation(revokeCredentialMutationOptions(queryClient));
  const keepFocus = useRef<HTMLButtonElement>(null);
  const close = () => {
    revoke.reset();
    onOpenChange(false);
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (revoke.isPending) return;
        if (next) onOpenChange(true);
        else close();
      }}
      open={open}
    >
      <DialogContent initialFocus={keepFocus}>
        <DialogHeader>
          <DialogTitle>
            {/* Escouade (#522) : le connecteur par son titre, quand le serveur le connaît. */}
            {t(
              `Révoquer l'identifiant ${credential?.providerName ?? credential?.provider ?? ""} ?`,
              `Revoke the ${credential?.providerName ?? credential?.provider ?? ""} credential?`,
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 text-sm">
          <p>{credential ? revokeConfirmation(credential) : null}</p>
          {revoke.error ? (
            <p className="mt-2 text-destructive" role="alert">
              {revoke.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={revoke.isPending}
            onClick={close}
            ref={keepFocus}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={revoke.isPending || !credential}
            onClick={() => {
              if (!credential) return;
              revoke.mutate(credential.id, {
                onSuccess: (outcome) => {
                  onRevoked(revokeOutcome(outcome));
                  close();
                },
              });
            }}
            size="sm"
            type="button"
            variant="destructive"
          >
            {revoke.isPending
              ? t("Révocation…", "Revoking…")
              : t("Révoquer", "Revoke")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
