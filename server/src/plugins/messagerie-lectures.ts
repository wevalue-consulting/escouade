// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import PQueue from "p-queue";

/**
 * Les lectures de messages entiers de la messagerie (#299), bornées par personne et pour l'instance,
 * et les connexions IMAP des autres outils, bornées par personne (#317).
 *
 * POURQUOI. `read_mail`, `read_attachment` et `summarize_mail` lisent chaque message en entier
 * (jusqu'à 10 Mo) et l'analysent. Depuis #404, la source arrive en flux, par morceaux de 1 Mo, et
 * n'est plus gardée en un bloc à côté de l'analyse (voir `messageDe` dans `messagerie.ts`). Estimé
 * sur des messages de 10 Mo (#299, avant #404, d'après des lectures simultanées) : 30 à 60 Mo par
 * lecture, et rien ne bornait le nombre de lectures simultanées. Dix condensés
 * en parallèle prenaient 660 Mo, trente lectures de pièce jointe 1,3 Go. Les bornes de la lecture des
 * PDF ne protègent pas : elles refusent après que le message a été lu. Les relectures, elles, ne
 * s'accumulent pas : la mémoire revient une fois la lecture finie. Ce qu'il faut borner, c'est le
 * nombre de lectures en même temps.
 *
 * COMMENT, sur le modèle des files de la lecture des PDF (`documents/pdf-text.ts`) :
 * - une file commune pour l'instance : {@link LIMITES_LECTURES} `enMemeTemps` lectures à la fois,
 *   `enAttente` en attente au plus, au-delà la demande est refusée (« réessayez ») plutôt
 *   qu'empilée ;
 * - une voie par personne : une seule place à la fois dans la file commune, ses autres lectures
 *   attendent derrière la première, hors de la file, et `parPersonne` en cours ou en attente au
 *   plus. Une personne ne remplit pas seule la file, et n'ouvre qu'une connexion de lecture à la fois
 *   à sa boîte. Les seize places de la file commune comptent donc des personnes : celles qui
 *   attendent derrière une autre lecture de la même personne n'y sont pas, elles comptent dans les
 *   huit de leur voie.
 *
 * L'appelant prend sa place AVANT d'ouvrir la connexion IMAP, et la garde jusqu'à la fin de l'appel,
 * lecture d'une pièce jointe comprise : une demande qui attend ne tient ni connexion ni message, et
 * un message lu ne reste en mémoire que dans l'une des places. Une lecture qui échoue rend sa place
 * comme une autre, et celle qui attendait derrière elle passe à son tour, sans hériter de son erreur.
 *
 * L'ATTENTE EST BORNÉE, ET ANNULABLE (#317). Une demande attend sa place `attenteMs` au plus, dans sa
 * voie puis dans la file commune ; au-delà, elle sort de la file sans rien avoir lu, et le collègue IA
 * reçoit un « réessayez » : celui d'une file pleine si le délai échoit dans la file commune, une
 * phrase qui dit que les lectures que la personne a demandées avant celle-ci ne sont pas finies
 * s'il échoit dans sa voie, derrière elles (`voie`) : une seule, ou jusqu'à sept, lues une à une
 * (#350). Une demande dont l'appel est annulé (le bouton Stop
 * arrête le tour, et avec lui le signal de l'appel) sort de la file tout de suite, et sa place passe
 * à la suivante : elle ne s'exécutera jamais. Une fois commencée, une lecture n'est plus retirée de sa
 * place par la file : la place ne se rend qu'à la fin de la lecture, pour que la borne de mémoire
 * tienne. C'est la messagerie qui arrête une lecture en cours quand l'appel est annulé, en fermant sa
 * connexion (`messagerie.ts`).
 *
 * LES AUTRES OUTILS IMAP (#317). `list_folders`, `search_mail`, `move_mail` et `create_draft` ne lisent
 * pas de message entier, mais chacun ouvre sa connexion IMAP. Une rafale d'appels d'une même personne
 * pouvait dépasser la limite de connexions par utilisateur d'un serveur IMAP (Dovecot :
 * `mail_max_userip_connections`, 10 par défaut). Ils passent par {@link creerBorneDeConnexions} :
 * {@link LIMITES_CONNEXIONS} `aLaFois` connexions à la fois par personne, la même attente bornée et
 * annulable. Cette borne est à part de la file des lectures : elle ne retarde jamais une lecture, et
 * une lecture ne la retarde pas. Une personne tient donc au plus 1 + 2 = 3 connexions IMAP à la fois
 * sur un processus serveur.
 */

