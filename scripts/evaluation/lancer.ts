// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  CasRefuse,
  chargerCas,
  chargerTemoins,
  nomsDesSpecialistes,
} from "./cas";
import { graineNeuve } from "./hasard";
import { type Base, baseSql, LectureImpossible, type Prix } from "./mesures";
import {
  type Dependances,
  dossierLibre,
  executerSerie,
  jour,
  lirePilote,
  Refus,
  TACHE_PILOTE,
  verifierLesTemoins,
} from "./serie";
import {
  creerMasque,
  type Masque,
  Sortie,
  secretsDeLEnvironnement,
} from "./sortie";

/**
 * Le lanceur réduit de l'évaluation (#92), pour la mesure du pari de la spec 01 (#138) :
 *
 *   bun scripts/evaluation/lancer.ts --verifier
 *   bun scripts/evaluation/lancer.ts --pilote --plafond 40 --prix 2,8,0.2 --prix-source "…"
 *   bun scripts/evaluation/lancer.ts --plafond 40 --prix … --prix-source "…" --pilote-resultats <dossier>
 *
 * Il ne parle qu'à l'instance jetable que `instance.sh` a démarrée, dans le même espace réseau que
 * lui : `http://127.0.0.1:3001`, sans aucune adresse en paramètre. La base est celle de cette instance
 * (`DATABASE_URL`, posée par `instance.sh`) ; le lanceur refuse toute autre machine que la sienne.
 * Voir `docs/guide/evaluation.md`.
 *
 * Codes de sortie : 0 terminé ; 2 refusé, rien n'est parti ; 3 arrêté en route (plafond, refus du
 * fournisseur, passages non mesurés, pilote qui ne tient pas) ; 1 erreur inattendue.
 */

const AIDE = `Usage :
  bun scripts/evaluation/lancer.ts --verifier [--evaluation <dossier>]
  bun scripts/evaluation/lancer.ts --pilote --plafond <dollars> --prix <entrée,sortie,cache> --prix-source <texte> [--graine <n>]
  bun scripts/evaluation/lancer.ts --plafond <dollars> --prix <…> --prix-source <texte> --pilote-resultats <dossier> [--graine <n>]

Options :
  --verifier            vérifie les cas et les livrables écrits à la main, sans instance ni modèle
  --pilote              le pilote : une tâche, un passage par configuration, puis l'extrapolation
  --plafond <dollars>   le plafond de la série, pilote et rejeux compris (obligatoire)
  --prix <e,s,c>        dollars par million de jetons : entrée, sortie, entrée lue en cache (obligatoire)
  --prix-source <texte> d'où viennent les prix, et à quelle date (obligatoire)
  --graine <n>          la graine de l'ordre des passages et de l'échantillon ; tirée sinon
  --pilote-resultats    le dossier des résultats du pilote du jour (série seulement)
  --resultats <dossier> où écrire ; défaut : evaluation/resultats/<date>-pari[-pilote]
  --tache-pilote <id>   défaut : ${TACHE_PILOTE}
  --evaluation <dossier> le dossier des cas, données, livrables écrits à la main et paquet ; défaut : evaluation/

Environnement (posé par instance.sh) : DATABASE_URL, EVALUATION_INSTANCE, EVALUATION_JOURNAL,
EVALUATION_IMAGE, EVALUATION_COMMIT, EVALUATION_FOURNISSEUR, EVALUATION_MODELE.`;

const RACINE = resolve(dirname(import.meta.dir), "..");

function lirePrix(texte: string | undefined): Prix {
  const parts = (texte ?? "").split(",").map((p) => Number(p.trim()));
  const [entree, sortie, cache] = parts;
  if (
    parts.length !== 3 ||
    !parts.every((p) => Number.isFinite(p)) ||
    !(entree !== undefined && entree > 0) ||
    !(sortie !== undefined && sortie > 0) ||
    !(cache !== undefined && cache >= 0)
  )
    throw new Refus(
      "--prix : trois nombres, entrée, sortie et cache, en dollars par million de jetons (entrée et sortie plus grands que zéro).",
    );
  return { entree, sortie, cache };
}

