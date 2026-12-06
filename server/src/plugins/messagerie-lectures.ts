// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import PQueue from "p-queue";

/**
 * Les lectures de messages entiers de la messagerie (#299), bornées par personne et pour l'instance.
 *
 * POURQUOI. `read_mail`, `read_attachment` et `summarize_mail` lisent chaque message en entier, en
 * mémoire : la source (jusqu'à 10 Mo), puis l'analyse de mailparser, qui décode toutes les pièces
 * jointes. Mesuré sur un message de 10 Mo (#299) : 30 à 60 Mo le temps de la lecture, et rien ne
 * bornait le nombre de lectures simultanées. Dix condensés en parallèle prenaient 660 Mo, trente
 * lectures de pièce jointe 1,3 Go. Les bornes de la lecture des PDF ne protègent pas : elles
 * refusent après que le message a été lu. Les relectures, elles, ne s'accumulent pas : la mémoire
 * revient une fois la lecture finie. Ce qu'il faut borner, c'est le nombre de lectures en même temps.
 *
 * COMMENT, sur le modèle des files de la lecture des PDF (`documents/pdf-text.ts`) :
 * - une file commune pour l'instance : {@link LIMITES_LECTURES} `enMemeTemps` lectures à la fois,
 *   `enAttente` en attente au plus, au-delà la demande est refusée (« réessayez ») plutôt
 *   qu'empilée ;
 * - une voie par personne : une seule place à la fois dans la file commune, ses autres lectures
 *   attendent derrière la première, hors de la file, et `parPersonne` en cours ou en attente au
 *   plus. Une personne ne remplit pas seule la file, et n'ouvre qu'une connexion de lecture à la fois
 *   à sa boîte.
 *
 * L'appelant prend sa place AVANT d'ouvrir la connexion IMAP, et la garde jusqu'à la fin de l'appel,
 * lecture d'une pièce jointe comprise : une demande qui attend ne tient ni connexion ni message, et
 * un message lu ne reste en mémoire que dans l'une des places. Une lecture qui échoue rend sa place
 * comme une autre.
 */

export type LimitesLectures = {
  /** Lectures entières à la fois, pour l'instance. */
  enMemeTemps: number;
  /** Lectures en attente dans la file commune, au-delà desquelles on refuse. */
  enAttente: number;
  /** Lectures d'une même personne en cours ou en attente, au-delà desquelles on refuse. */
  parPersonne: number;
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
 */
export const LIMITES_LECTURES: Readonly<LimitesLectures> = Object.freeze({
  enMemeTemps: 4,
  enAttente: 16,
  parPersonne: 8,
});

/** Une lecture refusée parce que la file était pleine : celle de la personne, ou celle de l'instance. */
export type Occupee = { occupee: "personne" | "instance" };

export type FileDeLectures = <T>(
  personne: string,
  lecture: () => Promise<T>,
) => Promise<{ lu: T } | Occupee>;

/** Une file de lectures. La messagerie n'en a qu'une, pour tout le processus. */
export function creerFileDeLectures(
  limites: LimitesLectures = LIMITES_LECTURES,
): FileDeLectures {
  const file = new PQueue({ concurrency: limites.enMemeTemps });
  /** Par personne : ses lectures en cours ou en attente, et la dernière, derrière laquelle passer. */
  const voies = new Map<
    string,
    { enCours: number; derniere: Promise<unknown> }
  >();

  const entrer = async <T>(
    lecture: () => Promise<T>,
  ): Promise<{ lu: T } | Occupee> => {
    if (file.size >= limites.enAttente) return { occupee: "instance" };
    return { lu: await file.add(lecture) };
  };

  return async (personne, lecture) => {
    const voie = voies.get(personne) ?? {
      enCours: 0,
      derniere: Promise.resolve(),
    };
    if (voie.enCours >= limites.parPersonne) return { occupee: "personne" };
    voie.enCours++;
    voies.set(personne, voie);
    const tour = voie.derniere.then(() => entrer(lecture));
    voie.derniere = tour.catch(() => undefined);
    try {
      return await tour;
    } finally {
      voie.enCours--;
      if (voie.enCours === 0) voies.delete(personne);
    }
  };
}
