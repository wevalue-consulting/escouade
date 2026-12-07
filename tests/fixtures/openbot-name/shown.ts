// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Lu par tests/no-openbot-in-user-copy.test.ts : trois textes qui disent OpenBot, en chaîne, en
// gabarit et en journal. Le garde-fou doit les trouver tous. Ce commentaire n'est pas lu : OpenBot.
export const signedOut = "This browser is no longer connected to OpenBot.";
export const restart = (again: string) => `Quit OpenBot, open it ${again}.`;

export function listening(port: number) {
  console.info(`OpenBot server listening on ${port}`);
}