export type LimitesLectures = {
  /** Lectures entières à la fois, pour l'instance. */
  enMemeTemps: number;
  /** Lectures en attente dans la file commune, au-delà desquelles on refuse. */
  enAttente: number;
  /** Lectures d'une même personne en cours ou en attente, au-delà desquelles on refuse. */
  parPersonne: number;
  /** L'attente la plus longue d'une lecture avant de commencer, dans sa voie et dans la file. */
  attenteMs: number;
};

/**
 * LES LIMITES CHOISIES.
 *
 * - 4 lectures à la fois : au pire quatre messages de 10 Mo en lecture. Mesuré dans #299, le pic
 *   reste entre 130 et 330 Mo de RSS (médianes) quel que soit le nombre de personnes : 244 Mo pour
 *   trente condensés simultanés, qui en prenaient 1,7 Go sans borne. Le ramasse-miettes laisse
 *   traîner un temps les lectures finies : le pic dépasse les quatre messages en cours.
 * - 16 en attente : la même file que celle des PDF. Une personne n'y tient qu'une place, c'est donc
 *   seize personnes qui attendent derrière les quatre qui lisent.
 * - 8 par personne, en cours ou en attente : la même borne que la voie d'une personne dans la
 *   lecture des PDF, assez pour que le collègue IA lise d'un coup les pièces d'un message.
 * - 60 secondes d'attente au plus : un collègue IA qui attend plus d'une minute une lecture ne la
 *   rend plus à temps à la personne, et la seizième demande pouvait attendre plusieurs minutes (une
 *   place se garde le temps d'un PDF, 20 s au plus, ou d'un condensé de dix messages). Le même délai
 *   que l'OCR des PDF, compté comme lui dès la mise en file.
 */
export const LIMITES_LECTURES: Readonly<LimitesLectures> = Object.freeze({
  enMemeTemps: 4,
  enAttente: 16,
  parPersonne: 8,
  attenteMs: 60_000,
});

export type LimitesConnexions = {
  /** Connexions IMAP d'une même personne à la fois, hors lectures entières. */
  aLaFois: number;
  /** L'attente la plus longue d'une connexion avant de s'ouvrir. */
  attenteMs: number;
};

/**
 * - 2 connexions à la fois par personne : assez pour qu'une recherche et un classement passent
 *   ensemble, et, avec la connexion de lecture, 3 au plus par personne, loin des 10 que Dovecot
 *   admet par défaut, ce qui laisse sa part au client de messagerie de la personne.
 * - 60 secondes d'attente au plus, comme les lectures.
 */
export const LIMITES_CONNEXIONS: Readonly<LimitesConnexions> = Object.freeze({
  aLaFois: 2,
  attenteMs: 60_000,
});

/**
 * Un appel que la file n'a pas fait. `personne` : la voie de la personne était pleine ; `instance` :
 * la file commune était pleine, ou la place n'y est pas venue dans le délai ; `voie` : le délai est
 * échu dans la voie de la personne, derrière ses propres lectures demandées avant celle-ci (une
 * à sept), avant même la file commune (revue de la PR 342, #350) ; `connexions` : aucune des
 * connexions de la personne ne s'est libérée dans le délai.
 */
export type Occupee = {
  occupee: "personne" | "instance" | "voie" | "connexions";
};

/** Un appel annulé avant d'avoir sa place : il n'a rien fait, et ne fera rien. */
export type Annulee = { annulee: true };

const ANNULEE: Annulee = Object.freeze({ annulee: true });

export type FileDeLectures = <T>(
  personne: string,
  lecture: () => Promise<T>,
  /** Le signal d'abandon de l'appel : une demande qui attend sort de la file dès qu'il tombe. */
  appel?: AbortSignal,
) => Promise<{ lu: T } | Occupee | Annulee>;

export type BorneDeConnexions = <T>(
  personne: string,
  travail: () => Promise<T>,
  appel?: AbortSignal,
) => Promise<{ fait: T } | Occupee | Annulee>;

/** Les deux raisons pour lesquelles une demande sort de la file sans avoir commencé. */
const DELAI_ECHU = Symbol("attente échue");
const APPEL_ANNULE = Symbol("appel annulé");

