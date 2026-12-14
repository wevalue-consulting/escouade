// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isNeverAllowedHostname } from "../computer/target";

/**
 * La configuration de l'agenda de l'organisation, par CalDAV (#1051) : l'adresse du serveur et le
 * fuseau dans lequel les heures sont lues et proposées.
 *
 * Chaque administration a son agenda : OX App Suite (La Suite de l'État), Calendars (SabreDAV, Suite
 * territoriale), BlueMind, SOGo, Nextcloud, Zimbra. Aucun hôte n'est épinglé. L'exploitant écrit
 * `AGENDA_CALDAV_URL` dans `.env`, et ce module est le seul à la lire, à chaque usage.
 *
 * FERMÉE PAR DÉFAUT. Tant que la variable n'est pas posée et valide, l'application Agenda n'est pas
 * offerte et aucun appel ne part. Une variable invalide ferme tout : elle n'est jamais complétée.
 *
 * LE CHIFFREMENT est exigé : `https://`. Un hôte nommé dans `MCP_ALLOWED_HOSTS` est seul admis en
 * `http://`, comme pour les autres connecteurs : une pile de test sur la machine.
 *
 * AUCUN IDENTIFIANT ICI. L'accès de chaque personne est dans le coffre (`agenda-coffre.ts`) : une
 * adresse qui en porte est refusée.
 */

type Environment = Record<string, string | undefined>;

export const AGENDA_VARIABLE = "AGENDA_CALDAV_URL";
export const AGENDA_FUSEAU_VARIABLE = "AGENDA_FUSEAU";
/** Le fuseau par défaut : celui de la métropole. */
export const FUSEAU_PAR_DEFAUT = "Europe/Paris";

export type ConfigurationAgenda = {
  /** L'adresse donnée par l'exploitant, sans paramètre ni fragment : origine, et chemin éventuel. */
  url: URL;
  /** Le fuseau IANA des heures lues et proposées (`AGENDA_FUSEAU`, sinon Europe/Paris). */
  fuseau: string;
};

/** Un fuseau IANA que le moteur JavaScript connaît, ou null. */
export function fuseauConnu(nom: string): string | null {
  const ecrit = nom.trim();
  if (!ecrit || ecrit.length > 64) return null;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: ecrit,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function configurationAgenda(
  environment: Environment,
  hotesAdmis: ReadonlySet<string>,
):
  | { ok: true; configuration: ConfigurationAgenda }
  | { ok: false; cause: string } {
  const brut = environment[AGENDA_VARIABLE]?.trim() ?? "";
  if (!brut) return { ok: false, cause: `${AGENDA_VARIABLE} n'est pas posée.` };
  let url: URL;
  try {
    url = new URL(brut);
  } catch {
    return { ok: false, cause: `${AGENDA_VARIABLE} n'est pas une adresse.` };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return {
      ok: false,
      cause: `${AGENDA_VARIABLE} doit commencer par https://.`,
    };
  if (!url.hostname)
    return { ok: false, cause: `${AGENDA_VARIABLE} ne nomme aucun hôte.` };
  if (url.hostname.endsWith("."))
    return {
      ok: false,
      cause: `${AGENDA_VARIABLE} doit nommer son hôte sans point final.`,
    };
  if (url.username || url.password)
    return {
      ok: false,
      cause: `${AGENDA_VARIABLE} ne doit porter ni nom d'utilisateur ni mot de passe : l'accès de chaque personne est dans le coffre.`,
    };
  if (url.search || url.hash || brut.includes("?") || brut.includes("#"))
    return {
      ok: false,
      cause: `${AGENDA_VARIABLE} ne doit porter ni paramètre ni fragment.`,
    };
  const host = url.hostname.toLowerCase();
  if (isNeverAllowedHostname(host))
    return {
      ok: false,
      cause: `${AGENDA_VARIABLE} nomme l'adresse qui garde les identifiants du cloud de ce déploiement.`,
    };
  if (url.protocol === "http:") {
    const port = url.port || "80";
    if (!hotesAdmis.has(host) && !hotesAdmis.has(`${host}:${port}`))
      return {
        ok: false,
        cause: `${AGENDA_VARIABLE} doit commencer par https:// : le clair n'est admis que pour un hôte nommé dans MCP_ALLOWED_HOSTS.`,
      };
  }
  const fuseauEcrit = environment[AGENDA_FUSEAU_VARIABLE]?.trim() ?? "";
  const fuseau = fuseauEcrit ? fuseauConnu(fuseauEcrit) : FUSEAU_PAR_DEFAUT;
  if (!fuseau)
    return {
      ok: false,
      cause: `${AGENDA_FUSEAU_VARIABLE} doit nommer un fuseau IANA, comme Europe/Paris ou America/Cayenne.`,
    };
  if (!url.pathname.endsWith("/")) url.pathname = `${url.pathname}/`;
  return { ok: true, configuration: { url, fuseau } };
}

/** Ce que lit le modèle quand l'agenda est fermé. `Refused.` est mis devant par l'appel. */
export function agendaFermePourLeModele(cause: string): string {
  return `L'agenda n'est pas configuré sur ce déploiement : ${cause} Rien n'a été lu ni inscrit.`;
}

/** Ce que lit l'administrateur qui veut ajouter l'agenda alors qu'il est fermé. */
export function agendaFermePourLAdministrateur(
  cause: string,
  produit: string,
): string {
  return `L'agenda n'est pas configuré : posez ${AGENDA_VARIABLE} dans la configuration du serveur, puis redémarrez ${produit}. ${cause}`;
}
