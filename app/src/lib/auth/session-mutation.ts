// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  type MutationFunction,
  mutationOptions,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { t } from "@/lib/i18n";

export function checkSession(session: number) {
  if (session !== outboxSession())
    throw new Error(t("La session est terminée.", "The session has ended."));
}

/**
 * #1101 : TanStack peut reprendre une mutation hors ligne même après démontage.
 * La clé détache aussi l'observateur au changement de session. À clé inchangée,
 * un nouveau rendu remplacerait la fonction en pause par celle du compte suivant.
 */
export function sessionMutationOptions<Data, Input = void, Context = unknown>(
  options: {
    mutationFn: MutationFunction<Data, Input>;
  } & Pick<
    UseMutationOptions<Data, Error, Input, Context>,
    "onMutate" | "onError" | "onSuccess" | "onSettled"
  >,
) {
  const session = outboxSession();
  const { onMutate } = options;
  return mutationOptions<Data, Error, Input, Context>({
    mutationKey: ["session-write", session],
    onMutate: onMutate
      ? (...args) => {
          checkSession(session);
          return onMutate(...args);
        }
      : undefined,
    mutationFn: async (...args) => {
      checkSession(session);
      try {
        return await options.mutationFn(...args);
      } finally {
        // Un envoi déjà transmis peut avoir abouti. Ne pas réutiliser son
        // résultat ni le détail d'un refus dans la nouvelle session.
        checkSession(session);
      }
    },
    onSuccess: async (...args) => {
      checkSession(session);
      await options.onSuccess?.(...args);
      checkSession(session);
    },
    onError: (...args) => {
      if (session === outboxSession()) return options.onError?.(...args);
    },
    onSettled: (...args) => {
      if (session === outboxSession()) return options.onSettled?.(...args);
    },
  });
}
