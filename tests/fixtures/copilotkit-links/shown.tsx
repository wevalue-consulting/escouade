// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Lu par tests/no-openbot-in-user-copy.test.ts : cinq textes qui mènent à l'amont, en chaîne, en
// gabarit, en journal, en attribut et en texte JSX, quelle que soit la casse. Le garde-fou doit les
// trouver tous. Ce commentaire n'est pas lu : github.com/CopilotKit/OpenBot.
export const guide = "https://github.com/copilotkit/openbot#quick-start";
export const page = `https://github.com/CopilotKit/OpenBot/blob/${"main"}/docs`;

export function Aide() {
  console.warn("Voir https://github.com/CopilotKit/OpenBot/issues");
  return (
    <a href="https://GITHUB.com/CopilotKit/OpenBot/issues/new/choose">
      Voir github.com/CopilotKit/OpenBot
    </a>
  );
}
