// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { inFolder } from "@/lib/i18n/tool-words";
import { asText, withoutUntrustedEnvelope } from "@/lib/plugins/tool-result";

/**
 * Escouade (#2131) : le fichier qu'une étape de Fichiers a lu, ou n'a pas pu lire. L'appel ne porte
 * qu'un identifiant : quarante lectures se lisaient quarante fois « Lire un fichier · Fichiers », sans
 * dire lesquelles avaient échoué. Le nom est dans la réponse du connecteur
 * (`server/src/plugins/lasuite-drive.ts`), sous l'une de ces deux formes, et nulle part ailleurs.
 */
const LECTURE_DE_FICHIERS = "mcp__lasuite-drive__read_file";
const ERREUR = "The vendor reported an error:\n";
/** L'en-tête d'un fichier : son lien, puis l'identifiant demandé. */
const EN_TETE = /^\[((?:\\.|[^\]\\\n])+)\]\([^\n]*\)\nfileId: ([^\n]+)(?:\n|$)/;
/**
 * Un refus, écrit sans en-tête : « Escouade n'a pas lu « budget.pdf » : … », ou « … pour l'instant : … »
 * quand trop de lectures sont en cours. Le nom va jusqu'au dernier « » : » : il peut en porter un.
 */
const REFUS = /^[^«\n]{1,80} n'a pas lu « ([^\n]+) »(?: pour l'instant)? : /;
/** Un nom plus long est coupé : la ligne reste une ligne. */
const NOM_MAX = 120;

function identifiantDemande(args: unknown): unknown {
  let valeur = args;
  if (typeof valeur === "string")
    try {
      valeur = JSON.parse(valeur);
    } catch {
      return undefined;
    }
  return valeur && typeof valeur === "object"
    ? (valeur as { fileId?: unknown }).fileId
    : undefined;
}

/**
 * Le nom du fichier d'une lecture de Fichiers, ou undefined si la réponse ne le porte pas : l'étape
 * garde alors sa ligne d'avant. Un tiers choisit ce nom : il se rend en texte, sans l'échappement que
 * le connecteur écrit pour son lien Markdown.
 */
export function nomDuFichierLu(
  outil: string,
  args: unknown,
  reponse: string | undefined,
): string | undefined {
  if (outil !== LECTURE_DE_FICHIERS || reponse === undefined) return undefined;
  const erreur = reponse.startsWith(ERREUR);
  const texte = withoutUntrustedEnvelope(
    erreur ? reponse.slice(ERREUR.length) : reponse,
  );
  const [, titre, id] = EN_TETE.exec(texte) ?? [];
  const echappe =
    titre !== undefined && id === identifiantDemande(args)
      ? titre
      : erreur
        ? REFUS.exec(texte)?.[1]
        : undefined;
  const nom = echappe?.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  if (!nom) return undefined;
  const lettres = [...nom];
  return lettres.length > NOM_MAX
    ? `${lettres.slice(0, NOM_MAX - 1).join("")}…`
    : nom;
}

/** Ce que l'étape dit à côté de son libellé : « budget.xlsx dans Fichiers », ou l'application seule. */
export function sujetDeLaLecture(
  outil: string,
  args: unknown,
  reponse: string | undefined,
  application: string | undefined,
): string | undefined {
  const texte = reponse === undefined ? undefined : asText(reponse);
  const nom = nomDuFichierLu(outil, args, texte);
  return nom ? inFolder(nom, application) : application;
}
