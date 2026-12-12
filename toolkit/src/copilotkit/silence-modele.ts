// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type BaseEvent, EventType } from "@ag-ui/client";
import type {
  BuiltInAgentClassicConfig,
  BuiltInAgentConfiguration,
} from "@copilotkit/runtime/v2";
import { personMessageText } from "@openbot/shared/person-messages";
import { Observable } from "rxjs";
import { type CompteurJetons, usageDuCompteur } from "./run-usage";

type Modele = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type Flux = Awaited<ReturnType<Modele["doStream"]>>;
type Partie = Flux["stream"] extends ReadableStream<infer P> ? P : never;

export type LimiteSilence = {
  ms: number;
  /** Durée cumulée des appels au modèle au cours de cette exécution. */
  totalMs?: number;
  maintenant?: () => number;
  /** L'horloge des tests, qui rend de quoi annuler son réveil. */
  apres?: (ms: number, reveil: () => void) => () => void;
};

function apres(ms: number, reveil: () => void) {
  const minuterie = setTimeout(reveil, ms);
  return () => clearTimeout(minuterie);
}

/**
 * #1044. Une par exécution. Le silence se mesure pendant l'ouverture du flux
 * puis chaque lecture demandée au modèle. Ni la préparation du pas (file,
 * pièces jointes), ni le temps que prend le lecteur en aval ne sont imputés
 * au modèle. Le SDK peut lancer un outil avant la fin du flux du fournisseur.
 */
export class SilenceModele {
  private expirer?: (cumul: boolean) => void;
  private intervalle?: { debut: number; delai: number; cumul: boolean };
  private consomme = 0;
  private expire = false;
  private annuler?: () => void;
  private outils = 0;
  private attend = false;

  constructor(private readonly limite: LimiteSilence) {}

  private attendre(attend: boolean) {
    this.annuler?.();
    this.annuler = undefined;
    this.attend = attend;
    if (!this.expirer || this.expire) return;
    const { ms, totalMs, maintenant } = this.limite;
    const instant = maintenant ? maintenant() : performance.now();
    // Un fragment peut arriver avant le rappel de la minuterie alors que
    // le temps est déjà écoulé. Vérifier la durée avant de le transmettre.
    if (this.intervalle) {
      const { debut, delai, cumul } = this.intervalle;
      this.intervalle = undefined;
      const ecoule = instant - debut;
      this.consomme += ecoule;
      if (ecoule >= delai) {
        this.expirer(cumul);
        return;
      }
    }
    if (!attend || this.outils) return;
    // Choisir le motif dès l'armement. Même si les deux limites sont
    // franchies au retour, la première échéance reste celle qui arrête.
    const reste = totalMs ? totalMs - this.consomme : Infinity;
    const silence = ms || Infinity;
    const cumul = reste <= silence;
    const delai = Math.min(reste, silence);
    this.intervalle = { debut: instant, delai, cumul };
    this.annuler = (this.limite.apres ?? apres)(Math.ceil(delai), () =>
      this.expirer?.(cumul),
    );
  }

  /** Une attente de validation coupe la source native et son signal. */
  private async outil<T>(executer: () => T) {
    this.outils++;
    this.attendre(this.attend);
    try {
      if (this.expire) throw new DOMException("Tour terminé", "AbortError");
      return await executer();
    } finally {
      this.outils--;
      this.attendre(this.attend);
    }
  }

  /** Le compteur a déjà résolu le modèle. Surveiller ce que le pas lui demande. */
  envelopper(
    configuration: BuiltInAgentConfiguration,
  ): BuiltInAgentConfiguration {
    if ("factory" in configuration) return configuration;
    const modele = configuration.model;
    if (typeof modele !== "object" || modele.specificationVersion !== "v3")
      return configuration;
    const surveille: Modele = {
      specificationVersion: "v3",
      provider: modele.provider,
      modelId: modele.modelId,
      supportedUrls: modele.supportedUrls,
      doGenerate: (options) => modele.doGenerate(options),
      // streamText, utilisé par le runtime, appelle seulement doStream.
      doStream: async (options) => {
        const signal = options.abortSignal;
        signal?.throwIfAborted();
        if (this.expire) throw new DOMException("Tour terminé", "AbortError");
        this.attendre(true);
        let reponse: Flux;
        try {
          reponse = await modele.doStream(options);
        } finally {
          this.attendre(false);
        }
        // Un fournisseur peut avoir ignoré l'annulation jusqu'ici. Ne laisser
        // aucun appel tardif parvenir au SDK, même si le tour est déjà clos.
        if (signal?.aborted || this.expire) {
          void reponse.stream.cancel().catch(() => {});
          signal?.throwIfAborted();
          throw new DOMException("Tour terminé", "AbortError");
        }
        const lecteur = reponse.stream.getReader();
        const arret = () => {
          this.attendre(false);
          void lecteur.cancel().catch(() => {});
        };
        signal?.addEventListener("abort", arret, { once: true });
        const retirer = () => {
          this.attendre(false);
          signal?.removeEventListener("abort", arret);
        };
        const stream = new ReadableStream<Partie>(
          {
            pull: async (sortie) => {
              this.attendre(true);
              try {
                const { done, value } = await lecteur.read();
                this.attendre(false);
                if (done || signal?.aborted || this.expire) {
                  retirer();
                  sortie.close();
                } else sortie.enqueue(value);
              } catch (error) {
                retirer();
                throw error;
              }
            },
            cancel: (raison) => {
              retirer();
              return lecteur.cancel(raison);
            },
          },
          { highWaterMark: 0 },
        );
        return { ...reponse, stream };
      },
    };
    return {
      ...configuration,
      model: surveille,
      ...(configuration.tools && {
        tools: configuration.tools.map((outil) => {
          const executer = outil.execute;
          return executer
            ? {
                ...outil,
                execute: (...args: Parameters<typeof executer>) =>
                  this.outil(() => executer(...args)),
              }
            : outil;
        }),
      }),
    };
  }

  /**
   * Ne pas lever une erreur de fournisseur : la remise de messages ou le SDK
   * pourraient refaire l'appel. Le désabonnement coupe le signal du runtime,
   * comme lors d'une suspension native. La fin passe ensuite par la restitution
   * de la file, sans attendre qu'un fournisseur muet réponde à l'annulation.
   */
  surveiller(source: Observable<BaseEvent>, compteur: CompteurJetons) {
    return new Observable<BaseEvent>((sortie) => {
      this.expirer = (cumul) => {
        if (sortie.closed || this.expire) return;
        this.expire = true;
        subscription.unsubscribe();
        const code = cumul
          ? "conversation.model_turn_timeout"
          : "conversation.model_stalled";
        // Aucun jeton connu n'est pas un zéro. Les pas précédents restent
        // imputés, sans prétendre connaître le total du tour interrompu.
        const usage = compteur.mesures
          ? usageDuCompteur(compteur)?.map(
              ({ totalTokens: _, ...connus }) => connus,
            )
          : undefined;
        sortie.next({
          type: EventType.RUN_ERROR,
          code,
          // Le rejeu du fil ne conserve que la phrase, sans le code.
          message: personMessageText(code, {}, "fr"),
          ...(usage ? { usage } : {}),
        } as BaseEvent);
        sortie.complete();
      };
      const subscription = source.subscribe({
        next: (event) => sortie.next(event),
        complete: () => sortie.complete(),
        error: (error) => sortie.error(error),
      });
      return () => {
        this.expirer = undefined;
        this.attendre(false);
        subscription.unsubscribe();
      };
    });
  }
}
