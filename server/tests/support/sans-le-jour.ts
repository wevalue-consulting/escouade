// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { NOTE_JOUR_INCONNU } from "../../src/channels/jour-de-la-reunion";

/**
 * #1973 : une transcription sans date finit par la note du jour inconnu, après toutes les autres. Les
 * tests des notes d'avant la retirent ici ; `jour-de-la-reunion.test.ts` porte sur elle.
 */
export const sansLeJour = (texte: string): string =>
  texte.endsWith(`\n${NOTE_JOUR_INCONNU}`)
    ? texte.slice(0, -NOTE_JOUR_INCONNU.length - 1)
    : texte;
