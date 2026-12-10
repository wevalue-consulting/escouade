// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation } from "@tanstack/react-query";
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
import { supprimerCollegueInstalleMutationOptions } from "@/lib/catalogue/mutations";
import type { CollegueInstalle } from "@/lib/catalogue/queries";
import { plural, t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

/**
 * Escouade (#97, spec 02 §2) : la confirmation de « Supprimer » d'un collègue installé depuis le
 * catalogue, avec la suppression elle-même.
 *
 * Le même dessin que la révocation d'un identifiant (`manage/revoke-credential-dialog.tsx`) : elle
 * dit ce que la suppression fera avant que l'administrateur ne confirme, la sortie sûre (Annuler)
 * prend le focus, un refus du serveur est dit dans le dialogue, et la page dit ensuite ce qui a été
 * fait (`onSupprime`).
 *
 * Le composant Dialog de l'application (Base UI) plutôt que l'élément natif `<dialog>` que conseille
 * Modern Web Guidance : c'est celui de chaque dialogue d'Administration, avec le même focus contenu,
 * la même touche Échap et le même retour du focus au bouton qui l'a ouvert.
 */
export function SupprimerCollegueDialog({
  collegue,
  open,
  onOpenChange,
  onSupprime,
}: {
  collegue: CollegueInstalle | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ce que la suppression a fait, en une phrase, pour la page. */
  onSupprime: (dit: string) => void;
}) {
  const supprimer = useMutation(
    supprimerCollegueInstalleMutationOptions(queryClient),
  );
  const garder = useRef<HTMLButtonElement>(null);
  const fermer = () => {
    supprimer.reset();
    onOpenChange(false);
  };
  const regles = collegue?.regles ?? 0;

  return (
    <Dialog
      onOpenChange={(next) => {
        if (supprimer.isPending) return;
        if (next) onOpenChange(true);
        else fermer();
      }}
      open={open}
    >
      <DialogContent initialFocus={garder}>
        <DialogHeader>
          <DialogTitle>
            {t(
              `Supprimer ${collegue?.name ?? ""} ?`,
              `Delete ${collegue?.name ?? ""}?`,
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 text-sm">
          <p>
            {regles === 0
              ? t(
                  "Personne ne pourra plus lui parler ni lui confier de travail. Ses conversations restent lisibles.",
                  "Nobody will be able to talk to it or hand it work. Its conversations stay readable.",
                )
              : t(
                  `Personne ne pourra plus lui parler ni lui confier de travail. Ses conversations restent lisibles. ${regles} ${plural(regles, "règle d'action posée", "règles d'action posées")} par sa fiche ${plural(regles, "sera révoquée", "seront révoquées")}.`,
                  `Nobody will be able to talk to it or hand it work. Its conversations stay readable. The ${regles} approval ${regles === 1 ? "rule" : "rules"} its entry set will be revoked.`,
                )}
          </p>
          {supprimer.error ? (
            <p className="mt-2 text-destructive" role="alert">
              {supprimer.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={supprimer.isPending}
            onClick={fermer}
            ref={garder}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={supprimer.isPending || !collegue}
            onClick={() => {
              if (!collegue) return;
              supprimer.mutate(collegue.agentId, {
                onSuccess: () => {
                  onSupprime(
                    t(
                      `${collegue.name} a été supprimé.`,
                      `${collegue.name} was deleted.`,
                    ),
                  );
                  fermer();
                },
              });
            }}
            size="sm"
            type="button"
            variant="destructive"
          >
            {supprimer.isPending
              ? t("Suppression…", "Deleting…")
              : t("Supprimer", "Delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
