// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2167) : L'ADRESSE OÙ L'EXPÉDITEUR DEMANDE LES RÉPONSES, QUAND CE N'EST PAS LA SIENNE.
 *
 * Un formulaire, un secrétariat ou une liste écrit d'une adresse et attend la réponse à une autre
 * (`Reply-To`). Sans elle, le collègue IA répondait à `ne-pas-repondre@…`. La lecture d'un courriel la
 * dit donc au collègue IA, dans la messagerie comme dans Microsoft 365.
 *
 * C'EST AUSSI UN PROCÉDÉ D'HAMEÇONNAGE : un nom connu, et une réponse qui part ailleurs. La carte d'un
 * envoi à cette adresse le dit donc ({@link lignesDeReponse}, `approvals/destinataires-ecrits.ts`).
 */

/** Domaine sans casse, partie locale exacte : la comparaison des cartes (`key`, `approvals/mail.ts`). */
const cle = (adresse: string) => {
  const arobase = adresse.lastIndexOf("@");
  return (
    adresse.slice(0, arobase + 1) + adresse.slice(arobase + 1).toLowerCase()
  );
};

/**
 * La ligne `Reply-To` d'un courriel lu, ou aucune : seulement quand une adresse de réponse n'est pas
 * celle de l'expéditeur. `montrees` est leur texte, déjà nettoyé comme celui des autres adresses.
 */
export function ligneDeReponse(
  expediteurs: readonly (string | undefined)[],
  reponses: readonly (string | undefined)[],
  montrees: string,
): string[] {
  const connues = new Set(
    expediteurs.flatMap((adresse) => (adresse ? [cle(adresse.trim())] : [])),
  );
  const autre = reponses.some(
    (adresse) => adresse?.trim() && !connues.has(cle(adresse.trim())),
  );
  return autre && montrees
    ? [`Reply-To: ${montrees} (the sender asks for replies there, not at From)`]
    : [];
}

/** Les lignes `Reply-To` d'un résultat d'outil, tel quel ou en chaîne JSON : ses fins de ligne sont alors `\\n`. */
export function lignesDeReponse(resultat: string): string[] {
  return resultat
    .split(/\r?\n|\\n/)
    .filter((ligne) => ligne.startsWith("Reply-To: "));
}
