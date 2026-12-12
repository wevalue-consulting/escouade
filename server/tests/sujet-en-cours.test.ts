// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * Escouade (#505, spec 15 §1) : le sujet en cours ne bouge que par un geste de la personne.
 *
 * Le pointeur s'écrit par `markCurrentSubject`. Ses seuls appels sont les routes où la personne crée un
 * sujet pour y écrire ou y écrit (`POST /api/channels` avec `writing`, `POST /:id/activity`,
 * `POST /:id/queue`, `POST /api/channels/first-message` avec une pièce). Pendant un appel vocal,
 * l'onglet rapporte aussi la demande orale comme un message de la personne (`POST /:id/activity`),
 * puisqu'elle parle dans ce sujet. Un tour du serveur (tâche programmée, relais, relance, reprise,
 * remise d'une messagerie) passe par `recordActivity`, qui ne le touche pas. Un formulaire de
 * tâche programmée n'envoie pas `writing` quand il crée sa conversation.
 * Cette garde dit où l'appel a le droit d'être, pour qu'un nouvel appel ailleurs se voie à la relecture.
 *
 * Escouade (#781) : le pointeur se rend aussi, par `restoreCurrentSubject`, quand un sujet créé pour y
 * écrire est défait avant son premier envoi. Seule la suppression `discardFailedStart` l'appelle.
 */
test("le pointeur ne s'écrit que depuis les routes d'un geste de la personne", async () => {
  // Depuis le dossier de ce fichier : relatif au dossier de travail, le motif ne lirait rien.
  const source = join(import.meta.dir, "..", "src");
  const files = await Array.fromAsync(
    new Bun.Glob("**/*.ts").scan({ cwd: source }),
  );
  const callers: Record<string, number> = {};
  const firstMessages: Record<string, number> = {};
  const restorers: Record<string, number> = {};
  for (const file of files) {
    const text = await Bun.file(join(source, file)).text();
    // Un appel, pas une mention dans un commentaire (`markCurrentSubject`) ni la déclaration du type.
    const calls = text.match(/markCurrentSubject\(\s*(?!actor: AgentActor)/g);
    if (calls) callers[file] = calls.length;
    const sends = text.match(/sendFirstMessage\(/g);
    if (sends) firstMessages[file] = sends.length;
    const restores = text.match(
      /restoreCurrentSubject\((?!\s*actor: AgentActor)/g,
    );
    if (restores) restorers[file] = restores.length;
  }
  expect(callers).toEqual({
    // Le branchement de la file des messages en attente sur la route `POST /:id/queue`.
    "app.ts": 1,
    // La mise en file du premier message avec sa pièce, dans la transaction de création.
    "channels/first-message.ts": 1,
    // La définition, et celle du magasin qui la relaie.
    "channels/sujet-en-cours.ts": 1,
    // Le magasin, puis l'unique appel des routes, dans `markSubject`.
    "channels/routes.ts": 2,
  });
  // La définition et un seul appel, depuis la route de la pièce jointe (#1074).
  expect(firstMessages).toEqual({
    "channels/first-message.ts": 1,
    "channels/attachments.ts": 1,
  });

  const routes = await Bun.file(join(source, "channels/routes.ts")).text();
  // `markSubject` n'est appelé que par la création d'un sujet et par un message de la personne.
  expect(
    [...routes.matchAll(/markSubject\(context, [^,]+, "([^"]+)"\)/g)].map(
      (match) => match[1],
    ),
  ).toEqual(["channel-create", "channel-activity"]);

  // La définition, celle du magasin qui la relaie, et l'appel des routes, dans `restoreSubject`.
  expect(restorers).toEqual({
    "channels/sujet-en-cours.ts": 1,
    "channels/routes.ts": 2,
  });
  // `restoreSubject` n'est appelé que par une suppression qui a eu lieu, pour défaire un départ.
  expect(routes.match(/restoreSubject\(\s*context,/g)).toHaveLength(1);
  expect(routes).toContain(
    "if (deleted && discardFailedStart)\n        await restoreSubject(",
  );

  const queue = await Bun.file(
    join(source, "channels/file-d-attente.ts"),
  ).text();
  // La file appelle `personWrote` une fois, à l'ajout d'un message par la personne.
  expect(queue.match(/personWrote\?\.\(/g)).toHaveLength(1);
});
