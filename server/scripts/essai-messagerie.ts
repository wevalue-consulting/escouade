// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * L'essai rejouable de la messagerie sur une boîte de test (#1493, fonction #1050), par exemple une
 * boîte d'essai de la Messagerie de La Suite (OX App Suite, Dovecot, Postfix).
 *
 *   cd server
 *   read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\n%s\n' "$IDENTIFIANT" "$MOT_DE_PASSE" \
 *     | ESSAI_MESSAGERIE_ADRESSE=essai@ministere.fr bun --env-file=../.env scripts/essai-messagerie.ts
 *
 * Il lit DEUX LIGNES SUR L'ENTRÉE STANDARD, l'identifiant puis le mot de passe de la boîte d'essai,
 * comme `messagerie-acces.ts` : jamais en argument ni dans une variable, et il refuse une entrée qui
 * est un terminal, où le mot de passe s'afficherait. L'accès ne va pas au coffre du déploiement : il
 * reste dans la mémoire du script, le temps de l'essai.
 *
 * Variables :
 *  - `MESSAGERIE_IMAP_URL`, `MESSAGERIE_SMTP_URL`, `MESSAGERIE_DOMAINES` (et `MCP_ALLOWED_HOSTS`,
 *    `MESSAGERIE_COPIE_ENVOYES`) : celles du serveur, avec les mêmes règles ;
 *  - `ESSAI_MESSAGERIE_ADRESSE` : l'adresse de la boîte d'essai, dans `MESSAGERIE_DOMAINES`.
 *    L'expéditeur, et le seul destinataire de tout ce que l'essai écrit ;
 *  - `ESSAI_MESSAGERIE_ENVOI`, facultative : posée, l'essai envoie un message, à cette adresse, qui
 *    doit être celle de la boîte d'essai. Toute autre est refusée avant toute connexion ;
 *  - `ESSAI_MESSAGERIE_ATTENTE`, facultative : combien de secondes attendre la réception (60).
 *
 * Le bilan (`tests/support/essai-messagerie.ts`) dit chaque étape sans accès, adresse, objet ni
 * corps. Code de sortie : 0 si aucune étape n'échoue, 1 sinon, 2 si l'essai n'a pas commencé.
 */

import { messagerieFor, messagerieSetupCause } from "../src/plugins/catalogue";
import { adresseNue, horsOrganisation } from "../src/plugins/messagerie";
import { accesLuSurEntree } from "../src/plugins/messagerie-coffre";
import { MESSAGERIE_VARIABLES } from "../src/plugins/messagerie-config";
import {
  bilanEnTexte,
  jouerEssaiMessagerie,
} from "../tests/support/essai-messagerie";

function arreter(message: string): never {
  console.error(message);
  process.exit(2);
}

if (import.meta.main) {
  // Avant toute lecture et toute connexion : tapé dans un terminal, le mot de passe s'afficherait.
  if (process.stdin.isTTY)
    arreter(
      [
        "L'entrée standard est un terminal : le mot de passe s'y afficherait en clair. Rien n'a été lu.",
        "Passez l'identifiant et le mot de passe par un tube, le mot de passe lu sans écho :",
        `  read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\\n%s\\n' "$IDENTIFIANT" "$MOT_DE_PASSE" | ESSAI_MESSAGERIE_ADRESSE=<adresse> bun scripts/essai-messagerie.ts`,
        "(guide des administrateurs, « Essai rejouable sur une boîte de test »).",
      ].join("\n"),
    );
  const env = process.env;
  const manquantes = [
    ...MESSAGERIE_VARIABLES,
    "ESSAI_MESSAGERIE_ADRESSE",
  ].filter((nom) => !env[nom]?.trim());
  if (manquantes.length)
    arreter(
      `Variables manquantes : ${manquantes.join(", ")}. Rien n'a été lu ni connecté.`,
    );
  const configuration = messagerieFor(env);
  if (!configuration)
    arreter(
      `${messagerieSetupCause(env) ?? "La messagerie n'est pas configurée."} Rien n'a été lu ni connecté.`,
    );
  const adresse = (env.ESSAI_MESSAGERIE_ADRESSE ?? "").trim();
  const nue = adresseNue(adresse);
  if (!nue)
    arreter(
      "ESSAI_MESSAGERIE_ADRESSE doit être une adresse nue, comme essai@ministere.fr. Rien n'a été lu ni connecté.",
    );
  if (horsOrganisation([nue], configuration.domaines).length)
    arreter(
      "ESSAI_MESSAGERIE_ADRESSE doit être dans un domaine de MESSAGERIE_DOMAINES : le brouillon et l'envoi n'adressent que l'organisation. Rien n'a été lu ni connecté.",
    );
  const envoi = env.ESSAI_MESSAGERIE_ENVOI?.trim();
  if (envoi) {
    const destinataire = adresseNue(envoi);
    // La même boîte : partie locale exacte, domaine sans égard à la casse ni à l'écriture.
    const meme =
      !!destinataire &&
      destinataire.domaine === nue.domaine &&
      envoi.slice(0, envoi.lastIndexOf("@")) ===
        adresse.slice(0, adresse.lastIndexOf("@"));
    if (!meme)
      arreter(
        "ESSAI_MESSAGERIE_ENVOI : l'essai n'envoie qu'à la boîte d'essai elle-même (ESSAI_MESSAGERIE_ADRESSE). Rien n'a été lu ni connecté.",
      );
  }
  const attente = Number(env.ESSAI_MESSAGERIE_ATTENTE ?? 60);
  if (!Number.isInteger(attente) || attente < 1 || attente > 600)
    arreter(
      "ESSAI_MESSAGERIE_ATTENTE doit être un nombre entier de secondes, de 1 à 600.",
    );
  let acces: ReturnType<typeof accesLuSurEntree>;
  try {
    acces = accesLuSurEntree(await Bun.stdin.text(), adresse);
  } catch (erreur) {
    arreter(
      `${erreur instanceof Error ? erreur.message : "L'entrée ne se lit pas."} Rien n'a été connecté.`,
    );
  }
  let bilan: Awaited<ReturnType<typeof jouerEssaiMessagerie>>;
  try {
    bilan = await jouerEssaiMessagerie({
      environnement: env,
      acces,
      envoyer: !!envoi,
      attenteReceptionMs: attente * 1000,
    });
  } catch (erreur) {
    // Le code seul : le message d'une bibliothèque pourrait recopier ce que le serveur a dit.
    const code = (erreur as { code?: unknown } | null)?.code;
    console.error(
      `L'essai s'est interrompu${typeof code === "string" ? ` (${code})` : ""}. Le nettoyage a été tenté : vérifiez qu'aucun dossier EssaiEscouade- ne reste dans la boîte d'essai.`,
    );
    process.exit(1);
  }
  console.info(bilanEnTexte(bilan));
  process.exit(bilan.reussi ? 0 : 1);
}
