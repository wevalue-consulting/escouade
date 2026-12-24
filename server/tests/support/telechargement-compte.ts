// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect } from "bun:test";

/**
 * Escouade (#2045) : ce qu'un client a demandé d'un téléchargement, compté de son côté.
 *
 * Le compte du faux serveur (`StreamRecord.pulled`) dit ce qui est parti dans la connexion : sur une
 * machine chargée, le système en met d'avance plus de 24 Mo en attente, quand le client s'est déjà
 * arrêté. Le corps rendu ici n'avance que d'un morceau par lecture demandée (`highWaterMark: 0`).
 */
type Telechargement = { lus: number; dernier: number; annule: boolean };

/** `appel`, avec le compte du seul téléchargement dont le chemin commence par `/media/`. */
export async function telechargementCompte<T>(
  appel: () => Promise<T>,
): Promise<{ rendu: T; telechargement: Telechargement }> {
  const comptes: Telechargement[] = [];
  const reel = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const response = await reel(input, init);
    const adresse = new URL(input instanceof Request ? input.url : input);
    if (!adresse.pathname.startsWith("/media/") || !response.body)
      return response;
    const compte: Telechargement = { lus: 0, dernier: 0, annule: false };
    comptes.push(compte);
    const lecteur = response.body.getReader();
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            const { done, value } = await lecteur.read();
            if (done) return controller.close();
            compte.lus += value.byteLength;
            compte.dernier = value.byteLength;
            controller.enqueue(value);
          },
          async cancel(raison) {
            compte.annule = true;
            await lecteur.cancel(raison);
          },
        },
        { highWaterMark: 0 },
      ),
      { status: response.status, headers: response.headers },
    );
  }) as unknown as typeof fetch;
  try {
    const rendu = await appel();
    const [telechargement, ...autres] = comptes;
    if (!telechargement || autres.length > 0)
      throw new Error(`${comptes.length} téléchargements, un seul attendu.`);
    return { rendu, telechargement };
  } finally {
    globalThis.fetch = reel;
  }
}

/** Le client a passé la limite d'un morceau, n'a rien demandé ensuite, et a fermé le téléchargement. */
export function arreteALaLimite(
  { lus, dernier, annule }: Telechargement,
  limite: number,
): void {
  expect(lus).toBeGreaterThan(limite);
  expect(lus - dernier).toBeLessThanOrEqual(limite);
  expect(annule).toBe(true);
}
