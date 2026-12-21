// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1788) : Judilibre pour la démonstration de `cite-a-court-decision`, sans compte PISTE.
 *
 * CE QUI EST VRAI : le serveur MCP livré (`docker/judilibre/src/`), avec sa clé d'accès, et le client
 * MCP d'Escouade (`server/src/plugins/mcp.ts`), qui le liste et l'appelle comme tout serveur ajouté par
 * adresse. CE QUI EST SIMULÉ : les réponses de PISTE et de Judilibre, écrites d'après la spécification
 * publique (v1.2.5) et à confronter au bac d'essai. Aucune n'a été reçue par Escouade.
 *
 * LES DÉCISIONS SONT INVENTÉES : ni les affaires, ni les numéros, ni les identifiants, ni « Port-Fictif »
 * n'existent. Les noms y sont déjà retirés, comme Judilibre les publie.
 */
import {
  ADRESSES,
  type AdressesPiste,
} from "../../../docker/judilibre/src/config";
import { callTool, listTools } from "../../src/plugins/mcp";
import type { ApplicationAccordee } from "./visas-fictifs";

const CLE = "cle-fictive-0123456789abcdef0123456789";

/** Le passage sur lequel une réponse peut s'appuyer, tel que la décision l'écrit. */
export const PASSAGE =
  "l'association, qui avait laissé dans le hall un tapis non fixé et non signalé, avait commis une faute engageant sa responsabilité envers le visiteur";

export const ARRET = {
  id: "fictif-civ2-0000101",
  jurisdiction: "cc",
  chamber: "Deuxième chambre civile",
  number: "00-00.101",
  numbers: ["00-00.101"],
  ecli: "ECLI:FR:CCASS:2015:C200000",
  publication: ["Publié au Bulletin"],
  decision_date: "2015-06-10",
  type: "Arrêt",
  solution: "Rejet",
  summary:
    "Responsabilité d'une association, gardienne d'un musée, pour la chute d'un visiteur.",
  text: `LA COUR DE CASSATION, DEUXIÈME CHAMBRE CIVILE, a rendu l'arrêt suivant :

Attendu, selon l'arrêt attaqué, que M. [X] a glissé sur un tapis dans le hall du musée que gère l'association [Y] ; qu'il l'a assignée en réparation de son préjudice ;

Attendu que l'association [Y] fait grief à l'arrêt d'accueillir cette demande ;

Mais attendu qu'ayant relevé que le tapis glissait sur le carrelage et que rien n'en avertissait le public, la cour d'appel en a exactement déduit, au regard de l'article 1382 du code civil, que ${PASSAGE} ;

D'où il suit que le moyen n'est pas fondé ;

PAR CES MOTIFS : REJETTE le pourvoi.`,
};

export const ARRET_D_APPEL = {
  id: "fictif-ca-9900042",
  jurisdiction: "ca",
  location: "Cour d'appel de Port-Fictif",
  chamber: "Première chambre",
  number: "99/00042",
  numbers: ["99/00042"],
  publication: [],
  decision_date: "2026-02-03",
  type: "Arrêt",
  solution: "Infirmation",
  summary: "Chute d'un usager sur le tapis d'une salle associative.",
  text: `La cour d'appel de Port-Fictif, statuant publiquement, retient que le tapis était fixé et signalé, et que l'association n'a commis aucune faute.

PAR CES MOTIFS : INFIRME le jugement.`,
};

const DECISIONS = [ARRET, ARRET_D_APPEL];

const JURIDICTIONS: Record<string, string> = {
  cc: "Cour de cassation",
  ca: "Cour d'appel",
  tj: "Tribunal judiciaire",
};

const enClair = <Decision extends { jurisdiction: string }>(
  decision: Decision,
) => ({
  ...decision,
  jurisdiction: JURIDICTIONS[decision.jurisdiction],
});

