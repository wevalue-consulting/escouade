// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#596) : ce que partagent les tests de ce que tient une lecture de message
 * (`messagerie-lectures.test.ts`) et la mesure de sa mémoire, que ce fichier fait lui-même quand il
 * est lancé dans un processus à part.
 *
 * POURQUOI UN PROCESSUS À PART. La mémoire hors du tas (`process.memoryUsage().external`) est celle
 * du processus entier. Mesurée dans le processus des tests, elle comptait aussi ce que les autres
 * fichiers de la même part laissaient en route : jusqu'à 9,6 Mo d'écart dans `tests (part 4 sur 4)`
 * (PR 640). Ici, le processus ne fait rien d'autre que ces analyses : la mesure ne dépend plus que
 * d'elles. Elle voit ce que le suivi objet par objet du test ne peut pas voir : une copie d'un morceau
 * ou une chaîne qui en est décodée, gardées à côté, sont d'autres objets (revue de la PR 989).
 *
 * Lancé (`import.meta.main`) avec une lecture en argument ({@link LECTURES}), il fait une analyse de
 * mise en route (le témoin qui ne garde rien), puis UNE analyse de cette lecture, qu'il mesure, et
 * écrit sur sa sortie une ligne JSON : ce qu'elle tient hors du tas, en octets. Une seule mesure par
 * processus : dans un même processus, ce qu'une analyse tenait n'était pas toujours lâché quand la
 * suivante prenait son point de départ (la pièce gardée de 1 Mo, les 20 Mo du témoin qui garde tout,
 * retrouvés ou non d'un essai à l'autre), et l'écart passait à la mesure suivante.
 */

import { pipeline, Readable } from "node:stream";
import { MailParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import { lireSource } from "../../src/plugins/messagerie";

/**
 * La taille de `fin.bin`, la dernière pièce de chaque message de ces mesures. mailparser passe la
 * source à son découpeur par blocs d'au moins 64 Kio (`ChunkedPassthrough` de mailsplit), et tient le
 * dernier bloc incomplet jusqu'à la suite : la limite qui finit la dernière grosse pièce doit être
 * suivie de plus d'un bloc pour être lue avant que la source ne finisse. Encodée en base64, `fin.bin`
 * en fait un peu plus de deux.
 */
export const TAILLE_DE_LA_FIN = 100_000;

/**
 * Un message à `nombre` pièces binaires de `taille` octets chacune, puis `fin.bin`, de
 * {@link TAILLE_DE_LA_FIN} octets.
 */
export async function messageAPiecesDe(
  taille: number,
  nombre = 1,
): Promise<Buffer> {
  const contenu = Buffer.alloc(taille);
  for (let rang = 0; rang < taille; rang += 4093) contenu[rang] = rang % 251;
  return new MailComposer({
    from: "Bob Martin <bob@ministere.test>",
    to: "lectures@ministere.test",
    subject: "Archive",
    text: "L'archive, ci-jointe.",
    attachments: [
      ...Array.from({ length: nombre }, (_, rang) => ({
        filename: `archive-${rang + 1}.bin`,
        content: contenu,
        contentType: "application/zip",
      })),
      {
        filename: "fin.bin",
        content: Buffer.alloc(TAILLE_DE_LA_FIN, 9),
        contentType: "application/zip",
      },
    ],
  })
    .compile()
    .build();
}

/**
 * Une analyse témoin, écrite ici et pas dans le code vérifié (#389) : mailparser avec les mêmes
 * options que `analyser`, la source reçue en flux, chaque pièce lue en flux puis lâchée. Celle qui
 * ne garde rien montre ce que mailparser tient de lui-même. Celle qui garde tout (#596) tient,
 * jusqu'à la fin de l'analyse, chaque morceau de la source, chaque morceau de chaque pièce et chaque
 * pièce rassemblée : ce que ferait un code qui garde tout le corps du message.
 */
export function analyseTemoin(
  source: Readable,
  garderTout: boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const analyseur = new MailParser({
      skipImageLinks: true,
      skipTextLinks: true,
      skipTextToHtml: true,
      checksumAlgo: false,
    });
    const tenus: Buffer[] = [];
    analyseur.on("error", reject);
    let enLecture = false;
    const lire = (): void => {
      enLecture = true;
      const donnee = analyseur.read() as
        | { type: "text" }
        | {
            type: "attachment";
            content: NodeJS.ReadableStream;
            release?: (() => void) | null;
          }
        | null;
      if (donnee === null) {
        enLecture = false;
        return;
      }
      if (donnee.type === "text") {
        lire();
        return;
      }
      const morceaux: Buffer[] = [];
      donnee.content.on("data", (morceau: Buffer) => {
        if (garderTout) morceaux.push(morceau);
      });
      donnee.content.once("end", () => {
        if (garderTout) tenus.push(...morceaux, Buffer.concat(morceaux));
        donnee.release?.();
        lire();
      });
    };
    analyseur.on("readable", () => {
      if (!enLecture) lire();
    });
    analyseur.on("end", () => resolve());
    if (garderTout)
      source.on("data", (morceau: Buffer) => {
        tenus.push(morceau);
      });
    pipeline(source, analyseur, (erreur) => {
      if (erreur) reject(erreur);
    });
  });
}

