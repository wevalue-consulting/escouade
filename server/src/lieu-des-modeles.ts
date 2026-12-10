// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { elide } from "@openbot/shared/elision";
import { productName } from "@openbot/shared/product-name";
import { isLoopbackHost } from "@openbot/shared/this-machine";

/**
 * Escouade (#589) : où chaque modèle est servi, et le refus d'un modèle servi hors de l'Union
 * européenne sur une instance qui l'exige.
 *
 * Décision produit du 7 décembre 2026 : sur l'instance d'un client, le modèle est au choix du client,
 * mais jamais servi hors d'Europe. Le produit l'empêche, et l'administrateur voit, dans
 * Administration > Fournisseurs, où part chaque donnée selon le modèle.
 *
 * LE LIEU VIENT DE L'ADRESSE ÉCRITE, JAMAIS D'UN APPEL. Aucune requête ne part pour le savoir : ni
 * géolocalisation, ni DNS, ni question au fournisseur. Le lieu se lit, dans cet ordre :
 *
 * 1. dans la table des hôtes que le produit connaît ({@link HOTES_CONNUS}) : Albert et l'adresse
 *    européenne de Mistral dans l'Union européenne ; OpenAI, Anthropic, Google, xAI et OpenRouter
 *    hors d'elle ;
 * 2. dans l'adresse elle-même, quand elle est locale ou privée (boucle locale, adresse privée, nom
 *    sans point ou d'un domaine réservé au réseau interne) : le modèle est servi sur l'instance ;
 * 3. dans la déclaration de l'exploitant, `MODELES_HOTES_UE` : les hôtes qu'il sait servis dans
 *    l'Union européenne. Un hôte que le produit sait servi hors d'elle ne s'y déclare pas ;
 * 4. sinon, le lieu est inconnu. **Un lieu inconnu ne compte jamais comme l'Union européenne.**
 *
 * L'EXIGENCE. `MODELES_EN_UE=exige` refuse au démarrage toute adresse de modèle écrite dont le lieu
 * n'est pas l'Union européenne ({@link refusDesModelesHorsUe}, appelée par `loadConfig`), et
 * Administration > Fournisseurs refuse d'autoriser un tel modèle ({@link refusDeLaListeHorsUe}). Sans
 * la variable, rien ne change : le lieu est seulement dit.
 *
 * UNE ADRESSE LOCALE OU PRIVÉE NE DIT PAS OÙ VA CE QU'ELLE REÇOIT. Une passerelle sur l'hôte
 * (`host.docker.internal:4000`, qui relaie vers `api.openai.com`), un nom sans point résolu par les
 * domaines de recherche du DNS, un service Kubernetes `ExternalName` ou un `.local` qui pointe
 * ailleurs envoient plus loin, et rien dans l'adresse ne le montre. Avec l'exigence, une telle
 * adresse n'est donc admise que si l'exploitant la déclare dans `MODELES_HOTES_UE` : par cette
 * déclaration, il atteste que rien n'en sort hors de l'Union européenne. Le produit ne le vérifie
 * pas, et ne le peut pas sans appel. Sans l'exigence, elle est seulement dite « sur ce déploiement ».
 *
 * Les textes citent le nom du produit : ils sont construits à l'appel (`shared/product-name.ts`).
 */

type Environment = Record<string, string | undefined>;

/** Où un modèle est servi. */
export type Lieu = "ue" | "instance" | "hors-ue" | "inconnu";

/** D'où le produit tient ce lieu. `null` pour un lieu inconnu. */
export type OrigineDuLieu = "produit" | "exploitant" | "adresse-locale";

export type LieuDeService = {
  lieu: Lieu;
  /** L'hôte de l'adresse, tel que l'URL le lit ; `null` quand aucune adresse ne le dit. */
  hote: string | null;
  origine: OrigineDuLieu | null;
  /** Le fournisseur que le produit reconnaît à cet hôte, pour un hôte de sa table. */
  fournisseur?: string;
  /**
   * Admis sur cette instance : toujours sans `MODELES_EN_UE=exige` ; avec elle, seulement dans
   * l'Union européenne, ou à une adresse locale ou privée que l'exploitant déclare dans
   * `MODELES_HOTES_UE`.
   */
  admis: boolean;
};

