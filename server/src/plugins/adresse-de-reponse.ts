// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { ADRESSE_ILLISIBLE, adresseLue } from "../documents/pdf-text";
import { UNTRUSTED_TAG } from "../untrusted-content";

/**
 * Escouade (#2167) : L'ADRESSE OÙ L'EXPÉDITEUR DEMANDE LES RÉPONSES, QUAND CE N'EST PAS LA SIENNE.
 *
 * Un formulaire, un secrétariat ou une liste écrit d'une adresse et attend la réponse à une autre
 * (`Reply-To`). Sans elle, le collègue IA répondait à `ne-pas-repondre@…`. La lecture d'un courriel la
 * dit donc au collègue IA, dans la messagerie comme dans Microsoft 365.
 *
 * C'EST AUSSI UN PROCÉDÉ D'HAMEÇONNAGE : un nom connu, et une réponse qui part ailleurs. La carte d'un
 * envoi à cette adresse le dit donc ({@link adressesDeReponse}, `approvals/destinataires-ecrits.ts`).
 */

/** Domaine sans casse, partie locale exacte : la comparaison des cartes (`key`, `approvals/mail.ts`). */
const cle = (brute: string) => {
  const adresse = adresseLue(brute) ?? brute;
  const arobase = adresse.lastIndexOf("@");
  return (
    adresse.slice(0, arobase + 1) + adresse.slice(arobase + 1).toLowerCase()
  );
};

/** Au-delà, l'en-tête n'est pas lu : un expéditeur l'allonge comme il veut. */
const MAX_DE = 2_000;

/**
 * #2209 : l'en-tête `From` brut n'écrit qu'une adresse, celle que mailparser a lue. Mal formé, il en
 * écrit deux, et chaque logiciel choisit la sienne : `=?utf-8?Q?Lea_<lea@…>?= <bob@…>` est de Lea pour
 * mailparser, de Bob pour d'autres. Hors des guillemets, une seule adresse, entre chevrons à la fin ou
 * nue, suivie au plus d'un commentaire sans adresse.
 */
export function expediteurSur(
  entetes: readonly string[],
  lue: string | undefined,
): boolean {
  const [brut, second] = entetes;
  if (!lue || !brut || second !== undefined || brut.length > MAX_DE)
    return false;
  const valeur = brut
    .slice(brut.indexOf(":") + 1)
    .replace(/"(?:\\.|[^"\\])*"/gs, "")
    .trim();
  const [, chevrons, nue] =
    /^(?:[^<>()"]*<([^<>()"\s]+)>|([^<>()"\s]+))(?:\s*\([^<>()"@]*\))?$/.exec(
      valeur,
    ) ?? [];
  const ecrite = chevrons ?? nue;
  return ecrite !== undefined && cle(ecrite) === cle(lue.trim());
}

const LIGNE = "Reply-To: ";

/**
 * La ligne `Reply-To` d'un courriel lu, ou aucune : les adresses de réponse qui ne sont pas celle de
 * l'expéditeur, chacune entre `<…>`, valide et inchangée par le nettoyage (`adresseLue`). JAMAIS LE NOM
 * AFFICHÉ : l'expéditeur l'écrit comme il veut, et la carte lit cette ligne.
 */
export function ligneDeReponse(
  expediteurs: readonly (string | undefined)[],
  reponses: readonly (string | undefined)[],
): string[] {
  const vues = new Set(
    expediteurs.flatMap((adresse) => (adresse ? [cle(adresse.trim())] : [])),
  );
  const autres: string[] = [];
  for (const brute of reponses) {
    const adresse = brute?.trim();
    if (!adresse || vues.has(cle(adresse))) continue;
    vues.add(cle(adresse));
    const lue = adresseLue(adresse);
    autres.push(lue ? `<${lue}>` : ADRESSE_ILLISIBLE);
  }
  return autres.length > 0
    ? [
        `${LIGNE}${autres.join(", ")} (the sender asks for replies there, not at From)`,
      ]
    : [];
}

/** Le résultat est le texte lui-même, ou ce texte en chaîne JSON, selon le collègue IA. */
function texteDuResultat(resultat: string): string {
  if (!resultat.startsWith('"')) return resultat;
  try {
    const lu: unknown = JSON.parse(resultat);
    return typeof lu === "string" ? lu : resultat;
  } catch {
    return resultat;
  }
}

/** Une adresse entre `<…>` qu'Escouade a écrite : celle d'un nom ou d'un sujet a sa barre d'échappement. */
const ECRITE = /(?<!\\)<([^<>\s@]{1,64}@[^<>\s@]{1,253})>/g;
const adressesEcrites = (ligne: string) =>
  [...ligne.matchAll(ECRITE)].flatMap(([, adresse]) =>
    adresse ? [adresse] : [],
  );

/**
 * Les adresses de réponse d'un résultat de `read_mail`, et l'expéditeur qui les demande (#2209), quand
 * son adresse se lit. Seulement dans l'en-tête : de la première enveloppe à la première ligne vide. Tout
 * ce qui suit est le texte du courriel, qui peut tout imiter, enveloppe comprise. Un résumé de plusieurs
 * courriels n'est donc pas lu : une adresse qui n'y vient que de là reste « lue dans un contenu reçu ».
 */
export function adressesDeReponse(
  resultat: string,
): { adresse: string; expediteur?: string }[] {
  const texte = texteDuResultat(resultat);
  const debut = texte.indexOf(`<${UNTRUSTED_TAG}`);
  if (debut === -1) return [];
  const entete = texte.slice(debut).split(/\r?\n[ \t]*\r?\n/, 1)[0] ?? "";
  const lignes = entete.split(/\r?\n/);
  // Un seul expéditeur, lisible, ou aucun : un courriel peut en écrire plusieurs, et en nommer un autre
  // que le vrai serait pire que « l'expéditeur ».
  const de = lignes.findLast((ligne) => /^from: /i.test(ligne)) ?? "";
  const ecrites = adressesEcrites(de);
  const expediteur =
    ecrites.length === 1 && !de.includes(ADRESSE_ILLISIBLE)
      ? ecrites[0]
      : undefined;
  return (
    lignes
      // Sans exiger la fin de la ligne : un résultat trop long est coupé.
      .filter((ligne) => ligne.startsWith(LIGNE))
      .flatMap(adressesEcrites)
      .map((adresse) => ({ adresse, ...(expediteur ? { expediteur } : {}) }))
  );
}
