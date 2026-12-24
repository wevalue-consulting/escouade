// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type IssueDeRecherche,
  lireEnteteDeRecherche,
} from "@openbot/shared/messagerie-recherche";
import { locale } from "../i18n";

/**
 * Escouade (#2041) : les phrases qu'Escouade écrit autour du résultat d'une application, dites à la
 * personne. Elles sont en anglais, pour le modèle, et l'étape dépliée les montrait telles quelles.
 *
 * Seule la phrase d'Escouade change, à sa place exacte : devant l'enveloppe du contenu extérieur, ou à sa
 * première ligne. Tout le reste vient d'un tiers, une phrase identique comprise, et se montre tel quel.
 */
const ERREUR = "The vendor reported an error:\n";
const ENVELOPPE =
  /^CRITICAL: The following connector (result|error) [^\n]*\n<untrusted_data source="connector \1">\n/;

const RECHERCHE: Record<IssueDeRecherche, (dossier: string) => string> = {
  trouves: (dossier) =>
    `Courriels du dossier « ${dossier} » qui répondent à la recherche, du plus récent au plus ancien :`,
  aucun: (dossier) =>
    `Aucun courriel du dossier « ${dossier} » ne répond à la recherche.`,
  partielle: (dossier) =>
    `Recherche partielle dans le dossier « ${dossier} ». Des courriels n'ont pas été vérifiés ou ne sont pas montrés. Précisez les dates ou les autres critères.`,
};

/** En français, le même résultat, ses phrases traduites ; undefined quand il n'y en a pas. */
export function phrasesDuServeurPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr") return;
  if (answer.startsWith(ERREUR)) {
    const cause = answer.slice(ERREUR.length);
    return ENVELOPPE.exec(cause)?.[1] === "error"
      ? `L'application a signalé une erreur :\n${cause}`
      : undefined;
  }
  if (name !== "mcp__messagerie__search_mail") return;
  const debut = ENVELOPPE.exec(answer);
  if (debut?.[1] !== "result") return;
  const contenu = answer.slice(debut[0].length);
  const fin = contenu.indexOf("\n");
  const lu = lireEnteteDeRecherche(contenu.slice(0, fin));
  return lu
    ? `${debut[0]}${RECHERCHE[lu.issue](lu.dossier)}${contenu.slice(fin)}`
    : undefined;
}