/**
 * Ce qui part à une adresse de modèle. `conversations` : l'adresse du fournisseur des collègues IA
 * intégrés (conversations, titres, choix du destinataire, apprentissage, résumé d'un appel vocal, et
 * pour `OPENAI_BASE_URL` le rappel par sens des mémoires et les collections Albert). `autre` : une
 * autre adresse de modèles écrite, que lisent les harnais, et pour `OPENAI_BASE_URL` la mémoire.
 */
export type UsageDuModele =
  | "conversations"
  | "autre"
  | "conteneurs"
  | "dictee"
  | "ocr"
  | "voix"
  | "relais";

export type LieuDUnUsage = LieuDeService & {
  usage: UsageDuModele;
  /** La variable qui porte l'adresse : ce que l'exploitant change. */
  variable: string;
};

export type LieuxDesModeles = {
  /** `MODELES_EN_UE=exige`. */
  exigeUe: boolean;
  /** Chaque adresse de modèle écrite, dans l'ordre où l'écran les montre. */
  usages: LieuDUnUsage[];
  /**
   * Le lieu d'un modèle de la liste des modèles autorisés, par son préfixe (`openai/…`,
   * `anthropic/…`) : celui de l'adresse de ce fournisseur, inconnu quand elle n'est pas écrite.
   */
  parFournisseur: { openai: LieuDeService; anthropic: LieuDeService };
  /** Le lieu d'un modèle sans fournisseur connu, celui d'un collègue IA distant par exemple. */
  inconnu: LieuDeService;
};

export const VARIABLE_EXIGENCE = "MODELES_EN_UE";
export const VARIABLE_HOTES_UE = "MODELES_HOTES_UE";
const VALEUR_EXIGE = "exige";

/**
 * Les hôtes dont le produit connaît le lieu de service, au nom exact. Une autre adresse du même
 * fournisseur (une région, un sous-domaine) n'en hérite pas : son lieu est inconnu, et l'exploitant
 * le déclare s'il le sait.
 *
 * - Albert (DINUM) est hébergé en France.
 * - Mistral sert ses modèles dans l'Union européenne à son adresse européenne, celle que le guide
 *   donne (`api.eu.mistral.ai`). `api.mistral.ai` n'est pas dans la table : son lieu est inconnu.
 * - OpenAI, Anthropic, Google, xAI et OpenRouter, à leur adresse publique, servent hors de l'Union
 *   européenne, ou sans garantie qu'elle reste dans l'Union européenne.
 */
export const HOTES_CONNUS: Readonly<
  Record<string, { lieu: "ue" | "hors-ue"; fournisseur: string }>
> = Object.freeze({
  "albert.api.etalab.gouv.fr": { lieu: "ue", fournisseur: "Albert" },
  "api.eu.mistral.ai": { lieu: "ue", fournisseur: "Mistral" },
  "api.openai.com": { lieu: "hors-ue", fournisseur: "OpenAI" },
  "api.anthropic.com": { lieu: "hors-ue", fournisseur: "Anthropic" },
  "generativelanguage.googleapis.com": {
    lieu: "hors-ue",
    fournisseur: "Google",
  },
  "api.x.ai": { lieu: "hors-ue", fournisseur: "xAI" },
  "openrouter.ai": { lieu: "hors-ue", fournisseur: "OpenRouter" },
});

/** Les domaines réservés à un réseau interne : un nom qui y finit ne se résout pas sur Internet. */
const DOMAINES_INTERNES = [
  ".internal",
  ".local",
  ".localhost",
  ".home.arpa",
  ".lan",
];

/** Un nom d'hôte tel qu'on l'écrit : des étiquettes de lettres, chiffres et tirets, séparées par des points. */
const NOM_D_HOTE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Une entrée de `MODELES_HOTES_UE`, telle que l'URL écrit l'hôte, ou `null` : un nom d'hôte, ou une
 * adresse IPv6 avec ou sans crochets (`fd12::1`), celle d'un service du réseau privé, que l'URL écrit
 * entre crochets.
 */
