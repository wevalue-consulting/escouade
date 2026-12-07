// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Une lecture de page et l'adresse qui la nomme, prises sur le même document (issue #229).
 *
 * Le serveur écrit l'origine d'une page dans l'enveloppe du contenu extérieur d'après l'adresse que
 * l'ordinateur rapporte (`withPageNotice`, `server/src/untrusted-content.ts`). Lue après le contenu,
 * cette adresse peut être celle d'une autre page : une navigation qui s'engage pendant l'extraction,
 * lancée par un minuteur de la page, une redirection JavaScript ou un `meta refresh`, donnerait le
 * contenu d'un site sous l'origine d'un autre. La page choisit ce moment.
 *
 * L'adresse est donc lue avant et après la lecture. `urlHeld` n'est rapporté que si elle n'a pas
 * changé ; sans lui, le serveur écrit `unknown` pour l'origine. Une adresse qui part puis revient
 * pendant la lecture n'est pas vue : seule la page de cette adresse a pu l'envoyer ailleurs.
 */
export async function readAtOneAddress<T>(
  page: { url(): string },
  read: () => Promise<T>,
): Promise<{ value: T; url: string; urlHeld?: true }> {
  const before = page.url();
  const value = await read();
  const url = page.url();
  return url === before ? { value, url, urlHeld: true } : { value, url };
}
