// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1543 : les phrases du résultat d'un brouillon enregistré par Microsoft 365 (`create_draft`), un
 * nouveau message ou une réponse. Le connecteur les écrit pour le modèle, en anglais
 * (`server/src/plugins/microsoft-graph.ts`) ; le fil les relit pour les dire à la personne
 * (`app/src/lib/plugins/microsoft-brouillon.ts`), quand aucune carte de validation ne le fait à sa
 * place (« Toujours ici » ou « Pour cette conversation », une règle « Agir sans demander »). Écrites une seule
 * fois, ici, pour que les deux bouts ne divergent pas, comme celles de la messagerie
 * (`messagerie-ecriture.ts`, #1542).
 */

/** La fin du résultat d'un brouillon enregistré : il n'est pas envoyé. */
const PAS_ENVOYE =
  "It has not been sent: the person reviews and sends it from Outlook.";

const NOUVEAU = "Draft saved in Drafts";
const REPONSE = "Reply draft saved in Drafts";

/**
 * Le brouillon enregistré. `lien` est le lien automatique du connecteur (`<https://…>`, de
 * `markdownAutolink`), ou null ; `id` l'identifiant que Graph a rendu, s'il en a rendu un.
 */
export function brouillonOutlookEnregistre(
  reponse: boolean,
  lien: string | null,
  id: string | undefined,
): string {
  return `${reponse ? REPONSE : NOUVEAU}${lien ? `: ${lien}` : ""}${id ? ` (id: ${id})` : ""}. ${PAS_ENVOYE}`;
}

/**
 * Un lien automatique tel que `markdownAutolink` l'écrit : en https, sans espace, chevron,
 * parenthèse, crochet, barre oblique inverse ni accent grave (ceux-là sont encodés).
 */
const LIEN = /^<https:\/\/[^\s<>()[\]\\`]+>/;

/**
 * Ce que le fil relit d'un brouillon enregistré ; null pour tout autre texte. Le lien est rendu tel
 * qu'écrit, chevrons compris ; l'identifiant n'est pas relu, il ne sert qu'au modèle.
 */
export function lireBrouillonOutlook(
  texte: string,
): { reponse: boolean; lien: string | null } | null {
  const fin = `. ${PAS_ENVOYE}`;
  if (!texte.endsWith(fin)) return null;
  const reponse = texte.startsWith(REPONSE);
  if (!reponse && !texte.startsWith(NOUVEAU)) return null;
  let reste = texte.slice(
    (reponse ? REPONSE : NOUVEAU).length,
    texte.length - fin.length,
  );
  let lien: string | null = null;
  if (reste.startsWith(": ")) {
    lien = LIEN.exec(reste.slice(2))?.[0] ?? null;
    if (!lien) return null;
    reste = reste.slice(2 + lien.length);
  }
  // L'identifiant vient de Graph : n'importe quel texte d'une ligne, entre « (id: » et la fin.
  if (reste && !/^ \(id: [^\n]+\)$/.test(reste)) return null;
  return { reponse, lien };
}