function hoteDeclare(entree: string): string | null {
  if (NOM_D_HOTE.test(entree)) return entree;
  const v6 = entree.replace(/^\[|\]$/g, "");
  if (!v6.includes(":") || !/^[0-9a-f:.]+$/.test(v6)) return null;
  try {
    return new URL(`http://[${v6}]/`).hostname;
  } catch {
    return null;
  }
}

/** `MODELES_EN_UE` : vrai pour `exige`, faux absente ou vide ; toute autre valeur refuse le démarrage. */
export function exigeUe(environment: Environment): boolean {
  const valeur = environment[VARIABLE_EXIGENCE]?.trim();
  if (!valeur) return false;
  if (valeur === VALEUR_EXIGE) return true;
  throw new Error(
    `La valeur « ${valeur} » de ${VARIABLE_EXIGENCE} n'est pas reconnue : la seule valeur admise est ${VALEUR_EXIGE}. Pour ne rien exiger, retirez la ligne.`,
  );
}

/**
 * `MODELES_HOTES_UE` : les hôtes que l'exploitant déclare servis dans l'Union européenne, séparés
 * par des virgules ou des espaces. Une entrée qui n'est pas un nom d'hôte seul (un schéma, un port,
 * un chemin, une étoile), ou un hôte que le produit sait servi hors de l'Union européenne, refuse le
 * démarrage : une déclaration qui ne déclare rien, ou qui contredit le produit, ne passe pas en
 * silence.
 */
export function hotesDeclaresUe(environment: Environment): ReadonlySet<string> {
  const hotes = new Set<string>();
  for (const brute of (environment[VARIABLE_HOTES_UE] ?? "").split(/[\s,]+/)) {
    const lue = brute.trim().toLowerCase().replace(/\.+$/, "");
    if (!lue) continue;
    const entree = hoteDeclare(lue);
    if (!entree)
      throw new Error(
        `${VARIABLE_HOTES_UE} contient « ${brute.trim()} », qui n'est pas un nom d'hôte. Écrivez chaque hôte seul, sans https://, sans port ni chemin, par exemple modeles.exemple.fr ou 10.0.0.5, séparés par des virgules.`,
      );
    const connu = HOTES_CONNUS[entree];
    if (connu?.lieu === "hors-ue")
      throw new Error(
        `${VARIABLE_HOTES_UE} contient ${entree}, ${elide("que", productName())} sait servi hors de l'Union européenne (${connu.fournisseur}) : il ne peut pas y être déclaré. Retirez-le de ${VARIABLE_HOTES_UE}.`,
      );
    hotes.add(entree);
  }
  return hotes;
}

/** L'hôte d'une adresse, en minuscules et sans point final ; `null` pour une adresse illisible. */
export function hoteDe(adresse: string): string | null {
  try {
    const hote = new URL(adresse).hostname.toLowerCase().replace(/\.+$/, "");
    return hote || null;
  } catch {
    return null;
  }
}

/**
 * Un hôte servi sur l'instance elle-même, ou sur son réseau privé : la boucle locale, une adresse
 * privée (10/8, 172.16/12, 192.168/16, fc00::/7), un nom sans point (un service de la composition)
 * ou d'un domaine réservé au réseau interne, comparé sur une frontière d'étiquette (`.local`, pas
 * `local` : `api.local.exemple.com` et `modeles.exemplelocal` n'en sont pas). Une adresse de lien
 * local (169.254/16, celle des identifiants du cloud) n'en est pas : elle reste inconnue.
 */
export function surLInstance(hote: string): boolean {
  if (isLoopbackHost(hote)) return true;
  const nu = hote.replace(/^\[|\]$/g, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(nu);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return (
      a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    );
  }
  if (nu.includes(":")) return /^f[cd][0-9a-f]{2}:/.test(nu);
  if (!nu.includes(".")) return true;
  return DOMAINES_INTERNES.some((domaine) => nu.endsWith(domaine));
}

type Contexte = { exige: boolean; hotesUe: ReadonlySet<string> };

function contexteDe(environment: Environment): Contexte {
  return { exige: exigeUe(environment), hotesUe: hotesDeclaresUe(environment) };
}

/**
 * Avec l'exigence, seule l'Union européenne est admise. Une adresse locale ou privée l'est à part
 * ({@link lieuDeLHote}) : déclarée, seulement.
 */
function admisDans(lieu: Lieu, contexte: Contexte): boolean {
  return !contexte.exige || lieu === "ue";
}

