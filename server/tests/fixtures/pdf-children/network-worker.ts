// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Le Worker que l'enfant `network.ts` essaie de lancer : il appelle l'adresse reçue avec son propre
// `fetch`. Si la fermeture de `Worker` manquait, la requête arriverait au serveur du test.
// Un module (`export {}`) : le `self` déclaré ici ne heurte pas celui des types du navigateur.
export {};

declare const self: Worker;

self.onmessage = async (event: MessageEvent<string>) => {
  try {
    await fetch(event.data);
  } finally {
    self.postMessage("fini");
  }
};
