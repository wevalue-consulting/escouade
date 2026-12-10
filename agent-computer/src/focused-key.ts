// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#815) : une touche sans ref, que le serveur a jugée sur l'élément qui avait le focus.
 *
 * Une touche Entrée ou Espace sans ref presse l'élément qui a le focus. Le serveur le lit dans le
 * dernier instantané (`focused`, la marque `[active]` de Playwright, voir aria-snapshot.ts) : un
 * bouton « Envoyer » qui a le focus se juge comme un clic sur lui, et sa carte le nomme. Mais le focus
 * a pu bouger depuis l'instantané (Tab, un clic ailleurs, la page elle-même). Le serveur passe donc,
 * avec la touche, l'élément sur lequel il l'a jugée (`focused`) et son instantané (`snapshotId`) :
 * l'ordinateur ne la presse que si cet élément a toujours le focus, et la refuse sinon comme une ref
 * périmée. La touche ne presse jamais un autre élément que celui que la carte a montré.
 *
 * Sans Playwright, pour que la règle se teste sans navigateur. `holdsFocus` s'exécute dans la page.
 */

/**
 * Ce que l'ordinateur répond quand l'élément jugé n'a plus le focus. Écrit pour le collègue IA.
 *
 * Escouade (#835) : recopiée mot pour mot dans `shared/approval-outcomes.ts`
 * (`COMPUTER_FOCUS_MOVED`), où la personne la lit dans ses mots ; changer l'une sans l'autre la lui
 * montre en anglais, et `server/tests/refus-focus-835.test.ts` échoue.
 */
export const FOCUS_MOVED =
  "The focus has moved since the last snapshot, so this key was not pressed. Take a new snapshot and press it again, or pass the ref of the element to press.";

/**
 * La ref de l'élément sur lequel le serveur a jugé la touche, ou rien. Seulement pour une touche sans
 * ref : avec une ref, la touche presse cet élément-là, et rien d'autre n'est à vérifier.
 */
export function focusedRefOf(body: {
  ref?: unknown;
  focused?: unknown;
}): string | undefined {
  if (typeof body.ref === "string" && body.ref) return undefined;
  return typeof body.focused === "string" && body.focused
    ? body.focused
    : undefined;
}

/**
 * Si l'élément a le focus, au sens où Playwright le marque `[active]` dans l'instantané : l'élément
 * actif de son document, quand ce document a le focus. Évaluée dans la page, par `evaluate` : elle ne
 * lit rien d'autre que son argument.
 *
 * Escouade (#834, revue de la PR 836) : l'élément actif de sa racine, pas de son document. Dans un
 * composant web (une racine fantôme ouverte, *shadow DOM*), l'élément actif du document est l'hôte du
 * composant : une zone « Message » tapée par sa ref, qui a bien le focus, passait pour l'avoir perdu,
 * et la touche autorisée sur sa carte était refusée. L'élément actif d'une racine fantôme est
 * l'élément de cette racine qui a le focus, ou celui qui contient le focus à une profondeur de plus.
 * Une racine fermée reste hors de portée : Playwright n'y entre pas, et ses éléments ne se citent pas.
 */
export function holdsFocus(node: Element): boolean {
  return (
    (node.getRootNode() as Document | ShadowRoot).activeElement === node &&
    node.ownerDocument.hasFocus()
  );
}