/** La base doit être celle de l'instance jetable : sur cette machine, ou la Postgres de l'instance. */
export function baseDeLInstance(
  adresse: string | undefined,
  instance: string,
): string {
  if (!adresse)
    throw new Refus(
      "DATABASE_URL manque : la base de l'instance d'évaluation.",
    );
  let hote: string;
  try {
    hote = new URL(adresse).hostname.replace(/^\[|\]$/g, "");
  } catch {
    throw new Refus("DATABASE_URL n'est pas une adresse lisible.");
  }
  const admis = ["127.0.0.1", "localhost", "::1", `${instance}-pg`];
  if (!admis.includes(hote))
    throw new Refus(
      `la base n'est pas celle de l'instance ${instance} : le lanceur ne parle qu'à la Postgres qu'instance.sh a démarrée (${instance}-pg) ou à celle de cette machine.`,
    );
  return adresse;
}

/** Ce que les tests remplacent : la base, le réseau, l'horloge et les attentes. */
export type Outils = Partial<
  Pick<
    Dependances,
    | "fetch"
    | "maintenant"
    | "attendre"
    | "intervalleDecideurMs"
    | "attenteRunMs"
  >
> & { base?: (adresse: string) => Base };

export async function main(
  argv: string[],
  environnement: Record<string, string | undefined> = process.env,
  ecrire: { sortie: (l: string) => void; erreur: (l: string) => void } = {
    sortie: (l) => console.log(l),
    erreur: (l) => console.error(l),
  },
  outils: Outils = {},
): Promise<number> {
  const masque: Masque = creerMasque(secretsDeLEnvironnement(environnement));
  const annoncer = (ligne: string) => ecrire.sortie(masque(ligne));
  const signaler = (ligne: string) => ecrire.erreur(masque(ligne));

  let options: ReturnType<typeof lireOptions>;
  try {
    options = lireOptions(argv);
  } catch (error) {
    signaler(error instanceof Error ? error.message : String(error));
    signaler(AIDE);
    return 2;
  }
  if (options.values.aide) {
    annoncer(AIDE);
    return 0;
  }
  const v = options.values;
  const evaluation = resolve(v.evaluation ?? join(RACINE, "evaluation"));

  try {
    const cas = chargerCas(
      join(evaluation, "cas"),
      join(evaluation, "donnees"),
    );
    const temoins = chargerTemoins(join(evaluation, "temoins"), [
      ...new Set(cas.map((un) => un.tache)),
    ]);
    const specialistes = nomsDesSpecialistes(join(evaluation, "paquet-pari"));

    if (v.verifier) {
      const ecarts = verifierLesTemoins(cas, temoins, specialistes);
      for (const ecart of ecarts) signaler(ecart);
      annoncer(
        ecarts.length === 0
          ? `${cas.length} cas lus, ${temoins.size} paires de livrables écrits à la main : les vérifications tiennent.`
          : `${ecarts.length} écart(s).`,
      );
      return ecarts.length === 0 ? 0 : 2;
    }

    const plafond = Number(v.plafond);
    if (!v.plafond || !Number.isFinite(plafond) || plafond <= 0)
      throw new Refus(
        "--plafond : un montant en dollars, plus grand que zéro.",
      );
    const prix = lirePrix(v.prix);
    if (!v["prix-source"]?.trim())
      throw new Refus(
        "--prix-source : d'où viennent les prix, et à quelle date.",
      );
    const graine =
      v.graine === undefined ? graineNeuve() : Number.parseInt(v.graine, 10);
    if (!Number.isInteger(graine) || graine < 0 || graine > 0xffffffff)
      throw new Refus("--graine : un entier de 0 à 4294967295.");

    const instance = environnement.EVALUATION_INSTANCE?.trim();
    if (!instance)
      throw new Refus(
        "EVALUATION_INSTANCE manque : le lanceur ne tourne que dans l'instance qu'instance.sh a démarrée.",
      );
    const fournisseur = environnement.EVALUATION_FOURNISSEUR?.trim();
    const modele = environnement.EVALUATION_MODELE?.trim();
    if (!fournisseur || !modele)
      throw new Refus(
        "EVALUATION_FOURNISSEUR et EVALUATION_MODELE manquent : ils sont écrits dans serie.json.",
      );
    const adresseDeLaBase = baseDeLInstance(
      environnement.DATABASE_URL,
      instance,
    );
    const port = environnement.EVALUATION_PORT?.trim() || "3001";
    if (!/^\d{2,5}$/.test(port))
      throw new Refus("EVALUATION_PORT : un numéro de port.");

    const image = environnement.EVALUATION_IMAGE?.trim() || "inconnue";
    const mode = v.pilote ? "pilote" : "serie";
    const aujourdhui = new Date();
    const pilote =
      mode === "serie"
        ? v["pilote-resultats"]
          ? lirePilote(resolve(v["pilote-resultats"]), aujourdhui, {
              instance: { fournisseur, modele, image },
              prix,
            })
          : (() => {
              throw new Refus(
                "la série demande --pilote-resultats, le dossier du pilote du jour.",
              );
            })()
        : null;
    const dossier = resolve(
      v.resultats ??
        join(
          evaluation,
          "resultats",
          `${jour(aujourdhui)}-pari${mode === "pilote" ? "-pilote" : ""}`,
        ),
    );
    if (!dossierLibre(dossier))
      throw new Refus(
        `${dossier} existe déjà et n'est pas vide : rien n'est écrit par-dessus.`,
      );

    const { base: ouvrirLaBase = baseSql, ...reste } = outils;
    const base = ouvrirLaBase(adresseDeLaBase);
    try {
      const bilan = await executerSerie(
        {
          mode,
          plafond,
          prix,
          prixSource: v["prix-source"].trim(),
          graine,
          cas,
          temoins,
          specialistes,
          instance: {
            id: instance,
            image,
            commit: environnement.EVALUATION_COMMIT?.trim() || "inconnu",
            fournisseur,
            modele,
          },
          base: `http://127.0.0.1:${port}`,
          journal: environnement.EVALUATION_JOURNAL?.trim() || null,
          pilote,
          tachePilote: v["tache-pilote"] ?? TACHE_PILOTE,
        },
        { ...reste, base, sortie: new Sortie(dossier, masque), annoncer },
      );
      return bilan.statut === "terminé" ? 0 : bilan.statut === "refusé" ? 2 : 3;
    } finally {
      await base.fermer();
    }
  } catch (error) {
    if (error instanceof Refus || error instanceof CasRefuse) {
      signaler(`Refusé : ${error.message}`);
      return 2;
    }
    if (error instanceof LectureImpossible) {
      signaler(`Arrêté : ${error.message}`);
      return 3;
    }
    // Jamais le message brut d'une erreur inattendue : il peut porter une adresse de connexion.
    signaler(
      `Erreur inattendue (${error instanceof Error ? error.name : typeof error}) : ${masque(error instanceof Error ? error.message : String(error))}`,
    );
    return 1;
  }
}

function lireOptions(argv: string[]) {
  return parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      aide: { type: "boolean", short: "h" },
      verifier: { type: "boolean" },
      pilote: { type: "boolean" },
      plafond: { type: "string" },
      prix: { type: "string" },
      "prix-source": { type: "string" },
      graine: { type: "string" },
      "pilote-resultats": { type: "string" },
      resultats: { type: "string" },
      "tache-pilote": { type: "string" },
      evaluation: { type: "string" },
    },
  });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
