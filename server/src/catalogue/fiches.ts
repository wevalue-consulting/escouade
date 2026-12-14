// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#96, spec 02 §1 et §5) : les fiches du catalogue de collègues IA.
 *
 * Une fiche est un petit paquet : un collègue IA ou une équipe, leurs compétences, leurs règles
 * d'action, et une description pour l'écran Catalogue. Un fichier YAML par fiche, dans le dossier
 * `catalogue/` livré avec Escouade (`CATALOGUE_LIVRE`). Elle reprend le format des collègues du
 * paquet de l'instance (`parseAgents` de `tenant-package.ts`), et l'étend :
 * - un identifiant (`id`, le nom du fichier) et une version (`version`, un entier) de fiche ;
 * - une description (`description`) : nom, tête, ce que fait le collègue en trois lignes au plus, ce
 *   qu'il lit sans demander, ce qu'il ne fait qu'après validation ;
 * - pour chaque collègue, les applications demandées par leur type dans le catalogue des
 *   applications (`applications`, par exemple `grist`) et leurs outils, jamais une adresse ni une
 *   variable du déploiement : `${NOM}` n'est pas lu dans une fiche ;
 * - pour chaque collègue, ses règles d'action (`action_rules`), `ask` et `hand_off` seulement
 *   (`approvals/regles-de-fiche.ts`, zone sensible) ;
 * - les propositions de première tâche (`starter_suggestions`), comme dans le paquet (spec 03 §3).
 *
 * UNE FICHE FAUTIVE EST ÉCARTÉE, LE SERVEUR DÉMARRE. `chargerCatalogue` ne lève jamais : une fiche
 * qui ne suit pas le format, ou qui élargit les règles d'action, va dans `ecartees` avec sa raison,
 * que l'écran Catalogue (#97) montre, et une ligne au journal. Une fiche fautive ne doit pas priver
 * l'instance de son serveur. Le test des fiches livrées l'arrête en CI.
 *
 * UNE PROPOSITION QUI NE FAIT PAS QUE LIRE EST ÉCARTÉE SEULE, comme dans le paquet de l'instance
 * (`trierPropositions`) : la fiche reste installable, et la raison est dans `propositionsEcartees`.
 * Une proposition qui demande un outil que la fiche ne donne ni à son collègue ni à un collègue qu'il
 * peut solliciter l'est aussi : personne ne pourrait la faire.
 *
 * UNE FICHE NE DEMANDE QUE DES APPLICATIONS QUE L'ADMINISTRATION OU LE DÉPLOIEMENT FONT TOURNER
 * (`APPLICATIONS_DE_FICHE`). Une application d'un fournisseur hors de l'Union européenne écarte la
 * fiche : celles que le serveur n'ouvre que si l'exploitant les nomme (`WEB_RESEARCH_VENDORS`), et
 * Google Drive, Notion et Microsoft 365, qu'un administrateur ouvre.
 *
 * STRICT SUR LES CHAMPS. Un champ que le format des fiches n'a pas écarte la fiche, avec son nom,
 * jusque dans une compétence (`skills:`) et une proposition (`starter_suggestions`).
 * Ignoré, il ferait croire à son auteur qu'il agit : `approval_team_settings` ou un réglage de
 * « Vigilance renforcée », par exemple, qu'une fiche ne peut pas toucher (spec 02, « Élargir »).
 *
 * Rien n'est écrit en base ici. L'installation, ses droits, ses règles et la table
 * `catalogue_installs` sont dans `installation.ts` (#97).
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { de, elide } from "@openbot/shared/elision";
import { parse } from "yaml";
import { trierPropositions } from "../accueil/propositions";
import {
  type RegleDeFiche,
  RegleDeFicheRefusee,
  reglesDeFiche,
} from "../approvals/regles-de-fiche";
import { catalogueEntry, WEB_RESEARCH_VENDORS } from "../plugins/catalogue";
import {
  parseAgents,
  parseTenantSkills,
  type StarterSuggestion,
  type TenantSkill,
} from "../tenant-package";

/** Le catalogue livré avec Escouade, à la racine du dépôt et de l'image. */
export const CATALOGUE_LIVRE = fileURLToPath(
  new URL("../../../catalogue", import.meta.url),
);

/** Une application demandée : son type dans le catalogue des applications, et les outils voulus. */
export type ApplicationDeFiche = { type: string; tools: string[] };

/** Un collègue de la fiche. */
export type MembreDeFiche = {
  /** Sa place dans la fiche (`member_key` de `catalogue_installs`, spec 02 §4). */
  key: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed?: string;
  systemPrompt: string;
  /** Les compétences de la fiche qu'il reçoit, par leur `slug`. */
  skills: string[];
  /** Les collègues de la même fiche qu'il peut solliciter (ses droits `bot`), par leur `key`. */
  canAsk: string[];
  applications: ApplicationDeFiche[];
  /** Ses règles d'action, `ask` ou `hand_off`, à écrire dans `approval_team_rules` à l'installation. */
  actionRules: RegleDeFiche[];
  /** Ses propositions de première tâche, sans celles écartées au chargement. */
  starterSuggestions: StarterSuggestion[];
};

/** Ce que l'écran Catalogue dit d'une fiche (spec 02 §1). */
export type DescriptionDeFiche = {
  name: string;
  avatarSeed: string;
  /** Ce que fait le collègue, ou l'équipe, en trois lignes au plus. */
  summary: string[];
  /** Ce qu'il lit sans demander. */
  reads: string[];
  /** Ce qu'il ne fait qu'après validation. */
  afterApproval: string[];
};

/** Une proposition écartée au chargement, avec la phrase que l'écran montre. */
export type PropositionEcarteeDeFiche = {
  /** Le collègue qui la portait, par sa `key`. */
  agent: string;
  title: string;
  tool: string;
  raison: string;
};

export type Fiche = {
  id: string;
  version: number;
  /** Le fichier lu, dans le dossier du catalogue. */
  file: string;
  description: DescriptionDeFiche;
  /** Les types d'application que la fiche demande, sans doublon, dans l'ordre de ses collègues. */
  applications: string[];
  agents: MembreDeFiche[];
  skills: TenantSkill[];
  propositionsEcartees: PropositionEcarteeDeFiche[];
};

/** Une fiche écartée au chargement, et la phrase que l'écran montre (« Fiche écartée : … »). */
export type FicheEcartee = {
  file: string;
  /** Son identifiant, s'il a pu être lu. */
  id: string | null;
  raison: string;
};

export type Catalogue = { fiches: Fiche[]; ecartees: FicheEcartee[] };

/** Une fiche écartée : `raison` est la phrase entière, qui commence par « Fiche écartée : ». */
export class FicheEcarteeError extends Error {
  constructor(
    readonly raison: string,
    readonly id: string | null = null,
  ) {
    super(raison);
    this.name = "FicheEcarteeError";
  }
}

/** Comme un `slug` de compétence : minuscules, chiffres et tirets, de 2 à 40 caractères. */
const IDENTIFIANT = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

const CHAMPS_DE_FICHE = [
  "id",
  "version",
  "description",
  "agents",
  "skills",
] as const;
const CHAMPS_DE_DESCRIPTION = [
  "name",
  "avatar_seed",
  "summary",
  "reads",
  "after_approval",
] as const;
/** Ceux d'un collègue du paquet, sans adresse, plus les deux qu'ajoute une fiche. */
const CHAMPS_DE_COLLEGUE = [
  "id",
  "name",
  "title",
  "role_description",
  "avatar_seed",
  "type",
  "system_prompt",
  "skills",
  "can_ask",
  "starter_suggestions",
  "applications",
  "action_rules",
] as const;
const CHAMPS_D_APPLICATION = ["type", "tools"] as const;
/** Ceux d'une compétence de `skills.yaml`. */
const CHAMPS_DE_COMPETENCE = [
  "slug",
  "title",
  "summary",
  "instructions",
  "tools",
] as const;
/** Ceux d'une proposition de première tâche (`starter_suggestions`, spec 03 §3). */
const CHAMPS_DE_PROPOSITION = ["title", "message", "tools"] as const;

/** Le nombre de lignes de `summary`, et la longueur d'une ligne de la description. */
export const LIGNES_MAX = 3;
const LIGNE_MAX = 200;
const NOM_MAX = 80;

/** Ce qui écarte une fiche, dans la phrase qui suit « Fiche écartée : ». */
class Faute extends Error {
  constructor(readonly raison: string) {
    super(raison);
  }
}

function preambule(cause: string) {
  return `Fiche écartée : ${cause}`;
}

function objet(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function champEnTrop(
  value: Record<string, unknown>,
  admis: readonly string[],
): string | undefined {
  return Object.keys(value).find((cle) => !admis.includes(cle));
}

/**
 * Une valeur telle que la fiche l'écrit, pour la raison d'un refus : un texte tel quel, une liste ou
 * un objet en JSON. `String(["ask"])` donnerait « ask », et la raison dirait le contraire de la faute.
 */
function montre(value: unknown): string {
  return typeof value === "string"
    ? value
    : (JSON.stringify(value) ?? String(value));
}

/**
 * Le premier champ en trop d'un élément d'une liste que le lecteur du paquet lit sans regarder ses
 * champs (`skills:`, `starter_suggestions`). Ignoré, un tel champ ferait croire à son auteur qu'il
 * agit : `action_rules: [{ behaviour: allow }]` dans une compétence, par exemple.
 */
function champEnTropDansLaListe(
  value: unknown,
  admis: readonly string[],
  nomme: (element: Record<string, unknown>, rang: number) => string,
): void {
  if (!Array.isArray(value)) return;
  value.forEach((element, rang) => {
    if (!objet(element)) return;
    const autre = champEnTrop(element, admis);
    if (autre !== undefined)
      throw new Faute(
        `${nomme(element, rang)} porte le champ « ${autre} », que le format des fiches n'a pas.`,
      );
  });
}

/**
 * Les applications qu'une fiche peut demander, par leur type : celles que l'administration ou le
 * déploiement font tourner. Une liste d'admission, pas de refus : une application ajoutée plus tard
 * au catalogue des applications n'entre dans une fiche que par une décision écrite ici.
 */
const APPLICATIONS_DE_FICHE: readonly string[] = Object.freeze([
  "grist",
  "lasuite-docs",
  "lasuite-drive",
  "messagerie",
  "albert",
  "searxng",
  "routines",
]);
const SEULES_APPLICATIONS =
  "Une fiche ne demande que des applications que l'administration ou le déploiement font tourner : La Suite numérique, la messagerie de l'organisation, Albert, la recherche du déploiement et les Routines.";

/**
 * Pourquoi une fiche ne peut pas demander cette application, ou null. D'abord la décision du
 * serveur : les fournisseurs hors de l'Union européenne qu'il n'ouvre que si l'exploitant les nomme
 * (`WEB_RESEARCH_VENDORS`, lus par `catalogueOffered` de `plugins/catalogue.ts`), que les réglages
 * souverains laissent fermés. Puis la liste d'admission, qui écarte aussi Google Drive, Notion et
 * Microsoft 365, ouverts sur décision d'un administrateur.
 */
function fournisseurRefuse(
  type: string,
  entree: { title: string; vendor: string },
): string | null {
  if (WEB_RESEARCH_VENDORS.includes(entree.vendor.toLowerCase()))
    return `${entree.title}, un fournisseur hors de l'Union européenne que les réglages souverains n'ouvrent pas`;
  if (!APPLICATIONS_DE_FICHE.includes(type))
    return `${entree.title}, ${de(entree.vendor)}, qu'une fiche ne demande pas`;
  return null;
}

function texte(value: unknown, quoi: string, max: number): string {
  if (typeof value !== "string" || !value.trim())
    throw new Faute(`${quoi} doit être un texte non vide.`);
  const lu = value.trim();
  if (lu.length > max)
    throw new Faute(`${quoi} dépasse ${max} caractères (${lu.length}).`);
  return lu;
}

function lignes(
  value: unknown,
  quoi: string,
  bornes: { min: number; max?: number },
): string[] {
  if (!Array.isArray(value))
    throw new Faute(`${quoi} doit être une liste de lignes.`);
  if (value.length < bornes.min || value.length > (bornes.max ?? Infinity))
    throw new Faute(
      bornes.max === undefined
        ? `${quoi} doit compter au moins ${bornes.min} ligne.`
        : `${quoi} doit compter de ${bornes.min} à ${bornes.max} lignes, pas ${value.length}.`,
    );
  return value.map((ligne, rang) =>
    texte(ligne, `la ligne ${rang + 1} de ${quoi}`, LIGNE_MAX),
  );
}

function descriptionDe(value: unknown): DescriptionDeFiche {
  if (!objet(value))
    throw new Faute(
      "description doit donner name, avatar_seed, summary, reads et after_approval.",
    );
  const autre = champEnTrop(value, CHAMPS_DE_DESCRIPTION);
  if (autre !== undefined)
    throw new Faute(
      `description porte le champ « ${autre} », que le format des fiches n'a pas.`,
    );
  return {
    name: texte(value.name, "description.name", NOM_MAX),
    avatarSeed: texte(value.avatar_seed, "description.avatar_seed", NOM_MAX),
    summary: lignes(value.summary, "description.summary", {
      min: 1,
      max: LIGNES_MAX,
    }),
    reads: lignes(value.reads, "description.reads", { min: 0 }),
    afterApproval: lignes(value.after_approval, "description.after_approval", {
      min: 0,
    }),
  };
}

/** Les applications d'un collègue, chacune par son type et ses outils. */
function applicationsDe(value: unknown, nom: string): ApplicationDeFiche[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new Faute(`applications de « ${nom} » doit être une liste.`);
  const types = new Set<string>();
  return value.map((item, rang) => {
    const lieu = `l'application ${rang + 1} de « ${nom} »`;
    if (!objet(item)) throw new Faute(`${lieu} doit donner type et tools.`);
    const autre = champEnTrop(item, CHAMPS_D_APPLICATION);
    if (autre !== undefined)
      throw new Faute(
        `${lieu} porte le champ « ${autre} ». Une fiche désigne une application par son type et ses outils, jamais par une adresse.`,
      );
    const type = texte(item.type, `le type de ${lieu}`, NOM_MAX);
    const entree = catalogueEntry(type);
    if (entree === null)
      throw new Faute(
        `${lieu} a le type « ${type} », qui n'est pas dans le catalogue des applications.`,
      );
    const refus = fournisseurRefuse(type, entree);
    if (refus !== null)
      throw new Faute(`${lieu} est ${refus}. ${SEULES_APPLICATIONS}`);
    if (types.has(type))
      throw new Faute(
        `« ${nom} » demande deux fois l'application ${entree.title}.`,
      );
    types.add(type);
    if (!Array.isArray(item.tools) || item.tools.length === 0)
      throw new Faute(
        `${lieu} (${entree.title}) doit lister les outils voulus.`,
      );
    const outils = new Set<string>();
    for (const outil of item.tools) {
      if (typeof outil !== "string" || !/^[^/\s]+$/.test(outil))
        throw new Faute(
          `${lieu} (${entree.title}) nomme l'outil « ${montre(outil)} », qui n'est pas un nom d'outil.`,
        );
      if (outils.has(outil))
        throw new Faute(
          `${lieu} (${entree.title}) nomme deux fois l'outil ${outil}.`,
        );
      /*
       * Vérifiable seulement quand le catalogue des applications tient la liste complète des outils
       * de l'application (ses lectures relues et ses écritures, comme Grist). Sinon l'outil est un
       * nom que l'application annoncera ou non : l'installation ne donnera que ceux qui existent.
       */
      if (
        entree.readTools !== undefined &&
        !entree.readTools.includes(outil) &&
        !entree.writeTools.includes(outil)
      )
        throw new Faute(
          `${lieu} nomme l'outil ${outil}, ${elide("que", entree.title)} n'a pas.`,
        );
      outils.add(outil);
    }
    return { type, tools: [...outils] };
  });
}

/** L'identifiant lisible d'un document YAML, pour nommer la fiche dans sa raison. */
function identifiantLu(document: unknown): string | null {
  return objet(document) && typeof document.id === "string"
    ? document.id
    : null;
}

/**
 * Une fiche, lue et vérifiée, ou `FicheEcarteeError` avec la phrase que l'écran montre. `file` est
 * le nom du fichier dans le dossier du catalogue : l'identifiant de la fiche doit être ce nom, sans
 * `.yaml`.
 */
export function validerFiche(contents: string, file: string): Fiche {
  let document: unknown;
  try {
    document = parse(contents);
  } catch (error) {
    throw new FicheEcarteeError(
      preambule(
        `le fichier ${file} n'est pas un YAML lisible (${error instanceof Error ? error.message.split("\n")[0] : "erreur inconnue"}).`,
      ),
    );
  }
  const id = identifiantLu(document);
  try {
    return fiche(document, file);
  } catch (error) {
    // Une règle qui élargit (`approvals/regles-de-fiche.ts`), ou une autre faute du format.
    if (error instanceof RegleDeFicheRefusee || error instanceof Faute)
      throw new FicheEcarteeError(preambule(error.raison), id);
    // Une phrase du lecteur du paquet, en anglais : c'est la même pour un paquet refusé.
    throw new FicheEcarteeError(
      preambule(
        `le fichier ${file} ne suit pas le format des fiches (${error instanceof Error ? error.message : "erreur inconnue"}).`,
      ),
      id,
    );
  }
}

function fiche(document: unknown, file: string): Fiche {
  if (!objet(document))
    throw new Faute(
      `le fichier ${file} doit décrire une fiche : id, version, description et agents.`,
    );
  const autre = champEnTrop(document, CHAMPS_DE_FICHE);
  if (autre !== undefined)
    throw new Faute(
      `la fiche porte le champ « ${autre} », que le format des fiches n'a pas.`,
    );
  const id = document.id;
  if (typeof id !== "string" || !IDENTIFIANT.test(id))
    throw new Faute(
      "id doit être fait de minuscules, de chiffres et de tirets, de 2 à 40 caractères.",
    );
  const attendu = file.replace(/\.ya?ml$/, "");
  if (id !== attendu)
    throw new Faute(
      `l'identifiant « ${id} » n'est pas le nom du fichier, ${file}.`,
    );
  const version = document.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1)
    throw new Faute("version doit être un entier, 1 ou plus.");
  const description = descriptionDe(document.description);
  champEnTropDansLaListe(
    document.skills,
    CHAMPS_DE_COMPETENCE,
    (competence, rang) =>
      typeof competence.slug === "string"
        ? `la compétence « ${competence.slug} »`
        : `la compétence ${rang + 1}`,
  );
  const skills = parseTenantSkills(document.skills);
  const slugs = new Set(skills.map((skill) => skill.slug));
  if (!Array.isArray(document.agents) || document.agents.length === 0)
    throw new Faute("agents doit lister au moins un collègue.");
  const plusieurs = document.agents.length > 1;

  const agents: MembreDeFiche[] = document.agents.map((value, rang) => {
    if (!objet(value))
      throw new Faute(
        `le collègue ${rang + 1} de agents doit être décrit par ses champs.`,
      );
    const designation =
      typeof value.id === "string" ? `« ${value.id} »` : `${rang + 1}`;
    const champ = champEnTrop(value, CHAMPS_DE_COLLEGUE);
    if (champ !== undefined)
      throw new Faute(
        `le collègue ${designation} porte le champ « ${champ} », que le format des fiches n'a pas.`,
      );
    if (value.type !== "built-in")
      throw new Faute(
        `le collègue ${designation} doit être intégré (type: built-in). Une fiche ne porte pas l'adresse d'un collègue externe.`,
      );
    champEnTropDansLaListe(
      value.starter_suggestions,
      CHAMPS_DE_PROPOSITION,
      (_, rang) => `la proposition ${rang + 1} du collègue ${designation}`,
    );
    const [lu] = parseAgents([value], file, new Set());
    if (!lu) throw new Faute(`le collègue ${designation} manque.`);
    if (!IDENTIFIANT.test(lu.id))
      throw new Faute(
        `l'identifiant du collègue « ${lu.id} » doit être fait de minuscules, de chiffres et de tirets, de 2 à 40 caractères.`,
      );
    for (const slug of new Set(lu.skills))
      if (!slugs.has(slug))
        throw new Faute(
          `« ${lu.name} » reçoit la compétence « ${slug} », que la fiche ne livre pas.`,
        );
    if (new Set(lu.skills).size !== lu.skills.length)
      throw new Faute(`« ${lu.name} » reçoit deux fois la même compétence.`);
    return {
      key: lu.id,
      name: lu.name,
      title: lu.title,
      roleDescription: lu.roleDescription,
      ...(lu.avatarSeed === undefined ? {} : { avatarSeed: lu.avatarSeed }),
      systemPrompt: String(lu.configuration.systemPrompt),
      skills: lu.skills,
      canAsk: lu.canAsk ?? [],
      applications: applicationsDe(value.applications, lu.name),
      actionRules: reglesDeFiche(
        value.action_rules,
        plusieurs ? lu.name : null,
      ),
      starterSuggestions: lu.starterSuggestions ?? [],
    };
  });

  const cles = new Set<string>();
  for (const agent of agents) {
    if (cles.has(agent.key))
      throw new Faute(`le collègue « ${agent.key} » est déclaré deux fois.`);
    cles.add(agent.key);
  }
  // `can_ask` ne nomme que des collègues de la même fiche, comme dans le paquet (#80).
  for (const agent of agents) {
    const nommes = new Set<string>();
    for (const cible of agent.canAsk) {
      if (cible === agent.key)
        throw new Faute(`« ${agent.name} » se nomme lui-même dans can_ask.`);
      if (nommes.has(cible))
        throw new Faute(
          `« ${agent.name} » nomme deux fois « ${cible} » dans can_ask.`,
        );
      if (!cles.has(cible))
        throw new Faute(
          `« ${agent.name} » peut solliciter « ${cible} », que la fiche ne déclare pas.`,
        );
      nommes.add(cible);
    }
  }

  /*
   * Ce qu'une proposition peut demander : un outil que la fiche donne à son collègue, ou à un
   * collègue qu'il peut solliciter, puisque la consultation l'atteint. La proposition de la
   * coordination d'une équipe déclare ainsi les lectures de Grist que fait le suivi qu'elle consulte :
   * sans Grist branché, l'accueil ne la montre pas.
   */
  const outilsDe = new Map(
    agents.map((agent) => [
      agent.key,
      agent.applications.flatMap(({ type, tools }) =>
        tools.map((tool) => `${type}/${tool}`),
      ),
    ]),
  );
  const propositionsEcartees: PropositionEcarteeDeFiche[] = [];
  for (const agent of agents) {
    const { retenues, ecartees } = trierPropositions(agent.starterSuggestions);
    for (const ecartee of ecartees)
      propositionsEcartees.push({ agent: agent.key, ...ecartee });
    const atteints = new Set(
      [agent.key, ...agent.canAsk].flatMap((cle) => outilsDe.get(cle) ?? []),
    );
    agent.starterSuggestions = retenues.filter((proposition) => {
      const manquant = proposition.tools.find((ref) => !atteints.has(ref));
      if (manquant === undefined) return true;
      propositionsEcartees.push({
        agent: agent.key,
        title: proposition.title,
        tool: manquant,
        raison: `Proposition “${proposition.title}” écartée : elle demande ${manquant}, que la fiche ne donne ni à “${agent.name}” ni à un collègue qu'il peut solliciter.`,
      });
      return false;
    });
  }

  return {
    id,
    version,
    file,
    description,
    applications: [
      ...new Set(
        agents.flatMap((agent) => agent.applications.map(({ type }) => type)),
      ),
    ],
    agents,
    skills,
    propositionsEcartees,
  };
}

/**
 * Les fiches d'un dossier, une par fichier `.yaml` ou `.yml`, dans l'ordre des noms. Ne lève jamais :
 * un dossier absent est un catalogue vide, un dossier illisible aussi (le journal le dit), et une
 * fiche fautive va dans `ecartees`. Chaque fiche ou proposition écartée est dite au journal par une
 * ligne JSON (`catalogue-entry-skipped`, `starter-suggestion-skipped`).
 */
export async function chargerCatalogue(
  directory: string,
  journal: (line: string) => void = console.warn,
): Promise<Catalogue> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      journal(
        JSON.stringify({
          type: "catalogue-unreadable",
          directory,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    return { fiches: [], ecartees: [] };
  }
  const files = entries
    .filter((entry) => entry.endsWith(".yaml") || entry.endsWith(".yml"))
    .sort();
  const fiches: Fiche[] = [];
  const ecartees: FicheEcartee[] = [];
  const prises = new Map<string, string>();
  for (const file of files) {
    try {
      const contents = await readFile(join(directory, file), "utf8").catch(
        () => {
          throw new FicheEcarteeError(
            preambule(`le fichier ${file} n'a pas pu être lu.`),
          );
        },
      );
      const lue = validerFiche(contents, file);
      const deja = prises.get(lue.id);
      if (deja !== undefined)
        throw new FicheEcarteeError(
          preambule(`l'identifiant « ${lue.id} » est déjà celui ${de(deja)}.`),
          lue.id,
        );
      prises.set(lue.id, file);
      fiches.push(lue);
    } catch (error) {
      ecartees.push(
        error instanceof FicheEcarteeError
          ? { file, id: error.id, raison: error.raison }
          : {
              file,
              id: null,
              raison: preambule(`le fichier ${file} n'a pas pu être lu.`),
            },
      );
    }
  }
  for (const ecartee of ecartees)
    journal(
      JSON.stringify({
        type: "catalogue-entry-skipped",
        file: ecartee.file,
        entry: ecartee.id,
        reason: ecartee.raison,
      }),
    );
  for (const lue of fiches)
    for (const proposition of lue.propositionsEcartees)
      journal(
        JSON.stringify({
          type: "starter-suggestion-skipped",
          entry: lue.id,
          agentId: proposition.agent,
          title: proposition.title,
          tool: proposition.tool,
          reason: proposition.raison,
        }),
      );
  return { fiches, ecartees };
}