/** Le lieu d'un hôte, ou d'aucun : inconnu. */
function lieuDeLHote(hote: string | null, contexte: Contexte): LieuDeService {
  if (!hote)
    return {
      lieu: "inconnu",
      hote: null,
      origine: null,
      admis: admisDans("inconnu", contexte),
    };
  const connu = HOTES_CONNUS[hote];
  if (connu)
    return {
      lieu: connu.lieu,
      hote,
      origine: "produit",
      fournisseur: connu.fournisseur,
      admis: admisDans(connu.lieu, contexte),
    };
  if (surLInstance(hote)) {
    // Servie sur l'instance, mais elle peut relayer plus loin : l'exploitant atteste que non.
    const declaree = contexte.hotesUe.has(hote);
    return {
      lieu: "instance",
      hote,
      origine: declaree ? "exploitant" : "adresse-locale",
      admis: !contexte.exige || declaree,
    };
  }
  if (contexte.hotesUe.has(hote))
    return { lieu: "ue", hote, origine: "exploitant", admis: true };
  return {
    lieu: "inconnu",
    hote,
    origine: null,
    admis: admisDans("inconnu", contexte),
  };
}

/** Le lieu d'une adresse écrite, avec l'exigence et les déclarations de cet environnement. */
export function lieuDeLAdresse(
  adresse: string | null | undefined,
  environment: Environment,
): LieuDeService {
  return lieuDeLHote(
    adresse?.trim() ? hoteDe(adresse.trim()) : null,
    contexteDe(environment),
  );
}

function ecrite(environment: Environment, name: string): string | undefined {
  return environment[name]?.trim() || undefined;
}

/** Le relais OAuth des modèles (`OPENBOT_MODEL_OAUTH_FILE`) n'appelle que Google ou xAI. */
const RELAIS: Omit<LieuDeService, "admis"> = {
  lieu: "hors-ue",
  hote: null,
  origine: "produit",
  fournisseur: "Google, xAI",
};

/**
 * Chaque adresse de modèle écrite dans cet environnement, avec ce qui y part et son lieu. Le
 * fournisseur des collègues IA intégrés (`provider`, celui du paquet ou de `BOT_PROVIDER`) dit
 * laquelle des deux adresses reçoit les conversations ; sans lui, `OPENAI_BASE_URL`.
 */
export function usagesDesModeles(
  environment: Environment,
  provider: "openai" | "anthropic" = "openai",
): LieuDUnUsage[] {
  const contexte = contexteDe(environment);
  const usages: LieuDUnUsage[] = [];
  const ajouter = (
    usage: UsageDuModele,
    variable: string,
    adresse: string | undefined,
  ) => {
    if (!adresse) return;
    usages.push({
      usage,
      variable,
      ...lieuDeLHote(hoteDe(adresse), contexte),
    });
  };
  const principale =
    provider === "anthropic" ? "ANTHROPIC_BASE_URL" : "OPENAI_BASE_URL";
  ajouter("conversations", principale, ecrite(environment, principale));
  for (const variable of [
    "OPENAI_BASE_URL",
    "ANTHROPIC_BASE_URL",
    "GOOGLE_GENERATIVE_AI_BASE_URL",
  ])
    if (variable !== principale)
      ajouter("autre", variable, ecrite(environment, variable));
  ajouter(
    "conteneurs",
    "OPENAI_CONTAINER_BASE_URL",
    ecrite(environment, "OPENAI_CONTAINER_BASE_URL"),
  );
  ajouter(
    "dictee",
    "TRANSCRIPTION_BASE_URL",
    ecrite(environment, "TRANSCRIPTION_BASE_URL"),
  );
  ajouter("ocr", "OCR_BASE_URL", ecrite(environment, "OCR_BASE_URL"));
  // La voix de xAI est nommée par son fournisseur ; celle d'OpenAI par son adresse (`voice/config.ts`).
  if (ecrite(environment, "VOICE_PROVIDER") === "xai-realtime")
    ajouter("voix", "VOICE_PROVIDER", "https://api.x.ai");
  else ajouter("voix", "VOICE_BASE_URL", ecrite(environment, "VOICE_BASE_URL"));
  if (ecrite(environment, "OPENBOT_MODEL_OAUTH_FILE"))
    usages.push({
      usage: "relais",
      variable: "OPENBOT_MODEL_OAUTH_FILE",
      ...RELAIS,
      admis: admisDans(RELAIS.lieu, contexte),
    });
  return usages;
}

