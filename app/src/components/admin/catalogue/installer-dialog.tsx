// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import {
  droitsDuMembre,
  manquesDuMembre,
  reglesDuMembre,
} from "@/components/admin/catalogue/plan-words";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type InstallationFaite,
  installerFicheMutationOptions,
} from "@/lib/catalogue/mutations";
import type { FicheDuCatalogue } from "@/lib/catalogue/queries";
import { t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

/**
 * Escouade (#97, spec 02 §2) : la confirmation d'« Installer », avec l'installation elle-même.
 *
 * Elle redit, collègue par collègue, chaque droit que l'installation accorde et chaque règle d'action
 * qu'elle pose, puis renvoie au serveur la version de la fiche et la liste des droits montrés. Le
 * serveur refait le calcul dans sa transaction et refuse un droit qui n'était pas dans la liste
 * (`catalogue.grants_changed`) : rien n'est accordé que l'administrateur n'ait vu ici.
 *
 * La sortie sûre (Annuler) prend le focus : l'installation accorde des droits pour toutes les
 * personnes. Un refus du serveur est dit dans le dialogue. Le composant Dialog de l'application (Base
 * UI), comme chaque dialogue d'Administration, plutôt que l'élément natif `<dialog>` que conseille
 * Modern Web Guidance (voir `supprimer-collegue-dialog.tsx`).
 */
export function InstallerDialog({
  fiche,
  open,
  onOpenChange,
  onInstallee,
}: {
  fiche: FicheDuCatalogue;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInstallee: (faite: InstallationFaite) => void;
}) {
  const installer = useMutation(installerFicheMutationOptions(queryClient));
  const garder = useRef<HTMLButtonElement>(null);
  const fermer = () => {
    installer.reset();
    onOpenChange(false);
  };
  const membres = fiche.plan.membres;
  const equipe = membres.length > 1;

  return (
    <Dialog
      onOpenChange={(next) => {
        if (installer.isPending) return;
        if (next) onOpenChange(true);
        else fermer();
      }}
      open={open}
    >
      <DialogContent initialFocus={garder}>
        <DialogHeader>
          <DialogTitle>
            {t(
              `Installer « ${fiche.description.name} » ?`,
              `Install "${fiche.description.name}"?`,
            )}
          </DialogTitle>
          <DialogDescription>
            {equipe
              ? t(
                  `L'installation crée ${membres.length} collègues IA, visibles de toutes les personnes de ce déploiement. Leurs règles d'action valent pour toutes les personnes.`,
                  `Installing creates ${membres.length} Bots that everyone on this deployment can see. Their approval rules apply to everyone.`,
                )
              : t(
                  "L'installation crée un collègue IA, visible de toutes les personnes de ce déploiement. Ses règles d'action valent pour toutes les personnes.",
                  "Installing creates a Bot that everyone on this deployment can see. Its approval rules apply to everyone.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto text-sm">
          {membres.map((membre, index) => {
            const droits = droitsDuMembre(membre);
            const regles = reglesDuMembre(membre);
            const manques = manquesDuMembre(membre);
            return (
              <section
                className={index > 0 ? "mt-4" : undefined}
                key={membre.key}
              >
                {/* Sous le titre du dialogue, un h2 (Base UI). */}
                <h3 className="font-medium">{membre.name}</h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {droits.length === 0 ? (
                    <li>
                      {t(
                        "Aucun droit d'application ni de sollicitation.",
                        "No app or ask grants.",
                      )}
                    </li>
                  ) : (
                    droits.map((ligne) => <li key={ligne}>{ligne}</li>)
                  )}
                  {regles.map((ligne) => (
                    <li key={ligne}>{ligne}</li>
                  ))}
                </ul>
                {manques.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 text-muted-foreground">
                    {manques.map((ligne) => (
                      <li key={ligne}>{ligne}</li>
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
          {installer.error ? (
            <p className="mt-4 text-destructive" role="alert">
              {installer.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={installer.isPending}
            onClick={fermer}
            ref={garder}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={installer.isPending}
            onClick={() =>
              installer.mutate(
                {
                  ficheId: fiche.id,
                  version: fiche.plan.version,
                  droits: fiche.plan.droits,
                },
                {
                  onSuccess: (faite) => {
                    onInstallee(faite);
                    fermer();
                  },
                },
              )
            }
            size="sm"
            type="button"
          >
            {installer.isPending
              ? t("Installation…", "Installing…")
              : t("Installer", "Install")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
