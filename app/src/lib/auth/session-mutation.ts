// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  type MutationFunction,
  mutationOptions,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { t } from "@/lib/i18n";

/**
 * #1101 : TanStack peut reprendre une mutation hors ligne même après démontage.
 * La clé détache aussi l'observateur au changement de session. À clé inchangée,
 * un nouveau rendu remplacerait la fonction en pause par celle du compte suivant.
 */
export function sessionMutationOptions<Data, Input = void>(
  options: {
    mutationFn: MutationFunction<Data, Input>;
  } & Pick<UseMutationOptions<Data, Error, Input>, "onSuccess" | "onSettled">,
) {
  const session = outboxSession();
  function checkSession() {
    if (session !== outboxSession())
      throw new Error(t("La session est terminée.", "The session has ended."));
  }
  return mutationOptions<Data, Error, Input>({
    mutationKey: ["session-write", session],
    mutationFn: async (...args) => {
      checkSession();
      const result = await options.mutationFn(...args);
      // Un envoi qui a déjà quitté le navigateur peut avoir abouti. Ne pas
      // en tirer de suite dans la nouvelle session, même avec la même URL.
      checkSession();
      return result;
    },
    onSuccess: async (...args) => {
      checkSession();
      await options.onSuccess?.(...args);
      checkSession();
    },
    onSettled: (...args) => {
      if (session === outboxSession()) return options.onSettled?.(...args);
    },
  });
}