/** La taille de chaque grosse pièce du message mesuré dans le processus à part. */
export const TAILLE_MESUREE = 1_000_000;
/** Le nombre de grosses pièces du message mesuré dans le processus à part. */
export const PIECES_MESUREES = 10;
/** Les lectures que le processus à part sait mesurer, chacune par son nom en argument. */
export const LECTURES = [
  "témoin",
  "témoin qui garde tout",
  "liste",
  "pièce lue",
] as const;
export type Lecture = (typeof LECTURES)[number];

/** La source donnée en flux, par blocs de 64 Kio : des vues du message, qui n'allouent rien. */
function enFlux(brut: Buffer): Readable {
  const blocs: Buffer[] = [];
  for (let debut = 0; debut < brut.length; debut += 64 * 1024)
    blocs.push(brut.subarray(debut, debut + 64 * 1024));
  return Readable.from(blocs, { objectMode: false });
}

/**
 * La mesure, dans ce processus seulement : ce que l'analyse du message par `lecture` tient hors du
 * tas à la fin de sa dernière grosse pièce, le ramasse-miettes forcé, au-delà de ce qu'il y avait
 * avant elle. L'analyse est alors encore en cours (`fin.bin` suit) : mailparser garde chaque pièce
 * passée, et ce que le code y a attaché. Une analyse qui ne rend pas toutes ses pièces rend NaN.
 */
async function mesurer(lecture: Lecture): Promise<number> {
  const brut = await messageAPiecesDe(TAILLE_MESUREE, PIECES_MESUREES);
  const prototype = MailParser.prototype as {
    read: (...a: unknown[]) => unknown;
  };
  const lireReel = prototype.read;
  let finies = 0;
  let aLaFin = Number.NaN;
  // Remplacé à la main : ce processus ne fait que ces analyses, et un espion garderait ce qu'il voit.
  prototype.read = function (this: object, ...args: unknown[]) {
    const donnee = lireReel.apply(this, args) as {
      type?: string;
      release?: (() => void) | null;
    } | null;
    const liberer = donnee?.type === "attachment" ? donnee.release : null;
    if (donnee && liberer)
      donnee.release = () => {
        finies += 1;
        if (finies === PIECES_MESUREES) {
          Bun.gc(true);
          aLaFin = process.memoryUsage().external;
        }
        liberer();
      };
    return donnee;
  };
  const une = async (lue: Lecture) => {
    finies = 0;
    aLaFin = Number.NaN;
    // Un tour de la boucle d'événements avant le point de départ : l'analyse d'avant n'est lâchée
    // qu'après sa promesse (la fin du `pipeline`).
    await Bun.sleep(10);
    Bun.gc(true);
    const avant = process.memoryUsage().external;
    const source = enFlux(brut);
    if (lue === "témoin" || lue === "témoin qui garde tout")
      await analyseTemoin(source, lue === "témoin qui garde tout");
    else await lireSource(source, lue === "pièce lue" ? 1 : undefined);
    return finies === PIECES_MESUREES + 1 ? aLaFin - avant : Number.NaN;
  };
  // La mise en route ne garde rien : elle ne laisse rien à lâcher pendant la mesure.
  await une("témoin");
  return une(lecture);
}

if (import.meta.main) {
  const lecture = process.argv[2] as Lecture;
  if (!LECTURES.includes(lecture)) {
    console.error(`lecture inconnue : ${process.argv[2]}`);
    process.exit(2);
  }
  const mesure = await mesurer(lecture);
  // Une mesure qui n'en est pas une (NaN, que JSON écrirait `null`) fait échouer le processus, pas
  // passer une borne.
  if (!Number.isFinite(mesure)) {
    console.error(
      `« ${lecture} » : l'analyse n'a pas rendu ses ${PIECES_MESUREES + 1} pièces, rien n'est mesuré`,
    );
    process.exit(1);
  }
  console.log(JSON.stringify(mesure));
}