/** Ce que l'écran Fournisseurs lit : `GET /api/models/lieux`. */
export function lieuxDesModeles(
  environment: Environment,
  provider: "openai" | "anthropic" = "openai",
): LieuxDesModeles {
  return {
    exigeUe: exigeUe(environment),
    usages: usagesDesModeles(environment, provider),
    parFournisseur: {
      openai: lieuDeLAdresse(
        ecrite(environment, "OPENAI_BASE_URL"),
        environment,
      ),
      anthropic: lieuDeLAdresse(
        ecrite(environment, "ANTHROPIC_BASE_URL"),
        environment,
      ),
    },
    inconnu: lieuDeLAdresse(null, environment),
  };
}

/** Ce que l'exploitant fait pour une variable refusée, hormis écrire une adresse dans l'Union européenne. */
const AUTREMENT: Readonly<Record<UsageDuModele, (variable: string) => string>> =
  {
    conversations: (variable) =>
      `écrivez-y l'adresse d'un fournisseur servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez ${variable} avec sa clé`,
    autre: (variable) =>
      `écrivez-y l'adresse d'un fournisseur servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez ${variable} avec sa clé`,
    conteneurs: (variable) =>
      `écrivez-y l'adresse d'un fournisseur servi dans l'Union européenne, ou retirez ${variable}`,
    dictee: () =>
      "écrivez dans TRANSCRIPTION_BASE_URL l'adresse d'un service de dictée servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez les quatre variables TRANSCRIPTION_*",
    ocr: () =>
      "écrivez dans OCR_BASE_URL l'adresse européenne de Mistral (https://api.eu.mistral.ai/v1), ou retirez les quatre variables OCR_*",
    voix: () =>
      "écrivez dans VOICE_BASE_URL l'adresse d'un service de voix servi dans l'Union européenne, ou retirez les variables VOICE_*",
    relais: () => "retirez OPENBOT_MODEL_OAUTH_FILE",
  };

function phraseDuRefus(usage: LieuDUnUsage): string {
  const produit = productName();
  if (usage.usage === "relais")
    return `- ${usage.variable} relaie les appels d'un harnais à Google ou à xAI, servis hors de l'Union européenne : ${AUTREMENT.relais(usage.variable)}.`;
  const quoi =
    usage.variable === "VOICE_PROVIDER"
      ? `VOICE_PROVIDER=xai-realtime appelle ${usage.hote}`
      : `${usage.variable} nomme ${usage.hote ?? "une adresse illisible"}`;
  const quoiFaire = AUTREMENT[usage.usage](usage.variable);
  if (usage.lieu === "hors-ue")
    return `- ${quoi}, servi hors de l'Union européenne (${usage.fournisseur}) : ${quoiFaire}.`;
  if (usage.lieu === "instance")
    return `- ${quoi}, une adresse locale ou privée : ${produit} ne voit pas si elle relaie plus loin, vers une passerelle ou un fournisseur. Si rien n'en sort hors de l'Union européenne, ajoutez ${usage.hote} à ${VARIABLE_HOTES_UE} ; sinon, ${quoiFaire}.`;
  if (usage.hote)
    return `- ${quoi}, dont ${produit} ne connaît pas le lieu de service. S'il est dans l'Union européenne, ajoutez ${usage.hote} à ${VARIABLE_HOTES_UE} ; sinon, ${quoiFaire}.`;
  return `- ${quoi}, dont ${produit} ne connaît pas le lieu de service : ${quoiFaire}.`;
}

/**
 * Le refus du démarrage, ou `null` : avec `MODELES_EN_UE=exige`, chaque adresse de modèle écrite
 * qui n'est pas admise (hors de l'Union européenne, de lieu inconnu, ou locale ou privée sans être
 * déclarée), une ligne chacune, avec ce qu'il faut faire. Toutes les adresses sont lues, quel que soit le fournisseur des collègues IA : une adresse
 * écrite sert à un appel ou à un autre (un harnais, la mémoire, la voix), et rien ne doit partir hors
 * de l'Union européenne. Lève aussi pour une valeur de `MODELES_EN_UE` ou de `MODELES_HOTES_UE`
 * qu'on ne comprend pas.
 */
