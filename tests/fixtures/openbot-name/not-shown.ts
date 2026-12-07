// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Lu par tests/no-openbot-in-user-copy.test.ts : rien ici ne dit OpenBot dans un texte, le
// garde-fou ne doit rien trouver. Un commentaire n'est pas lu : OpenBot.
/* Pas plus qu'un bloc : OpenBot Desktop. */
export const OpenBotRole = "admin";
/** Un identifiant ou une clé en minuscules n'est pas le nom du produit. */
export const header = "x-openbot-agent-token";
export const memory = "openbot:personal-memory";
