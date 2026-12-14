// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { normalizeDomain } from "../auth/email-domain";
import { isNeverAllowedHostname } from "../computer/target";

/**
 * La configuration de la messagerie de l'organisation : où sont ses serveurs IMAP et SMTP, et quels
 * domaines sont les siens (#5).
 *
 * Chaque administration a sa messagerie (Zimbra, BlueMind, Exchange sur site) : aucun hôte n'est
 * épinglé. L'exploitant écrit les trois variables dans `.env`, et ce module est le seul à les lire,
 * à chaque usage, sans rien garder en mémoire.
 *
 * FERMÉE PAR DÉFAUT. Tant que les trois variables ne sont pas posées et valides, l'application
 * Messagerie n'est pas offerte et aucun appel ne part vers un serveur de messagerie. Une variable
 * posée mais invalide ferme tout : elle n'est jamais complétée ni devinée.
 *
 * LE CHIFFREMENT est exigé : `imaps://` et `smtps://` (TLS dès la connexion), ou `imap://` et
 * `smtp://` avec STARTTLS obligatoire. Un hôte nommé dans `MCP_ALLOWED_HOSTS` est seul admis sans
 * chiffrement, comme le http l'est pour lui : une pile de test sur la machine, un relais du réseau
 * interne que l'exploitant a nommé.
 *
 * AUCUN IDENTIFIANT ICI. Les accès de chaque personne sont dans le coffre du déploiement
 * (`messagerie-coffre.ts`), jamais dans la configuration ni dans l'adresse : une adresse qui en
 * porte est refusée.
 */

type Environment = Record<string, string | undefined>;

/** Les trois variables qui ouvrent la messagerie, toutes requises. */
export const MESSAGERIE_VARIABLES = [
  "MESSAGERIE_IMAP_URL",
  "MESSAGERIE_SMTP_URL",
  "MESSAGERIE_DOMAINES",
] as const;

/**
 * Comment la connexion est chiffrée : `tls` dès la connexion, `starttls` exigé, ou `opportuniste`
 * (STARTTLS si le serveur l'offre, sinon en clair), ce dernier pour un hôte de `MCP_ALLOWED_HOSTS`
 * seulement.
 */
export type Chiffrement = "tls" | "starttls" | "opportuniste";

export type ServeurMessagerie = {
  host: string;
  port: number;
  chiffrement: Chiffrement;
};

export type ConfigurationMessagerie = {
  imap: ServeurMessagerie;
  smtp: ServeurMessagerie;
  /** Les domaines de l'organisation, en minuscules et en punycode, sans doublon. */
  domaines: readonly string[];
  /**
   * Après un envoi accepté, déposer sa copie dans le dossier des messages envoyés de la personne
   * (#1402). Vrai par défaut : OX App Suite, Dovecot, BlueMind, Zimbra et Exchange sur site ne
   * gardent pas eux-mêmes ce qu'on leur soumet en SMTP. `MESSAGERIE_COPIE_ENVOYES=non` le coupe,
   * pour une messagerie qui garde déjà la copie.
   */
  copieEnvoyes: boolean;
};

/** La variable facultative qui coupe la copie dans les envoyés (#1402). */
export const MESSAGERIE_COPIE_ENVOYES = "MESSAGERIE_COPIE_ENVOYES";

type Protocole = "imap" | "smtp";

/** Les schémas admis, leur port par défaut et leur chiffrement. */
const SCHEMAS: Record<
  Protocole,
  Record<string, { port: number; chiffrement: "tls" | "starttls" }>
> = {
  imap: {
    "imaps:": { port: 993, chiffrement: "tls" },
    "imap:": { port: 143, chiffrement: "starttls" },
  },
  smtp: {
    "smtps:": { port: 465, chiffrement: "tls" },
    "smtp:": { port: 587, chiffrement: "starttls" },
  },
};

/** Un domaine : des étiquettes de lettres, chiffres et tirets, au moins deux. */
const DOMAINE =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

function serveur(
  nom: (typeof MESSAGERIE_VARIABLES)[number],
  protocole: Protocole,
  brut: string,
  hotesAdmis: ReadonlySet<string>,
): { ok: true; serveur: ServeurMessagerie } | { ok: false; cause: string } {
  let url: URL;
  try {
    url = new URL(brut);
  } catch {
    return { ok: false, cause: `${nom} n'est pas une adresse.` };
  }
  const schema = SCHEMAS[protocole][url.protocol];
  if (!schema) {
    const admis = Object.keys(SCHEMAS[protocole])
      .map((s) => `${s}//`)
      .join(" ou ");
    return { ok: false, cause: `${nom} doit commencer par ${admis}.` };
  }
  if (!url.hostname) return { ok: false, cause: `${nom} ne nomme aucun hôte.` };
  if (url.hostname.endsWith("."))
    return {
      ok: false,
      cause: `${nom} doit nommer son hôte sans point final.`,
    };
  if (url.username || url.password)
    return {
      ok: false,
      cause: `${nom} ne doit porter ni nom d'utilisateur ni mot de passe : les accès de chaque personne sont dans le coffre.`,
    };
  if (url.search || url.hash || brut.includes("?") || brut.includes("#"))
    return {
      ok: false,
      cause: `${nom} ne doit porter ni paramètre ni fragment.`,
    };
  if (url.pathname !== "" && url.pathname !== "/")
    return { ok: false, cause: `${nom} doit être l'hôte seul, sans chemin.` };
  const host = url.hostname.toLowerCase();
  if (isNeverAllowedHostname(host))
    return {
      ok: false,
      cause: `${nom} nomme l'adresse qui garde les identifiants du cloud de ce déploiement.`,
    };
  const port = url.port ? Number(url.port) : schema.port;
  const nomme =
    hotesAdmis.has(host) || hotesAdmis.has(`${host}:${port}`.toLowerCase());
  return {
    ok: true,
    serveur: {
      host,
      port,
      chiffrement:
        schema.chiffrement === "starttls" && nomme
          ? "opportuniste"
          : schema.chiffrement,
    },
  };
}