export function refusDesModelesHorsUe(environment: Environment): string | null {
  if (!exigeUe(environment)) {
    // Lue quand même : une déclaration fautive ne doit pas attendre le jour où l'exigence est posée.
    hotesDeclaresUe(environment);
    return null;
  }
  const refuses = usagesDesModeles(environment).filter((usage) => !usage.admis);
  if (refuses.length === 0) return null;
  const produit = productName();
  return [
    `${VARIABLE_EXIGENCE}=${VALEUR_EXIGE} : ${produit} n'envoie rien à un modèle servi hors de l'Union européenne, ni à un modèle dont il ne connaît pas le lieu de service, ni à une adresse locale ou privée que ${VARIABLE_HOTES_UE} ne déclare pas.`,
    ...refuses.map(phraseDuRefus),
    `Puis redémarrez ${produit}.`,
  ].join("\n");
}

/** Le lieu d'une entrée de la liste des modèles autorisés, par son préfixe. */
export function lieuDUneEntree(
  entree: string,
  lieux: Pick<LieuxDesModeles, "parFournisseur" | "inconnu">,
): LieuDeService {
  const prefixe = entree.includes("/")
    ? entree.slice(0, entree.indexOf("/"))
    : "";
  return prefixe === "openai" || prefixe === "anthropic"
    ? lieux.parFournisseur[prefixe]
    : lieux.inconnu;
}

/**
 * Les entrées de la liste des modèles autorisés que cette instance refuse : avec
 * `MODELES_EN_UE=exige`, celles dont l'adresse n'est pas admise. Une entrée
 * sans fournisseur (le modèle d'un collègue IA distant) a un lieu inconnu : elle est refusée.
 */
export function entreesHorsUe(
  entrees: readonly string[],
  environment: Environment,
): string[] {
  if (!exigeUe(environment)) return [];
  const lieux = lieuxDesModeles(environment);
  return entrees.filter((entree) => !lieuDUneEntree(entree, lieux).admis);
}

/**
 * Le refus du démarrage pour `MODEL_ALLOWLIST`, ou `null`. Même règle que l'écran : la liste fixée
 * par la configuration n'autorise pas un modèle que cette instance refuse.
 */
export function refusDeLaListeHorsUe(
  entrees: readonly string[],
  environment: Environment,
): string | null {
  const refusees = entreesHorsUe(entrees, environment);
  if (refusees.length === 0) return null;
  const produit = productName();
  const un = refusees.length === 1;
  return `${VARIABLE_EXIGENCE}=${VALEUR_EXIGE}, mais MODEL_ALLOWLIST autorise ${refusees.join(", ")}, qui ${un ? "n'est pas servi" : "ne sont pas servis"} dans l'Union européenne, ou dont ${produit} ne connaît pas le lieu de service. Retirez-${un ? "le" : "les"} de MODEL_ALLOWLIST, puis redémarrez ${produit}.`;
}

/**
 * L'avertissement du démarrage pour une liste enregistrée à l'écran, avant l'exigence, qui autorise
 * un modèle que cette instance refuse désormais, ou `null`. Le démarrage ne refuse pas : un refus à
 * cause d'une ligne en base empêcherait l'administrateur d'ouvrir l'écran qui la corrige.
 */
export function avertissementDeLaListeHorsUe(
  entrees: readonly string[],
  environment: Environment,
): string | null {
  const refusees = entreesHorsUe(entrees, environment);
  if (refusees.length === 0) return null;
  return JSON.stringify({
    type: "model-allowlist-outside-eu",
    entries: refusees,
    message: `${VARIABLE_EXIGENCE}=${VALEUR_EXIGE}, mais la liste des modèles autorisés enregistrée dans Administration > Fournisseurs nomme des modèles qui ne sont pas servis dans l'Union européenne, ou dont ${productName()} ne connaît pas le lieu de service. Retirez-les de la liste : l'écran refuse de l'enregistrer tant qu'ils y sont.`,
  });
}