/**
 * L'attente d'une demande : un signal à elle, que la file lit, et qui tombe au bout de `ms` ou quand
 * l'appel est annulé.
 *
 * À SOI, ET DÉBRANCHÉ DÈS QUE LE TRAVAIL COMMENCE. p-queue retire de la file une tâche dont le signal
 * tombe pendant qu'elle attend ; mais si le signal tombe pendant qu'elle s'exécute, p-queue rend aussi
 * sa place, sans attendre la fin du travail, qui continue. Passé tel quel, le signal de l'appel
 * libérerait donc la place d'une lecture encore en cours, et une cinquième lecture entrerait : la
 * borne de mémoire ne tiendrait plus. `debrancher` est appelé à la première ligne du travail : le
 * délai est effacé et l'appel n'est plus écouté, ce signal-ci ne tombe plus.
 */
function attenteDe(ms: number, appel: AbortSignal | undefined) {
  const attente = new AbortController();
  const delai = setTimeout(() => attente.abort(DELAI_ECHU), ms);
  const annuler = () => attente.abort(APPEL_ANNULE);
  appel?.addEventListener("abort", annuler, { once: true });
  return {
    signal: attente.signal,
    debrancher: () => {
      clearTimeout(delai);
      appel?.removeEventListener("abort", annuler);
    },
  };
}

/** Une voie de personne : sa file, et ses demandes en cours ou en attente. */
type Voie = { file: PQueue; enCours: number };

/** Une file de lectures. La messagerie n'en a qu'une, pour tout le processus. */
export function creerFileDeLectures(
  reglage: Partial<LimitesLectures> = {},
): FileDeLectures {
  const limites: LimitesLectures = { ...LIMITES_LECTURES, ...reglage };
  const commune = new PQueue({ concurrency: limites.enMemeTemps });
  const voies = new Map<string, Voie>();

  return async <T>(
    personne: string,
    lecture: () => Promise<T>,
    appel?: AbortSignal,
  ): Promise<{ lu: T } | Occupee | Annulee> => {
    if (appel?.aborted) return ANNULEE;
    const voie = voies.get(personne) ?? {
      file: new PQueue({ concurrency: 1 }),
      enCours: 0,
    };
    if (voie.enCours >= limites.parPersonne) return { occupee: "personne" };
    voie.enCours++;
    voies.set(personne, voie);
    const attente = attenteDe(limites.attenteMs, appel);
    /** Son tour est venu dans sa voie : si le délai échoit encore, c'est dans la file commune. */
    let sonTour = false;
    try {
      /*
       * Dans la voie d'abord, une à la fois : la lecture suivante de la personne attend la fin de
       * celle-ci, ou sa sortie de la file, jamais moins. Puis dans la file commune, avec le même
       * signal : sortie de l'une, la demande sort de l'autre.
       */
      return await voie.file.add(
        async (): Promise<{ lu: T } | Occupee> => {
          sonTour = true;
          if (commune.size >= limites.enAttente) return { occupee: "instance" };
          return {
            lu: await commune.add(
              () => {
                attente.debrancher();
                return lecture();
              },
              { signal: attente.signal },
            ),
          };
        },
        { signal: attente.signal },
      );
    } catch (erreur) {
      if (erreur === DELAI_ECHU)
        return { occupee: sonTour ? "instance" : "voie" };
      if (erreur === APPEL_ANNULE) return ANNULEE;
      throw erreur;
    } finally {
      attente.debrancher();
      voie.enCours--;
      if (voie.enCours === 0) voies.delete(personne);
    }
  };
}

/** Une borne des connexions IMAP des autres outils. La messagerie n'en a qu'une, pour le processus. */
export function creerBorneDeConnexions(
  reglage: Partial<LimitesConnexions> = {},
): BorneDeConnexions {
  const limites: LimitesConnexions = { ...LIMITES_CONNEXIONS, ...reglage };
  const voies = new Map<string, Voie>();

  return async <T>(
    personne: string,
    travail: () => Promise<T>,
    appel?: AbortSignal,
  ): Promise<{ fait: T } | Occupee | Annulee> => {
    if (appel?.aborted) return ANNULEE;
    const voie = voies.get(personne) ?? {
      file: new PQueue({ concurrency: limites.aLaFois }),
      enCours: 0,
    };
    voie.enCours++;
    voies.set(personne, voie);
    const attente = attenteDe(limites.attenteMs, appel);
    try {
      return {
        fait: await voie.file.add(
          () => {
            attente.debrancher();
            return travail();
          },
          { signal: attente.signal },
        ),
      };
    } catch (erreur) {
      if (erreur === DELAI_ECHU) return { occupee: "connexions" };
      if (erreur === APPEL_ANNULE) return ANNULEE;
      throw erreur;
    } finally {
      attente.debrancher();
      voie.enCours--;
      if (voie.enCours === 0) voies.delete(personne);
    }
  };
}
