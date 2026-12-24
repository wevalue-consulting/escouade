// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import {
  deleteMemoryMutationOptions,
  type MemoryRecord,
  memoriesQueryOptions,
  memoryKeys,
} from "@/lib/memory";
import { asText } from "@/lib/plugins/tool-result";
import { queryClient } from "@/query-client";

/** L'outil par lequel un collègue IA retient un fait de lui-même (`server/src/memory/tools.ts`). */
const RETENIR = "save_observed_memory";

/** L'outil par lequel il en oublie un. */
export const OUBLIER = "forget_personal_memory";

/** Le collègue IA vient d'oublier un souvenir : relire la liste, pour ne plus l'afficher plus haut. */
export function RelireSouvenirs() {
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: memoryKeys.all });
  }, []);
  return null;
}

/** L'identifiant du souvenir que cette étape a retenu ; undefined pour toute autre étape. */
export function souvenirRetenu(
  name: string,
  result: string | undefined,
): string | undefined {
  if (name !== RETENIR || !result) return;
  try {
    const lu: unknown = JSON.parse(asText(result));
    if (lu && typeof lu === "object" && "id" in lu && typeof lu.id === "string")
      return lu.id;
  } catch {
    // Un refus, ou un texte pour le collègue IA : rien n'a été retenu.
  }
}

/**
 * Escouade (#2186) : ce qu'un collègue IA vient de retenir de lui-même, sous son étape, et de quoi
 * l'oublier. Corriger un fait dans le fil ne l'effaçait pas, et rien ne disait lequel était retenu.
 *
 * Le texte vient des souvenirs de la personne qui regarde, jamais de l'appel : sans ce souvenir dans sa
 * liste, rien ne s'affiche ici. De même une fois oublié, ou sans mémoire dans cette édition.
 */
export function SouvenirRetenu({ id }: { id: string }) {
  const { data } = useQuery(memoriesQueryOptions());
  const oublier = useMutation(deleteMemoryMutationOptions(queryClient));
  const dit = useRef<HTMLParagraphElement>(null);
  // Le bouton qui portait le focus disparaît : le focus va à la phrase qui le remplace, sauf si la
  // personne l'a déjà posé ailleurs.
  useEffect(() => {
    const actif = document.activeElement;
    if (oublier.isSuccess && (!actif || actif === document.body))
      dit.current?.focus();
  }, [oublier.isSuccess]);
  if (oublier.isSuccess)
    return (
      <p className="text-muted-foreground text-sm" ref={dit} tabIndex={-1}>
        {t("Souvenir oublié.", "Memory forgotten.")}
      </p>
    );
  const souvenir = data?.find((memory: MemoryRecord) => memory.id === id);
  if (!souvenir) return null;
  return (
    <div className="space-y-1.5 py-1 text-sm">
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {t("Retenu : ", "Remembered: ")}
        <bdi>{souvenir.content}</bdi>
      </p>
      <Button
        aria-label={t(
          `Oublier ce souvenir : ${souvenir.content.slice(0, 80)}`,
          `Forget this memory: ${souvenir.content.slice(0, 80)}`,
        )}
        disabled={oublier.isPending}
        onClick={() => oublier.mutate(id)}
        size="sm"
        variant="outline"
      >
        {t("Oublier", "Forget")}
      </Button>
      {oublier.error ? (
        <p className="text-destructive" role="alert">
          {oublier.error.message}
        </p>
      ) : null}
    </div>
  );
}