const json = (corps: unknown, status = 200) =>
  new Response(JSON.stringify(corps), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Les réponses de Judilibre, d'après sa spécification : sans `jurisdiction`, la Cour de cassation
 * seule ; un numéro de pourvoi dans les mots cherchés ne rend que les décisions qui le portent.
 */
function repondre(url: URL): Response {
  const parametres = url.searchParams;
  if (url.pathname.endsWith("/taxonomy")) return json({ result: JURIDICTIONS });
  if (url.pathname.endsWith("/decision")) {
    const decision = DECISIONS.find(({ id }) => id === parametres.get("id"));
    return decision
      ? json(enClair(decision))
      : json({ errors: [{ msg: "Not found" }] }, 404);
  }
  const demandees = parametres.getAll("jurisdiction");
  const juridictions = demandees.length > 0 ? demandees : ["cc"];
  const cherche = (parametres.get("query") ?? "").toLowerCase();
  const numero = /\d{2}-\d{2}\.\d{3}/.exec(cherche)?.[0];
  const mots = cherche.split(/[^\p{L}\d]+/u).filter((mot) => mot.length > 4);
  const results = DECISIONS.filter(
    (decision) =>
      juridictions.includes(decision.jurisdiction) &&
      (numero
        ? decision.numbers.includes(numero)
        : mots.some((mot) =>
            `${decision.number} ${decision.text}`.toLowerCase().includes(mot),
          )),
  ).map(({ text: _, ...courte }) => enClair(courte));
  return json({ total: results.length, results, relaxed: false });
}

/*
 * Chargé par un chemin calculé : `docker/judilibre` a son propre verrou, et le job qui vérifie les types
 * des tests n'installe pas son SDK MCP. Le job des tests l'installe.
 */
const charger = (module: string) =>
  import(
    new URL(`../../../docker/judilibre/src/${module}`, import.meta.url).href
  );

type ServeurJudilibre = {
  gestionnaire: (options: {
    piste: unknown;
    cleAcces: string;
    journal: (ligne: string) => void;
  }) => (requete: Request) => Promise<Response>;
};
type ClientJudilibre = {
  ClientPiste: new (options: {
    configuration: {
      adresses: AdressesPiste;
      identifiants: { id: string; secret: string };
    };
    fetch: typeof fetch;
    journal: (ligne: string) => void;
  }) => unknown;
};

/**
 * Le service Judilibre livré, ouvert sur la boucle locale contre des réponses simulées. `application`
 * l'accorde à un collègue sous le nom qu'un administrateur lui aurait donné. `recherches` : les mots
 * qui seraient partis à PISTE.
 */
export async function ouvrirJudilibreFictif() {
  const { gestionnaire } = (await charger("serveur")) as ServeurJudilibre;
  const { ClientPiste } = (await charger("piste")) as ClientJudilibre;
  const recherches: string[] = [];
  const piste = new ClientPiste({
    configuration: {
      adresses: ADRESSES["bac-a-sable"],
      identifiants: { id: "id-fictif", secret: "secret-fictif" },
    },
    fetch: (async (entree: string | URL | Request) => {
      const url = new URL(entree instanceof Request ? entree.url : entree);
      if (url.pathname.endsWith("/token"))
        return json({ access_token: "jeton-fictif", expires_in: 3600 });
      if (url.pathname.endsWith("/search"))
        recherches.push(url.searchParams.get("query") ?? "");
      return repondre(url);
    }) as typeof fetch,
    journal: () => {},
  });
  const serveur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: gestionnaire({ piste, cleAcces: CLE, journal: () => {} }),
  });
  const connexion = {
    url: `http://127.0.0.1:${serveur.port}/mcp`,
    token: CLE,
  };
  return {
    recherches,
    application: (nom = "judilibre"): ApplicationAccordee => ({
      serveur: nom,
      lister: () => listTools(connexion),
      appeler: (outil, args) => callTool(connexion, outil, args),
    }),
    fermer: () => serveur.stop(true),
  };
}
