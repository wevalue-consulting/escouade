// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1546) : `isEncryptedOfficeCompound` dans un fil à part, pour qu'un test puisse
 * l'arrêter. Une boucle sans fin est synchrone : le délai d'un test de bun ne l'interrompt pas, et
 * le banc de mutants attendrait sans fin. Le test termine ce fil au bout de son délai.
 */
import { isEncryptedOfficeCompound } from "../../src/documents/fichier-composite";

declare const self: Worker;

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  self.postMessage(isEncryptedOfficeCompound(event.data));
};
