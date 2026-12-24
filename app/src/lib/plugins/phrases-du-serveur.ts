// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type IssueDeRecherche,
  lireEnteteDeRecherche,
} from "@openbot/shared/messagerie-recherche";
import { locale } from "../i18n";
import { modeleDuServeur } from "../i18n/server-templates";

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

/**
 * #2069 : la ligne d'un courriel trouvé. Escouade y écrit « from », « (unknown sender) », « (unreadable address) », « (no date) » et
 * « (no subject) », à une place fixe. Le nom est entre guillemets et l'adresse entre chevrons : ce que
 * l'expéditeur a écrit ne peut pas prendre cette place. Une ligne d'une autre forme reste telle quelle.
 */
const COURRIEL =
  /^(- uid \d+ — )(\S+|\(no date\)) — from (\(unknown sender\)|(?:"(?:\\.|[^"\\])*" )?(?:<[^>\s]+>|\(unreadable address\))) — (.*)$/;
const dit = (qui = "") =>
  qui === "(unknown sender)"
    ? "(expéditeur inconnu)"
    : qui.replace(/\(unreadable address\)$/, "(adresse illisible)");
function courriel(ligne: string): string {
  const lu = COURRIEL.exec(ligne);
  if (!lu) return ligne;
  const [, debut, date, qui, sujet] = lu;
  return `${debut}${date === "(no date)" ? "(sans date)" : date} — de ${dit(qui)} — ${sujet === "(no subject)" ? "(sans objet)" : sujet}`;
}

/** En français, le même résultat, ses phrases traduites ; undefined quand il n'y en a pas. */
export function phrasesDuServeurPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr") return;
  if (answer.startsWith(ERREUR)) {
    const cause = answer.slice(ERREUR.length);
    const debut = ENVELOPPE.exec(cause);
    if (debut?.[1] !== "error") return;
    // #2069 : l'erreur que le connecteur a écrite lui-même se lit aussi en français.
    const fin = cause.lastIndexOf("\n</untrusted_data>");
    const erreur = cause.slice(debut[0].length, fin);
    return `L'application a signalé une erreur :\n${debut[0]}${modeleDuServeur(erreur) ?? erreur}${cause.slice(fin)}`;
  }
  // #2069 : un outil qui n'a pas répondu. Le détail du réseau suit, tel quel.
  if (answer.startsWith("That tool could not be called"))
    return modeleDuServeur(answer);
  if (name !== "mcp__messagerie__search_mail") return;
  const debut = ENVELOPPE.exec(answer);
  if (debut?.[1] !== "result") return;
  const contenu = answer.slice(debut[0].length);
  const fin = contenu.indexOf("\n");
  const lu = lireEnteteDeRecherche(contenu.slice(0, fin));
  if (!lu) return;
  const lignes = contenu.slice(fin).split("\n").map(courriel).join("\n");
  return `${debut[0]}${RECHERCHE[lu.issue](lu.dossier)}${lignes}`;
}
