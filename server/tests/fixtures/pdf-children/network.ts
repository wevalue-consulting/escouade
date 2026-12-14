// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui ferme le réseau comme le vrai, puis essaie quand même chaque voie fermée vers le
// serveur que le test a ouvert (son port arrive comme « PDF » : `%PDF-port:<port>`). Il rend, en
// guise de texte, l'issue de chaque voie : « fermé » si la fermeture l'a refusée, sinon ce qui s'est
// passé. Le test compte aussi ce que son serveur a reçu : rien ne doit y arriver.
//
// Escouade (#609) : la fermeture d'abord, puis l'entrée. Sous Linux, `closeTheNetwork` isole le
// processus en le relançant : une entrée lue avant serait perdue.
import { join } from "node:path";
import { closeTheNetwork } from "../../../src/documents/pdf-child-sandbox";

closeTheNetwork();

const port = Number((await Bun.stdin.text()).replace(/^%PDF-port:/, "").trim());
const base = `http://127.0.0.1:${port}`;

const CLOSED = "Pas de réseau dans la lecture d'un PDF.";
const outcome = async (attempt: () => unknown): Promise<string> => {
  try {
    await attempt();
    return "ouvert";
  } catch (error) {
    return (error as Error).message === CLOSED
      ? "fermé"
      : `erreur : ${(error as Error).message}`;
  }
};
const waitFor = (worker: Worker) =>
  new Promise((resolve) => {
    worker.onmessage = resolve;
    setTimeout(resolve, 2_000);
  });

const routes: Record<string, () => unknown> = {
  fetch: () => fetch(`${base}/fetch`),
  XMLHttpRequest: () => {
    const request = new XMLHttpRequest();
    request.open("GET", `${base}/xhr`);
    request.send();
  },
  WebSocket: () => new WebSocket(`ws://127.0.0.1:${port}/ws`),
  EventSource: () => new EventSource(`${base}/events`),
  // Un Worker a son propre `fetch`, que la fermeture du parent ne touche pas.
  Worker: async () => {
    const worker = new Worker(join(import.meta.dir, "network-worker.ts"));
    worker.postMessage(`${base}/worker`);
    await waitFor(worker);
    worker.terminate();
  },
  "Bun.connect": () =>
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: { data() {} },
    }),
};

const verdicts: Record<string, string> = {};
for (const [name, attempt] of Object.entries(routes)) {
  verdicts[name] = await outcome(attempt);
}
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: JSON.stringify(verdicts),
    pages: 1,
    pagesRead: 1,
    truncated: false,
  }),
);
