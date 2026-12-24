// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { ANCIEN_BROUILLON_RESTE } from "@openbot/shared/ancien-brouillon";
import {
  lireBrouillonEnregistre,
  lireCourrielAbsent,
  lireCourrielDeplace,
} from "@openbot/shared/messagerie-ecriture";
import { locale } from "../i18n";

/**
 * #1542 : le résultat d'un brouillon enregistré ou d'un courriel déplacé par la messagerie, dit à la
 * personne.
 *
 * Le connecteur écrit ce résultat pour le collègue IA, en anglais, avec une consigne (« the person
 * reviews and sends it… »). Sans carte de validation pour le dire à sa place, le fil l'ouvrait tel
 * quel. Ces phrases sont écrites une seule fois (`shared/messagerie-ecriture.ts`) ; elles sont relues
 * ici, forme exacte par forme exacte. Un autre texte n'est pas reconnu, et reste montré tel quel. La
 * ligne dit ce que dit le connecteur, sans reçu de plus (#1309).
 */

const MARQUE_REFUS = "Refused. ";
const ERREUR_CONNECTEUR = "The vendor reported an error:\n";
const ENVELOPPE =
  /^CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="connector (result|error)">\n([\s\S]*)\n<\/untrusted_data>$/;

/**
 * Le texte du connecteur et s'il est une erreur, sans l'enveloppe du contenu extérieur ; undefined
 * pour un refus. Un texte sans enveloppe (le connecteur appelé directement) se lit tel quel. Sert
 * aussi au brouillon de Microsoft 365 (`microsoft-brouillon.ts`, #1543).
 */
export function texteDuConnecteur(
  reponse: string,
): { texte: string; erreur: boolean } | undefined {
  const texte = reponse.trim();
  if (texte.startsWith(MARQUE_REFUS)) return;
  const erreur = texte.startsWith(ERREUR_CONNECTEUR);
  const lu = ENVELOPPE.exec(
    erreur ? texte.slice(ERREUR_CONNECTEUR.length) : texte,
  );
  if (!lu && !erreur) return { texte, erreur: false };
  if (!lu?.[2] || (lu[1] === "error") !== erreur) return;
  return {
    texte: lu[2].replace(/<\\\/untrusted_data/gi, "</untrusted_data"),
    erreur,
  };
}

function brouillon(texte: string): string | undefined {
  const lu = lireBrouillonEnregistre(texte);
  if (!lu) return;
  const pour =
    lu.destinataires === 1
      ? "pour 1 destinataire"
      : `pour ${lu.destinataires} destinataires`;
  return [
    `Brouillon enregistré dans le dossier « ${lu.dossier} », ${pour}. Il n'est pas envoyé : relisez-le et envoyez-le depuis votre messagerie. ${ANCIEN_BROUILLON_RESTE}`,
    ...(lu.nettoye
      ? [
          "Le nom de ce dossier est montré nettoyé ou coupé. Ouvrez-le depuis votre messagerie.",
        ]
      : []),
  ].join("\n");
}

function deplace(texte: string): string | undefined {
  const lu = lireCourrielDeplace(texte);
  if (!lu) return;
  return `Courriel déplacé du dossier « ${lu.dossier} » vers « ${lu.destination} ».`;
}

function absent(texte: string): string | undefined {
  const lu = lireCourrielAbsent(texte);
  if (!lu) return;
  return `Aucun courriel ne porte l'identifiant ${lu.uid} dans le dossier « ${lu.dossier} ». Rien n'a été déplacé.`;
}

/** En français, le résultat d'un brouillon ou d'un déplacement ; undefined pour tout autre texte. */
export function messagerieEcriturePourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr") return;
  const outil =
    name === "mcp__messagerie__create_draft"
      ? "brouillon"
      : name === "mcp__messagerie__move_mail"
        ? "deplacement"
        : undefined;
  if (!outil) return;
  const lu = texteDuConnecteur(answer);
  if (!lu) return;
  if (outil === "brouillon") return lu.erreur ? undefined : brouillon(lu.texte);
  return lu.erreur ? absent(lu.texte) : deplace(lu.texte);
}
