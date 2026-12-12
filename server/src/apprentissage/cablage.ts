// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AuditStore } from "../audit";
import type { Database } from "../db/client";
import { repeatAfterEach } from "../work/loop";
import { createWorkQueue, type WorkQueue } from "../work/queue";
import {
  analyserConversations,
  offrirConversations,
  oublierAnalysesFinies,
} from "./analyse";
import { type ApprentissageConfig, lireConfig } from "./config";
import { competencesLivrables, menuDesCompetencesApprises } from "./livraison";
import { creerModele, type FournisseurModele } from "./modele";
import { creerMagasin } from "./store";

/**
 * Le câblage de l'apprentissage (#61) : ce que `index.ts` crée au démarrage, et la passe que sa
 * boucle répète. Ici plutôt que dans `index.ts`, qui ne s'importe pas : la passe se teste et se mute.
 *
 * LE MÊME MODÈLE QUE LE TITREUR. Fournisseur et modèle de l'instance, clé relue à chaque appel
 * (`resolveRuntimeModelApiKey`), adresse de `OPENAI_BASE_URL` ou d'Anthropic : aucun hôte nouveau.
 * Un forfait (`plan`) n'est pas pris en charge (conception, section 5) : pas de modèle, aucune
 * analyse.
 */

/** Toutes les cinq minutes, comme le prévoit la conception (section 4). */
export const BALAYAGE_MS = 5 * 60_000;
/** La première passe, peu après le démarrage plutôt que cinq minutes plus tard. */
export const PREMIER_BALAYAGE_MS = 5_000;

export type ModeleDeLInstance = {
  provider: FournisseurModele;
  defaultModel: string;
  /** Un forfait Claude ou ChatGPT : l'apprentissage ne s'en sert pas. */
  plan?: unknown;
};

export type RapportPasse = {
  offertes: number;
  analysees: number;
  proposees: number;
  oubliees: number;
  /** Les étapes qui ont échoué, par leur nom ; jamais l'erreur elle-même. */
  echecs: string[];
};

export function cablerApprentissage(options: {
  database: Database;
  auditStore: AuditStore;
  modele: ModeleDeLInstance;
  resolveApiKey: () => Promise<string | null>;
  /** Qui est ce réplica, pour le bail de la file. */
  owner: string;
  environment?: Record<string, string | undefined>;
  /** Pour les tests : le seul appel sortant de l'analyse. */
  fetchImpl?: typeof fetch;
  queue?: WorkQueue;
  config?: ApprentissageConfig;
  /** Escouade (#630) : les services déclarés, pour le partage à un service. */
  services?: readonly string[];
}) {
  const environment = options.environment ?? process.env;
  const config = options.config ?? lireConfig(environment);
  const magasin = creerMagasin(
    options.database,
    options.auditStore,
    config,
    options.services,
  );
  const queue = options.queue ?? createWorkQueue(options.database);
  const modele = options.modele.plan
    ? null
    : creerModele({
        provider: options.modele.provider,
        model: options.modele.defaultModel,
        resolveApiKey: options.resolveApiKey,
        environment,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
  const analyse = { magasin, queue, modele, config, owner: options.owner };

  /**
   * Une passe : offrir, analyser, oublier, entretenir.
   *
   * Offrir et analyser ne font rien quand l'instance est coupée ou sans modèle (`analyse.ts`) ;
   * analyser clôt alors sans appel ce qui avait été offert. Oublier et entretenir tournent toujours :
   * l'effacement du texte au bout de 30 jours est une promesse de conservation, que couper
   * l'apprentissage ne suspend pas.
   *
   * Chaque étape a sa chance, même si la précédente échoue : une lecture qui casse n'arrête pas
   * l'effacement. Une erreur n'est jamais écrite au journal, seulement son nom : une erreur de base
   * peut porter des lignes, et un refus du fournisseur un bout de la conversation.
   */
  async function passe(): Promise<RapportPasse> {
    const rapport: RapportPasse = {
      offertes: 0,
      analysees: 0,
      proposees: 0,
      oubliees: 0,
      echecs: [],
    };
    const etape = async (nom: string, faire: () => Promise<void>) => {
      try {
        await faire();
      } catch (error) {
        rapport.echecs.push(nom);
        console.warn(
          JSON.stringify({
            type: "apprentissage-passe-echouee",
            etape: nom,
            erreur: error instanceof Error ? error.name : typeof error,
          }),
        );
      }
    };
    await etape("offrir", async () => {
      rapport.offertes = await offrirConversations(analyse);
    });
    await etape("analyser", async () => {
      const { analysees, proposees } = await analyserConversations(analyse);
      rapport.analysees = analysees;
      rapport.proposees = proposees;
    });
    await etape("oublier", async () => {
      rapport.oubliees = await oublierAnalysesFinies(queue);
    });
    await etape("entretenir", () => magasin.entretenir());
    return rapport;
  }

  /** Les compétences apprises qu'une personne reçoit, interrupteurs relus (`livraison.ts`). */
  const livrables = competencesLivrables(magasin, config);

  /**
   * Ce que `index.ts` donne au résolveur des collègues IA (`loadPersonalSkillsForActor`) et à
   * `createApp` (le menu `/`). Construits ici et non dans `index.ts`, qui ne s'importe pas : un appel
   * direct au magasin y passerait outre les interrupteurs et compilerait sans rien casser (#143).
   * Les deux passent par `livrables`.
   */
  const pourLesRuns = (personneId: string) => () => livrables(personneId);
  const menu = menuDesCompetencesApprises(options.database, livrables);

  return {
    config,
    magasin,
    modele,
    queue,
    passe,
    livrables,
    pourLesRuns,
    menu,
  };
}

export type Apprentissage = ReturnType<typeof cablerApprentissage>;

/**
 * La boucle : une passe peu après le démarrage, puis une toutes les cinq minutes après la fin de la
 * précédente (`repeatAfterEach`). Chaque réplica la fait tourner ; la file `work_items` fait faire
 * chaque analyse une fois, quel que soit leur nombre.
 */
export function demarrerBalayage(
  passe: () => Promise<RapportPasse>,
  options: { premierMs?: number; toutesLesMs?: number } = {},
) {
  let premier = true;
  return repeatAfterEach(
    async () => {
      const rapport = await passe();
      if (rapport.analysees > 0)
        console.info(
          JSON.stringify({
            type: "apprentissage-passe",
            analysees: rapport.analysees,
            proposees: rapport.proposees,
          }),
        );
    },
    options.toutesLesMs ?? BALAYAGE_MS,
    (run, ms) => {
      const delai = premier ? (options.premierMs ?? PREMIER_BALAYAGE_MS) : ms;
      premier = false;
      return setTimeout(run, delai);
    },
  );
}