/**
 * Les domaines de l'organisation, ou ce qui ne va pas. Exacts, sans joker : `ministere.example`
 * n'admet ni `prefecture.ministere.example` ni `ministere.example.autre.example`, chacun s'écrit.
 */
function domaines(
  brut: string,
): { ok: true; domaines: string[] } | { ok: false; cause: string } {
  const lus: string[] = [];
  for (const morceau of brut.split(",")) {
    const ecrit = morceau.trim();
    if (!ecrit) continue;
    const domaine = normalizeDomain(ecrit);
    if (!domaine || !DOMAINE.test(domaine) || ecrit.includes("*"))
      return {
        ok: false,
        cause:
          "MESSAGERIE_DOMAINES doit être une liste de domaines séparés par des virgules, sans joker (ministere.example,agence.example).",
      };
    if (!lus.includes(domaine)) lus.push(domaine);
  }
  if (lus.length === 0)
    return { ok: false, cause: "MESSAGERIE_DOMAINES ne nomme aucun domaine." };
  return { ok: true, domaines: lus };
}

/**
 * La configuration de la messagerie de ce déploiement, ou ce qui ne va pas, en une phrase qui nomme
 * la variable : « MESSAGERIE_SMTP_URL n'est pas posée. ».
 *
 * `hotesAdmis` est `MCP_ALLOWED_HOSTS` déjà lu, passé par l'appelant (le catalogue).
 */
export function configurationMessagerie(
  environment: Environment,
  hotesAdmis: ReadonlySet<string>,
):
  | { ok: true; configuration: ConfigurationMessagerie }
  | { ok: false; cause: string } {
  const valeurs = MESSAGERIE_VARIABLES.map(
    (nom) => [nom, environment[nom]?.trim() ?? ""] as const,
  );
  const manquantes = valeurs
    .filter(([, valeur]) => valeur === "")
    .map(([nom]) => nom);
  if (manquantes.length > 0) {
    const nommees =
      manquantes.length === 1
        ? manquantes[0]
        : `${manquantes.slice(0, -1).join(", ")} et ${manquantes.at(-1)}`;
    return {
      ok: false,
      cause: `${nommees} ${manquantes.length > 1 ? "ne sont pas posées" : "n'est pas posée"}.`,
    };
  }
  const [[, imapBrut], [, smtpBrut], [, domainesBruts]] = valeurs;
  const imap = serveur("MESSAGERIE_IMAP_URL", "imap", imapBrut, hotesAdmis);
  if (!imap.ok) return imap;
  const smtp = serveur("MESSAGERIE_SMTP_URL", "smtp", smtpBrut, hotesAdmis);
  if (!smtp.ok) return smtp;
  const lus = domaines(domainesBruts);
  if (!lus.ok) return lus;
  // Facultative, mais posée elle doit valoir oui ou non : comme les trois autres, elle n'est jamais
  // devinée (#1402).
  const copie =
    environment[MESSAGERIE_COPIE_ENVOYES]?.trim().toLowerCase() ?? "";
  if (copie !== "" && copie !== "oui" && copie !== "non")
    return {
      ok: false,
      cause: `${MESSAGERIE_COPIE_ENVOYES} vaut oui ou non.`,
    };
  return {
    ok: true,
    configuration: {
      imap: imap.serveur,
      smtp: smtp.serveur,
      domaines: Object.freeze(lus.domaines),
      copieEnvoyes: copie !== "non",
    },
  };
}

/** Ce que lit le modèle quand la messagerie est fermée. `Refused.` est mis devant par l'appel. */
export function messagerieFermeePourLeModele(cause: string): string {
  return `La messagerie n'est pas configurée sur ce déploiement : ${cause} Aucun message n'a été lu ni envoyé.`;
}

/**
 * Ce que lit l'administrateur qui veut ajouter la messagerie alors qu'elle est fermée : les
 * variables à poser, puis la cause. Comme pour Grist, rien ne lui demande un jeton.
 */
export function messagerieFermeePourLAdministrateur(
  cause: string,
  produit: string,
): string {
  return `La messagerie n'est pas configurée : posez ${MESSAGERIE_VARIABLES.join(", ")} dans la configuration du serveur, puis redémarrez ${produit}. ${cause}`;
}
