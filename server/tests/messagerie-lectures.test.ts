// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { APPEL_COUPE_PAR_UNE_ATTENTE } from "@openbot/shared/approval-outcomes";
import { UNE_ETAPE_ATTEND_LA_PERSONNE } from "@openbot/toolkit/run-stop";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ImapFlow } from "imapflow";
import { MailParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import { credentialPlace, encryptSecret } from "../src/credentials";
import {
  callTool,
  lectureOccupee,
  lireSource,
  MORCEAU_IMAP,
} from "../src/plugins/messagerie";
import { installerCoffreMessagerie } from "../src/plugins/messagerie-coffre";
import {
  creerBorneDeConnexions,
  creerFileDeLectures,
  LIMITES_CONNEXIONS,
  LIMITES_LECTURES,
} from "../src/plugins/messagerie-lectures";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import { appelArrete } from "../src/plugins/arret-des-appels";
import type { PluginStore } from "../src/plugins/store";
import { grantedTools } from "../src/plugins/tools";
import { transientAnswer } from "../src/plugins/transient";
import { pdfFixtures } from "./fixtures/pdf";
import {
  analyseTemoin,
  LECTURES,
  type Lecture,
  messageAPiecesDe,
  PIECES_MESUREES,
  TAILLE_DE_LA_FIN,
  TAILLE_MESUREE,
} from "./support/memoire-lecture-messagerie";
import {
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MESSAGE_BUDGET,
  MESSAGE_PIECES,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/**
 * Les lectures de messages entiers, bornées par personne et pour l'instance (#299), contre la
 * messagerie de test (IMAP par hoodiecrow, dans le processus, sur `127.0.0.1`).
 *
 * Ce qui est réel : `callTool` de la messagerie, sa file de lectures avec les limites de production
 * ({@link LIMITES_LECTURES}), le protocole IMAP. Ce qui est simulé : le coffre (un accès factice
 * en mémoire, sans base), et une porte posée sur la lecture de la source d'un message
 * (`fetchOne` avec `source`), qui tient les lectures en cours le temps de les compter. Depuis #404,
 * la source arrive par morceaux : la porte tient chacun, et une seconde porte, les morceaux qui
 * suivent le premier.
 *
 * La mesure qui fonde ces bornes est dans l'issue #299 : un message de 10 Mo coûte 30 à 60 Mo le
 * temps de sa lecture, et rien ne bornait le nombre de lectures simultanées.
 */

const CLE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
/** Une personne dont l'accès est refusé par la messagerie : son mot de passe est faux. */
const INTRUS = "lectures-intrus";

const messagerie = await demarrerMessagerieDeTest();
const ENVIRONNEMENT = messagerie.environnement();

const { enMemeTemps, enAttente, parPersonne } = LIMITES_LECTURES;

/** Les lectures de source en cours, tenues par la porte, et le plus grand nombre vu à la fois. */
let enCours = 0;
let auPlus = 0;
/** Chaque porte fermée et pas encore rouverte : `ouvrirLesPortes` les rouvre toutes. */
const portes: (() => void)[] = [];
let porte: Promise<void> = Promise.resolve();

function fermerLaPorte() {
  porte = new Promise<void>((resolve) => {
    portes.push(resolve);
  });
  auPlus = 0;
}

function ouvrirLesPortes() {
  for (const ouvrir of portes.splice(0)) ouvrir();
}

/**
 * Escouade (#404) : chaque demande de la source, telle que le code la fait (`source` de `fetchOne`),
 * et une porte posée sur les seuls morceaux qui suivent le premier (`start` au-delà de zéro) : elle
 * tient une lecture au milieu de la réception, son premier morceau déjà passé à l'analyse.
 */
const demandesDeSource: unknown[] = [];
let suitesEnCours = 0;
let porteDesSuites: Promise<void> = Promise.resolve();

function fermerLaPorteDesSuites() {
  porteDesSuites = new Promise<void>((resolve) => {
    portes.push(resolve);
  });
}

/**
 * La même porte, posée sur la liste des dossiers (`list`), que seuls les autres outils demandent
 * (`list_folders`, `move_mail`, `create_draft`) : elle tient leurs connexions ouvertes (#317).
 */
let listesEnCours = 0;
let listesAuPlus = 0;
let porteDesListes: Promise<void> = Promise.resolve();

function fermerLaPorteDesListes() {
  porteDesListes = new Promise<void>((resolve) => {
    portes.push(resolve);
  });
  listesAuPlus = 0;
}

/**
 * Une connexion fermée par le code (un appel annulé, #317) n'attend plus la porte : l'échange en
 * cours échoue, comme il échouerait sur un vrai serveur.
 */
const fermee = (client: ImapFlow) =>
  new Promise<void>((resolve) => {
    client.once("close", () => resolve());
  });

const fetchOneReel = ImapFlow.prototype.fetchOne;
const listReel = ImapFlow.prototype.list;
let espion: { mockRestore: () => void } | undefined;
let espionDesListes: { mockRestore: () => void } | undefined;

beforeAll(async () => {
  // Posés ici, et retirés dans `afterAll` : les autres fichiers de la même suite lisent les vrais.
  espion = spyOn(ImapFlow.prototype, "fetchOne").mockImplementation(
    async function (this: ImapFlow, ...args: Parameters<ImapFlow["fetchOne"]>) {
      const demande = args[1] as { source?: unknown } | undefined;
      if (!demande?.source) return fetchOneReel.apply(this, args);
      demandesDeSource.push(demande.source);
      enCours += 1;
      auPlus = Math.max(auPlus, enCours);
      const suite =
        typeof demande.source === "object" &&
        Number((demande.source as { start?: unknown }).start) > 0;
      if (suite) suitesEnCours += 1;
      try {
        const close = fermee(this);
        await Promise.race([porte, close]);
        if (suite) await Promise.race([porteDesSuites, close]);
        return await fetchOneReel.apply(this, args);
      } finally {
        enCours -= 1;
        if (suite) suitesEnCours -= 1;
      }
    } as ImapFlow["fetchOne"],
  );
  espionDesListes = spyOn(ImapFlow.prototype, "list").mockImplementation(
    async function (this: ImapFlow, ...args: Parameters<ImapFlow["list"]>) {
      listesEnCours += 1;
      listesAuPlus = Math.max(listesAuPlus, listesEnCours);
      try {
        await porteDesListes;
        return await listReel.apply(this, args);
      } finally {
        listesEnCours -= 1;
      }
    } as ImapFlow["list"],
  );
  // Escouade (#357) : chacun chiffré pour sa ligne du coffre, « bon » et « faux ».
  const chiffre = async (ligne: string, motDePasse: string) =>
    encryptSecret(
      CLE,
      JSON.stringify({
        identifiant: IDENTIFIANT,
        motDePasse,
        adresse: IDENTIFIANT,
      }),
      credentialPlace(ligne),
    );
  const bon = await chiffre("bon", MOT_DE_PASSE);
  const faux = await chiffre("faux", "pas-le-bon-mot-de-passe");
  installerCoffreMessagerie({
    encryptionKey: CLE,
    store: {
      findLiveByKey: async ({ keyId }) =>
        ({ id: keyId === INTRUS ? "faux" : "bon" }) as never,
      readSecret: async (id) => ({
        encryptedValue: id === "faux" ? faux : bon,
        revokedAt: null,
      }),
    },
  });
});

/** Chaque appel lancé par un test, attendu avant le test suivant. */
const lances: Promise<unknown>[] = [];

// Un test qui échoue ne laisse aucune lecture, tenue ou en attente, au test suivant.
afterEach(async () => {
  ouvrirLesPortes();
  await Promise.allSettled(lances.splice(0));
  expect(enCours).toBe(0);
  expect(suitesEnCours).toBe(0);
  expect(listesEnCours).toBe(0);
});

afterAll(async () => {
  ouvrirLesPortes();
  espion?.mockRestore();
  espionDesListes?.mockRestore();
  installerCoffreMessagerie(null);
  await messagerie.arreter();
});

const outil = (
  personne: string,
  nom: string,
  args: Record<string, unknown> = { uid: 1 },
  signal?: AbortSignal,
) => {
  const appel = callTool(
    {
      url: "builtin://messagerie",
      actorId: personne,
      ...(signal ? { signal } : {}),
    },
    nom,
    args,
    ENVIRONNEMENT,
  );
  lances.push(appel);
  return appel;
};

const lire = (personne: string, args: Record<string, unknown> = { uid: 1 }) =>
  outil(personne, "read_mail", args);

async function jusqua(condition: () => boolean, delai = 3_000) {
  const fin = Date.now() + delai;
  while (!condition()) {
    if (Date.now() > fin) throw new Error("la condition n'est jamais venue");
    await Bun.sleep(5);
  }
}

/** Le temps laissé aux lectures qui ne devraient pas commencer, pour les voir si elles commencent. */
const LAISSER_VENIR = () => Bun.sleep(200);

/** Une promesse dont on sait, sans l'attendre, si elle est réglée. */
function suivie<T>(promesse: Promise<T>) {
  const suivi = { reglee: false, promesse };
  promesse.then(
    () => {
      suivi.reglee = true;
    },
    () => {
      suivi.reglee = true;
    },
  );
  return suivi;
}

/**
 * Un travail tenu, pour la file seule (#317) : `commencee` dit s'il a commencé, `lacher` le laisse
 * finir, et il rend `valeur`.
 */
function tache(valeur: string) {
  let lacher = () => {};
  const tenue = new Promise<void>((resolve) => {
    lacher = resolve;
  });
  const suivi = {
    commencee: false,
    lacher: () => lacher(),
    lecture: async () => {
      suivi.commencee = true;
      await tenue;
      return valeur;
    },
  };
  return suivi;
}

/** La valeur d'une promesse qui doit se régler vite : bien avant la fin des travaux tenus. */
async function avant<T>(promesse: Promise<T>, delai = 2_000): Promise<T> {
  const trop = Symbol("pas réglée à temps");
  const valeur = await Promise.race([
    promesse,
    Bun.sleep(delai).then(() => trop),
  ]);
  if (valeur === trop)
    throw new Error(`la promesse ne s'est pas réglée en ${delai} ms`);
  return valeur as T;
}

const OCCUPEE_INSTANCE = "trop de messages étaient en cours de lecture";
const OCCUPEE_PERSONNE = "lectures de messages de cette personne";

describe("les lectures de messages entiers, bornées (#299)", () => {
  test("les limites de production : quatre à la fois, seize en attente, huit par personne, une minute d'attente, deux connexions", () => {
    expect(enMemeTemps).toBe(4);
    expect(enAttente).toBe(16);
    expect(parPersonne).toBe(8);
    expect(LIMITES_LECTURES.attenteMs).toBe(60_000);
    expect(LIMITES_CONNEXIONS).toEqual({ aLaFois: 2, attenteMs: 60_000 });
  });

  test("pour l'instance, quatre lectures à la fois ; celles qui attendent n'ont ouvert aucune connexion", async () => {
    fermerLaPorte();
    const connexionsAvant = messagerie.authentificationsImap();
    const appels = Array.from({ length: enMemeTemps + 2 }, (_, rang) =>
      lire(`lectures-instance-${rang}`),
    );
    await jusqua(() => enCours >= enMemeTemps);
    await LAISSER_VENIR();
    expect(enCours).toBe(enMemeTemps);
    expect(messagerie.authentificationsImap() - connexionsAvant).toBe(
      enMemeTemps,
    );
    ouvrirLesPortes();
    const lus = await Promise.all(appels);
    for (const lu of lus) {
      expect(lu.isError).toBe(false);
      expect(lu.text).toContain(MESSAGE_BUDGET.sujet);
    }
    expect(auPlus).toBe(enMemeTemps);
    expect(messagerie.authentificationsImap() - connexionsAvant).toBe(
      enMemeTemps + 2,
    );
  });

  test("au-delà de l'attente, la lecture est refusée tout de suite, sans rien lire, et les autres passent", async () => {
    fermerLaPorte();
    const debordent = 2;
    const appels = Array.from(
      { length: enMemeTemps + enAttente + debordent },
      (_, rang) => suivie(lire(`lectures-attente-${rang}`)),
    );
    await jusqua(() => enCours >= enMemeTemps);
    await LAISSER_VENIR();
    expect(enCours).toBe(enMemeTemps);
    const reglees = appels.filter((appel) => appel.reglee);
    expect(reglees).toHaveLength(debordent);
    for (const appel of reglees) {
      const lu = await appel.promesse;
      expect(lu.isError).toBe(true);
      expect(lu.text).toContain(OCCUPEE_INSTANCE);
      expect(lu.text).not.toContain(MESSAGE_BUDGET.sujet);
    }
    ouvrirLesPortes();
    const lus = await Promise.all(appels.map((appel) => appel.promesse));
    expect(lus.filter((lu) => !lu.isError)).toHaveLength(
      enMemeTemps + enAttente,
    );
    expect(auPlus).toBe(enMemeTemps);
  });

  test("par personne, une lecture à la fois, huit en cours ou en attente au plus", async () => {
    fermerLaPorte();
    const appels = Array.from({ length: parPersonne + 1 }, () =>
      suivie(lire("lectures-une-personne")),
    );
    await jusqua(() => enCours >= 1);
    await LAISSER_VENIR();
    expect(enCours).toBe(1);
    const reglees = appels.filter((appel) => appel.reglee);
    expect(reglees).toHaveLength(1);
    const lu = await reglees[0]?.promesse;
    expect(lu?.isError).toBe(true);
    expect(lu?.text).toContain(`${parPersonne} ${OCCUPEE_PERSONNE}`);
    ouvrirLesPortes();
    const lus = await Promise.all(appels.map((appel) => appel.promesse));
    expect(lus.filter((resultat) => !resultat.isError)).toHaveLength(
      parPersonne,
    );
    expect(auPlus).toBe(1);
  });

  test("toutes les lectures entières passent par la file : read_attachment et summarize_mail aussi", async () => {
    fermerLaPorte();
    const personne = "lectures-trois-outils";
    const appels = [
      lire(personne),
      outil(personne, "read_attachment", {
        folder: MESSAGE_PIECES.dossier,
        uid: 1,
        attachment: 2,
      }),
      outil(personne, "summarize_mail", { folder: "INBOX", limit: 1 }),
    ];
    await jusqua(() => enCours >= 1);
    await LAISSER_VENIR();
    expect(enCours).toBe(1);
    ouvrirLesPortes();
    const lus = await Promise.all(appels);
    for (const lu of lus) expect(lu.isError).toBe(false);
    expect(auPlus).toBe(1);
  });

  test("une lecture qui échoue rend sa place : refus d'argument, accès refusé, message absent", async () => {
    const personne = "lectures-echecs";
    const essais = parPersonne + 2;
    for (let essai = 0; essai < essais; essai++)
      await expect(
        lire(personne, { uid: "pas-un-uid" }),
      ).rejects.toBeInstanceOf(PluginRefusedError);
    for (let essai = 0; essai < essais; essai++) {
      const absent = await lire(personne, { uid: 999 });
      expect(absent.isError).toBe(true);
      expect(absent.text).toContain("There is no message with uid 999");
    }
    for (let essai = 0; essai < essais; essai++) {
      const refuse = await lire(INTRUS);
      expect(refuse.isError).toBe(true);
      expect(refuse.text).toContain("La messagerie a refusé l'accès");
    }
    const lu = await lire(personne);
    expect(lu.isError).toBe(false);
    expect(lu.text).toContain(MESSAGE_BUDGET.sujet);
  });
});

const ANNULE = "L'appel a été annulé avant d'aboutir";

describe("Stop, du tour au magasin (#317)", () => {
  test("l'outil d'une application passe au magasin le signal d'abandon que le tour lui donne", async () => {
    const recus: (AbortSignal | undefined)[] = [];
    const [outilDeLaMessagerie] = await grantedTools({
      store: {
        callTool: async (appel: { signal?: AbortSignal }) => {
          recus.push(appel.signal);
          return { text: "lu", isError: false };
        },
        listForAgent: async () => ({
          tools: [
            {
              toolName: "mcp__messagerie__read_mail",
              ref: "messagerie/read_mail",
              description: "Read one message.",
              inputSchema: { type: "object" },
            },
          ],
        }),
      } as unknown as PluginStore,
      botId: "bot-stop",
      actorId: "personne-stop",
    });
    const stop = new AbortController();
    await outilDeLaMessagerie?.execute({ uid: 1 }, { signal: stop.signal });
    expect(recus).toEqual([stop.signal]);

    // #1995 : déjà arrêté, il ne part pas, et dit la vraie raison : un Stop, ou une carte qui attend.
    const arrete = async (raison?: unknown) =>
      outilDeLaMessagerie?.execute(
        { uid: 2 },
        { signal: AbortSignal.abort(raison) },
      );
    expect(await arrete()).toContain("Tour arrêté avant l'appel");
    expect(await arrete(UNE_ETAPE_ATTEND_LA_PERSONNE)).toBe(
      `Refused. ${APPEL_COUPE_PAR_UNE_ATTENTE}`,
    );
    expect(recus).toHaveLength(1);
  });
});

describe("ce que rend un appel coupé par la carte d'un autre (#1995)", () => {
  /** La forme que la conversation dessine « Bloqué » et traduit (`interface-en-francais.test.tsx`). */
  const MARQUEE = `Refused. ${APPEL_COUPE_PAR_UNE_ATTENTE}`;
  const outilDe = async (callTool: () => Promise<unknown>) => {
    const [accorde] = await grantedTools({
      store: {
        callTool,
        listForAgent: async () => ({
          tools: [
            {
              toolName: "mcp__lasuite-drive__upload_file",
              ref: "lasuite-drive/upload_file",
              description: "Upload one file.",
              inputSchema: { type: "object" },
            },
          ],
        }),
      } as unknown as PluginStore,
      botId: "bot-1995",
      actorId: "personne-1995",
    });
    if (!accorde) throw new Error("outil absent");
    return accorde;
  };

  test("une lecture coupée, et un dépôt coupé avant sa carte : la même réponse, marquée", async () => {
    const carte = new AbortController();
    const lecture = await outilDe(async () => {
      carte.abort(UNE_ETAPE_ATTEND_LA_PERSONNE);
      return appelArrete("Fichiers", carte.signal);
    });
    expect(await lecture.execute({}, { signal: carte.signal })).toBe(MARQUEE);
    // Sans tour coupé, la même phrase vient de l'application : elle reste dans son enveloppe.
    const application = await outilDe(async () => ({
      text: APPEL_COUPE_PAR_UNE_ATTENTE,
      isError: true,
    }));
    expect(await application.execute({})).toStartWith("The vendor reported");
    const depot = await outilDe(async () => {
      throw new PluginRefusedError(APPEL_COUPE_PAR_UNE_ATTENTE, null);
    });
    expect(await depot.execute({})).toBe(MARQUEE);
  });

  test("vingt dépôts, une carte : tous les appels coupés dans la file ont la même réponse", async () => {
    const carte = new AbortController();
    const premiers = Promise.withResolvers<void>();
    let partis = 0;
    const depot = await outilDe(async () => {
      partis++;
      premiers.resolve();
      await new Promise((fini) =>
        carte.signal.addEventListener("abort", fini, { once: true }),
      );
      throw new PluginRefusedError(APPEL_COUPE_PAR_UNE_ATTENTE, null);
    });
    const appels = Array.from({ length: 19 }, (_, rang) =>
      depot.execute({ filename: `${rang}.md` }, { signal: carte.signal }),
    );
    await premiers.promise;
    await Bun.sleep(20);
    carte.abort(UNE_ETAPE_ATTEND_LA_PERSONNE);
    expect(await Promise.all(appels)).toEqual(Array(19).fill(MARQUEE));
    // Une partie n'a jamais quitté la file : c'est elle que ce test tient.
    expect(partis).toBeLessThan(19);
  });
});

describe("Stop et connexions, par la messagerie (#317)", () => {
  test("Stop, en attente : la lecture sort de la file tout de suite, sans avoir ouvert de connexion, et sa place passe à la suivante", async () => {
    fermerLaPorte();
    const connexionsAvant = messagerie.authentificationsImap();
    const avantElle = enMemeTemps + enAttente - 1;
    const appels = Array.from({ length: avantElle }, (_, rang) =>
      lire(`stop-attente-${rang}`),
    );
    await jusqua(() => enCours >= enMemeTemps);
    const stop = new AbortController();
    const annulee = suivie(
      outil("stop-attente-annulee", "read_mail", { uid: 1 }, stop.signal),
    );
    await LAISSER_VENIR();
    // La file est pleine : une personne de plus est refusée.
    const refusee = await lire("stop-attente-refusee");
    expect(refusee.text).toContain(OCCUPEE_INSTANCE);
    stop.abort();
    const lu = await avant(annulee.promesse);
    expect(lu.isError).toBe(true);
    expect(lu.text).toContain(ANNULE);
    // Sa place est rendue : la personne suivante attend, au lieu d'être refusée.
    const suivante = suivie(lire("stop-attente-suivante"));
    await LAISSER_VENIR();
    expect(suivante.reglee).toBe(false);
    ouvrirLesPortes();
    const lus = await Promise.all([...appels, suivante.promesse]);
    for (const resultat of lus) expect(resultat.isError).toBe(false);
    // Toutes ont ouvert leur connexion, sauf l'annulée et la refusée.
    expect(messagerie.authentificationsImap() - connexionsAvant).toBe(
      avantElle + 1,
    );
  });

  test("Stop, pendant la lecture : la connexion est fermée, la lecture s'arrête, et la suivante de la personne passe", async () => {
    fermerLaPorte();
    const personne = "stop-en-cours";
    const stop = new AbortController();
    const enLecture = suivie(
      outil(personne, "read_mail", { uid: 1 }, stop.signal),
    );
    await jusqua(() => enCours >= 1);
    const suivante = suivie(lire(personne));
    await LAISSER_VENIR();
    expect(enCours).toBe(1);
    stop.abort();
    const lu = await avant(enLecture.promesse);
    expect(lu.isError).toBe(true);
    expect(lu.text).toContain(ANNULE);
    expect(lu.text).not.toContain(MESSAGE_BUDGET.sujet);
    // La porte est toujours fermée : la suivante a pris la place, et lit à son tour.
    await jusqua(() => enCours >= 1);
    expect(suivante.reglee).toBe(false);
    ouvrirLesPortes();
    const apres = await suivante.promesse;
    expect(apres.isError).toBe(false);
    expect(apres.text).toContain(MESSAGE_BUDGET.sujet);
  });

  test("un appel déjà annulé ne lit rien et n'ouvre aucune connexion", async () => {
    const connexionsAvant = messagerie.authentificationsImap();
    for (const nom of ["read_mail", "list_folders"]) {
      const lu = await outil(
        "stop-avant",
        nom,
        { uid: 1 },
        AbortSignal.abort(),
      );
      expect(lu.isError).toBe(true);
      expect(lu.text).toContain(ANNULE);
    }
    expect(messagerie.authentificationsImap()).toBe(connexionsAvant);
  });

  test("les autres outils : deux connexions à la fois par personne, et une lecture de la même personne passe pendant ce temps", async () => {
    fermerLaPorteDesListes();
    const personne = "connexions-bornees";
    const connexionsAvant = messagerie.authentificationsImap();
    const listes = Array.from({ length: 3 }, () =>
      suivie(outil(personne, "list_folders", {})),
    );
    await jusqua(() => listesEnCours >= 2);
    await LAISSER_VENIR();
    expect(listesEnCours).toBe(2);
    expect(messagerie.authentificationsImap() - connexionsAvant).toBe(2);
    // La borne est à part de la file des lectures : elle ne la retarde pas.
    const lu = await avant(lire(personne));
    expect(lu.isError).toBe(false);
    expect(lu.text).toContain(MESSAGE_BUDGET.sujet);
    // Stop : une demande qui attend une connexion sort tout de suite, sans en avoir ouvert.
    const stop = new AbortController();
    const annulee = suivie(
      outil(personne, "search_mail", { query: "budget" }, stop.signal),
    );
    await LAISSER_VENIR();
    expect(annulee.reglee).toBe(false);
    stop.abort();
    expect((await avant(annulee.promesse)).text).toContain(ANNULE);
    ouvrirLesPortes();
    for (const liste of listes) {
      const resultat = await liste.promesse;
      expect(resultat.isError).toBe(false);
      expect(resultat.text).toContain("Drafts");
    }
    expect(listesAuPlus).toBe(2);
    // Trois listes et une lecture ; ni la recherche annulée ni rien d'autre.
    expect(messagerie.authentificationsImap() - connexionsAvant).toBe(4);
  });
});

describe("read_mail et summarize_mail listent les pièces jointes sans en garder le contenu (#317)", () => {
  /** Un message à trois pièces, dont une binaire de 300 000 octets, assez grosse pour se voir. */
  async function messageAPieces() {
    const binaire = Buffer.alloc(300_000, 7);
    for (let rang = 0; rang < binaire.length; rang += 97)
      binaire[rang] = rang % 251;
    const pieces = [
      { filename: "plan.bin", content: binaire, type: "application/zip" },
      {
        filename: "notes.txt",
        content: Buffer.from("Ordre du jour : budget.", "utf8"),
        type: "text/plain; charset=utf-8",
      },
      {
        filename: "rapport.pdf",
        content: Buffer.from(pdfFixtures.text()),
        type: "application/pdf",
      },
    ];
    const brut = await new MailComposer({
      from: `Bob Martin <bob@ministere.test>`,
      to: IDENTIFIANT,
      subject: "Pièces du comité",
      text: "Les pièces du comité, ci-jointes.",
      attachments: pieces.map(({ filename, content, type }) => ({
        filename,
        content,
        contentType: type,
      })),
    })
      .compile()
      .build();
    return { brut, pieces };
  }

  /**
   * `travail`, et la taille de chaque rassemblement (`Buffer.concat`) fait pendant lui. Lues AVANT
   * de retirer l'espion : `mockRestore` vide `mock.calls`, et une lecture faite après ne voyait
   * jamais rien (#350).
   */
  async function rassemblementsPendant<T>(travail: () => Promise<T>) {
    const espion = spyOn(Buffer, "concat");
    try {
      const valeur = await travail();
      const tailles = espion.mock.calls.map(([morceaux]) =>
        (morceaux as readonly Uint8Array[]).reduce(
          (total, morceau) => total + morceau.length,
          0,
        ),
      );
      // Un témoin : l'espion voit bien les rassemblements.
      expect(tailles.length).toBeGreaterThan(0);
      return { valeur, tailles };
    } finally {
      espion.mockRestore();
    }
  }

  test("la même liste, dans le même ordre et aux mêmes tailles que les pièces gardées, sans rien rassembler", async () => {
    const { brut, pieces } = await messageAPieces();
    const tailles = pieces.map((piece) => piece.content.length);

    // Ce que lisent `read_mail` et `summarize_mail` : la liste seule. Le contenu de chaque pièce passe
    // en flux, compté : aucune pièce ne le porte, et rien n'est rassemblé à la taille d'une pièce.
    const { valeur: liste, tailles: rassemblees } = await rassemblementsPendant(
      () => lireSource(brut),
    );
    for (const taille of tailles) expect(rassemblees).not.toContain(taille);
    for (const piece of liste.pieces) expect("contenu" in piece).toBe(false);
    expect(liste.gardee).toBeNull();
    expect(liste.pieces.map((piece) => piece.octets)).toEqual(tailles);
    expect(liste.entetes.join("\n")).toContain(
      "1. plan.bin (application/zip, 300000 bytes); 2. notes.txt (text/plain, 23 bytes); 3. rapport.pdf (application/pdf,",
    );

    // Ce que garde `read_attachment` : la pièce demandée, entière, sous le numéro que la liste lui
    // donne. La liste, les en-têtes et le texte sont ceux de `read_mail`.
    for (const [rang, attendue] of pieces.entries()) {
      const lu = await lireSource(brut, rang + 1);
      expect(lu.gardee?.contenu.equals(attendue.content)).toBe(true);
      expect(lu.gardee?.octets).toBe(attendue.content.length);
      expect(lu.pieces).toEqual(liste.pieces);
      expect(lu.entetes).toEqual(liste.entetes);
      expect(lu.texte).toBe(liste.texte);
    }
    // Un numéro au-delà de la liste ne garde rien.
    expect((await lireSource(brut, pieces.length + 1)).gardee).toBeNull();
  });

  test("read_attachment ne rassemble que la pièce demandée, jamais les autres pièces du message (#350)", async () => {
    // Trois pièces de tailles distinctes : chaque rassemblement se reconnaît à sa taille.
    const tailles = [300_000, 310_000, 320_000];
    const brut = await new MailComposer({
      from: "Bob Martin <bob@ministere.test>",
      to: IDENTIFIANT,
      subject: "Trois archives",
      text: "Les trois archives, ci-jointes.",
      attachments: tailles.map((taille, rang) => ({
        filename: `archive-${rang + 1}.bin`,
        content: Buffer.alloc(taille, rang + 1),
        contentType: "application/zip",
      })),
    })
      .compile()
      .build();
    const { valeur: lu, tailles: vus } = await rassemblementsPendant(() =>
      lireSource(brut, 2),
    );
    expect(vus.filter((taille) => taille === 310_000)).toHaveLength(1);
    expect(vus).not.toContain(300_000);
    expect(vus).not.toContain(320_000);
    expect(lu.gardee?.nom).toBe("archive-2.bin");
    expect(lu.gardee?.contenu.equals(Buffer.alloc(310_000, 2))).toBe(true);
    expect(lu.pieces.map((piece) => piece.octets)).toEqual(tailles);
  });

  /** Dans {@link tenuPendantLAnalyse}, l'analyse témoin qui ne garde rien, au lieu de `lireSource`. */
  const TEMOIN = Symbol("témoin");
  /** Dans {@link tenuPendantLAnalyse}, l'analyse témoin qui garde tout (#596). */
  const TEMOIN_QUI_GARDE = Symbol("témoin qui garde tout");

  /** La taille des blocs dans lesquels {@link tenuPendantLAnalyse} donne la source (#596). */
  const BLOC_DE_SOURCE = 64 * 1024;

  /**
   * Un objet suivi sans être retenu, avec la mémoire qu'il désigne (son `ArrayBuffer`), et sa
   * taille (#596).
   */
  type Suivi = {
    objet: WeakRef<Buffer>;
    tampon: WeakRef<ArrayBufferLike>;
    octets: number;
  };

  /**
   * Ce que tient encore une lecture au milieu de son analyse, suivi objet par objet (#596).
   *
   * POURQUOI PLUS LA MÉMOIRE DU PROCESSUS. Jusqu'à #596, ces tests mesuraient la mémoire hors du tas
   * (`process.memoryUsage().external`) que l'analyse laissait, le ramasse-miettes forcé. C'est celle
   * du processus entier : dans `tests (part 4 sur 4)`, ce fichier tourne après plus de deux cents
   * autres, et ce que leur activité laisse en route s'y ajoute. Une mesure s'y écartait jusqu'à
   * 9,6 Mo de celle du fichier lancé seul, et faisait échouer des PR qui ne touchaient pas à la
   * messagerie ; la médiane de cinq tours (PR 640) rendait l'échec plus rare, sans l'exclure.
   *
   * Ici, aucun octet du processus n'est compté. Chaque objet par lequel passe le contenu du message
   * est suivi par une référence faible (`WeakRef`), qui ne le retient pas : après un passage forcé du
   * ramasse-miettes, un objet que plus rien ne tient a disparu, un objet tenu est encore là. La
   * réponse ne dépend que de ce que tient l'analyse : ni du moment où passe le ramasse-miettes, ni de
   * ce que font les autres fichiers, dont aucun objet n'est suivi. Sont suivis :
   * - chaque bloc de la source, donnée en flux, comme `download` d'imapflow la donne depuis #404 ;
   * - chaque morceau du contenu décodé d'une grosse pièce, tel que mailparser le rend (`data`), pour
   *   les seules pièces de l'analyseur à qui cette source est donnée (`pipeline` passe par `pipe`) ;
   * - chaque rassemblement (`Buffer.concat`) fait de ces blocs ou de ces morceaux : une pièce
   *   rassemblée, la source rassemblée. Ceux d'au moins une demi-pièce sont rendus un par un ; les
   *   plus petits, en un total : mailparser rassemble la source par blocs de 64 Kio, et tient les
   *   derniers jusqu'à la suite.
   *
   * Un objet suivi l'est avec la mémoire qu'il désigne, son `ArrayBuffer` (revue de la PR 989) : une
   * vue (`subarray`, `Buffer#slice`) ne tient pas l'objet `Buffer` d'où elle vient, mais elle tient sa
   * mémoire, et l'`ArrayBuffer` avec elle. Est tenu ce dont l'objet ou l'`ArrayBuffer` est encore là.
   * Une copie (`Uint8Array#slice`, `Buffer.from`) ou une chaîne décodée gardées à côté sont d'autres
   * objets, faits ailleurs que par `Buffer.concat` : ce suivi ne les voit pas. La mesure dans un
   * processus à part (le dernier test de ce `describe`) les voit.
   *
   * LE MOMENT DE LA MESURE. La source est donnée en entier SAUF la limite qui ferme le message :
   * l'analyse ne peut pas finir, elle attend la suite. Les grosses pièces sont alors toutes finies
   * (lâchées par `release`), et `fin.bin`, la dernière, est en cours. mailparser garde chaque pièce
   * passée jusqu'à la fin de l'analyse, et avec elle ce que le code y a attaché : c'est là qu'un code
   * qui garde tout le corps le tiendrait encore (le mutant de la PR 401). Puis la source finit, et
   * l'analyse avec elle.
   *
   * Les bornes des tests laissent une demi-pièce de marge : un morceau mort peut rester là si un
   * reste de la pile le désigne encore, le ramasse-miettes de JavaScriptCore lisant la pile sans
   * savoir ce qui y est une référence. Un code qui garde le corps en tient, lui, des pièces entières.
   *
   * Rend `vu`, ce qui est passé par les objets suivis avant la mesure, en octets ; `tenu`, ce qui en
   * est encore tenu à la mesure, la taille de chaque rassemblement d'au moins une demi-pièce encore
   * tenu et le total des plus petits ; `lu`, ce que la lecture rend une fois la source finie (rien
   * pour un témoin). Une analyse qui ne finit pas ses grosses pièces tant que la source n'est pas
   * finie, parce qu'elle l'attend ou la rassemble, échoue ; une lecture qui ne finit pas une fois sa
   * source finie aussi, avant le délai du test, pour que les remplacements soient toujours défaits.
   */
  async function tenuPendantLAnalyse(
    brut: Buffer,
    { grosses, taille }: { grosses: number; taille: number },
    lecture: number | undefined | typeof TEMOIN | typeof TEMOIN_QUI_GARDE,
  ) {
    // La limite qui ferme le message, et rien après elle.
    const finDuMessage = brut.lastIndexOf("\r\n--");
    if (!/^\r\n--\S+--(\r\n)?$/.test(brut.subarray(finDuMessage).toString()))
      throw new Error("le message ne finit pas par la limite qui le ferme");
    // Les octets comptés sont ceux de l'objet, pas de son `ArrayBuffer` : un petit objet pris dans la
    // réserve partagée de Node (`Buffer.poolSize`) ne compte pas pour toute la réserve.
    const suivre = (objet: Buffer): Suivi => ({
      objet: new WeakRef(objet),
      tampon: new WeakRef(objet.buffer),
      octets: objet.length,
    });
    const blocs: Suivi[] = [];
    const morceaux: Suivi[] = [];
    const rassemblements: Suivi[] = [];
    /** Les blocs et les morceaux suivis : un rassemblement qui en contient un est suivi. */
    const suivis = new WeakSet<object>();
    /** L'analyseur à qui la source est donnée : seules ses pièces sont suivies. */
    const analyseurs = new WeakSet<object>();
    let ouvertes = 0;
    let finies = 0;

    const source = new PassThrough();
    const pipe = source.pipe.bind(source);
    source.pipe = <T extends NodeJS.WritableStream>(
      destination: T,
      options?: { end?: boolean },
    ): T => {
      analyseurs.add(destination);
      return pipe(destination, options);
    };
    // Remplacés à la main, pas par `spyOn` : un espion garde les arguments et les valeurs rendues de
    // chaque appel (`mock.calls`, `mock.results`), donc chaque morceau rassemblé.
    const prototype = MailParser.prototype as {
      read: (...a: unknown[]) => unknown;
    };
    const lireReel = prototype.read;
    const lirePropre = Object.hasOwn(prototype, "read");
    prototype.read = function (this: object, ...args: unknown[]) {
      const donnee = lireReel.apply(this, args) as {
        type?: string;
        content?: NodeJS.ReadableStream;
        release?: (() => void) | null;
      } | null;
      if (analyseurs.has(this) && donnee?.type === "attachment") {
        const rang = ouvertes;
        ouvertes += 1;
        if (rang < grosses)
          donnee.content?.on("data", (morceau: Buffer) => {
            suivis.add(morceau);
            morceaux.push(suivre(morceau));
          });
        const liberer = donnee.release;
        if (liberer)
          donnee.release = () => {
            finies += 1;
            liberer();
          };
      }
      return donnee;
    };
    const concatReel = Buffer.concat;
    Buffer.concat = ((...args: Parameters<typeof Buffer.concat>) => {
      const rassemble = Reflect.apply(concatReel, Buffer, args) as Buffer;
      if (Array.from(args[0]).some((morceau) => suivis.has(morceau)))
        rassemblements.push(suivre(rassemble));
      return rassemble;
    }) as typeof Buffer.concat;

    let analyse:
      | Promise<Awaited<ReturnType<typeof lireSource>> | undefined>
      | undefined;
    try {
      analyse =
        lecture === TEMOIN || lecture === TEMOIN_QUI_GARDE
          ? analyseTemoin(source, lecture === TEMOIN_QUI_GARDE).then(
              () => undefined,
            )
          : lireSource(source, lecture);
      // Une analyse qui finit ou échoue avant la fin de sa source le dit tout de suite.
      let reglee = false;
      let erreur: unknown;
      analyse.then(
        () => {
          reglee = true;
        },
        (raison: unknown) => {
          reglee = true;
          erreur = raison;
        },
      );
      for (let debut = 0; debut < finDuMessage; debut += BLOC_DE_SOURCE) {
        // Une copie : un objet à lui, que seule l'analyse peut tenir.
        const bloc = Buffer.from(
          brut.subarray(debut, Math.min(finDuMessage, debut + BLOC_DE_SOURCE)),
        );
        suivis.add(bloc);
        blocs.push(suivre(bloc));
        source.write(bloc);
      }
      // Les grosses pièces finies, et toute la source donnée passée à l'analyseur.
      const limite = Date.now() + 20_000;
      while (
        finies < grosses ||
        source.writableLength > 0 ||
        source.readableLength > 0
      ) {
        if (reglee)
          throw (
            erreur ?? new Error("l'analyse a fini avant la fin de sa source")
          );
        if (Date.now() > limite)
          throw new Error(
            `${finies} pièce(s) finie(s) sur ${grosses}, toute la source donnée sauf sa fin : l'analyse attend la fin de la source pour avancer`,
          );
        await Bun.sleep(5);
      }
      // Un retour à la boucle d'événements avant la mesure : une référence faible tient sa cible
      // jusqu'à la fin du travail qui l'a créée.
      await Bun.sleep(10);
      Bun.gc(true);
      const tenus = (liste: Suivi[]) =>
        liste.filter(
          ({ objet, tampon }) =>
            objet.deref() !== undefined || tampon.deref() !== undefined,
        );
      const octets = (liste: Suivi[]) =>
        liste.reduce((total, suivi) => total + suivi.octets, 0);
      const rassemblees = tenus(rassemblements);
      const mesure = {
        vu: { source: octets(blocs), pieces: octets(morceaux) },
        tenu: {
          source: octets(tenus(blocs)),
          pieces: octets(tenus(morceaux)),
          rassemblees: rassemblees
            .map((suivi) => suivi.octets)
            .filter((longueur) => longueur >= taille / 2),
          petitsRassemblements: octets(
            rassemblees.filter((suivi) => suivi.octets < taille / 2),
          ),
        },
      };
      source.end(brut.subarray(finDuMessage));
      // Borné, et bien avant le délai du test : un test abandonné à son délai ne passe pas par le
      // `finally`, et laisserait `read` et `Buffer.concat` remplacés pour les tests d'après.
      let minuterie: ReturnType<typeof setTimeout> | undefined;
      try {
        const lu = await Promise.race([
          analyse,
          new Promise<never>((_, refuse) => {
            minuterie = setTimeout(
              () =>
                refuse(
                  new Error(
                    "la lecture n'a pas fini dans les 20 s qui ont suivi la fin de sa source",
                  ),
                ),
              20_000,
            );
          }),
        ]);
        return { ...mesure, lu };
      } finally {
        clearTimeout(minuterie);
      }
    } finally {
      if (lirePropre) prototype.read = lireReel;
      else Reflect.deleteProperty(prototype, "read");
      Buffer.concat = concatReel;
      // Un test en échec ne laisse pas d'analyse en attente de sa source.
      if (!source.writableEnded) source.destroy();
    }
  }

  describe("ce que tient la lecture au milieu de son analyse (#596)", () => {
    test("la liste ne retient pas le contenu d'une pièce pendant l'analyse : ce qui reste en mémoire à la fin de la pièce (revue de la PR 342)", async () => {
      // Le test d'avant voit qu'aucune pièce n'est rassemblée. Celui-ci voit qu'aucun morceau n'est
      // gardé en route : la pièce finie, l'analyse encore en cours, plus rien d'elle n'est tenu quand
      // seule la liste est demandée. La pièce demandée, elle, est tenue : la mesure voit ce que tient
      // le code vérifié.
      const taille = 4_000_000;
      const source = await messageAPiecesDe(taille);
      const liste = await tenuPendantLAnalyse(
        source,
        { grosses: 1, taille },
        undefined,
      );
      expect(liste.vu.pieces).toBe(taille);
      expect(liste.tenu.pieces).toBeLessThan(taille / 2);
      expect(liste.tenu.rassemblees).toEqual([]);
      expect(liste.tenu.petitsRassemblements).toBeLessThan(taille / 2);
      expect(liste.tenu.source).toBeLessThan(taille / 2);
      expect(liste.lu?.pieces.map((piece) => piece.octets)).toEqual([
        taille,
        TAILLE_DE_LA_FIN,
      ]);

      const gardee = await tenuPendantLAnalyse(
        source,
        { grosses: 1, taille },
        1,
      );
      expect(gardee.tenu.rassemblees).toEqual([taille]);
      expect(gardee.tenu.pieces).toBeLessThan(taille / 2);
      expect(gardee.tenu.petitsRassemblements).toBeLessThan(taille / 2);
      expect(gardee.tenu.source).toBeLessThan(taille / 2);
      expect(gardee.lu?.gardee?.octets).toBe(taille);
    }, 60_000);

    test("read_attachment ne retient que la pièce demandée pendant l'analyse : ni les autres, ni ses morceaux une fois rassemblés (#350)", async () => {
      // Trois pièces de 4 Mo, la première demandée. Les trois finies, il ne doit rester qu'elle,
      // rassemblée : une pièce, pas trois (toutes rassemblées, comme avant #350) ni aucune ; et aucun
      // morceau, ni des autres pièces (retenus sans être rassemblés), ni de la pièce gardée (retenus
      // après son rassemblement).
      const taille = 4_000_000;
      const source = await messageAPiecesDe(taille, 3);
      const lu = await tenuPendantLAnalyse(source, { grosses: 3, taille }, 1);
      expect(lu.vu.pieces).toBe(3 * taille);
      expect(lu.tenu.rassemblees).toEqual([taille]);
      expect(lu.tenu.pieces).toBeLessThan(taille / 2);
      expect(lu.tenu.petitsRassemblements).toBeLessThan(taille / 2);
      expect(lu.tenu.source).toBeLessThan(taille / 2);
      expect(lu.lu?.gardee?.nom).toBe("archive-1.bin");
      expect(lu.lu?.gardee?.octets).toBe(taille);
    }, 60_000);

    test("ni les autres pièces, en valeur absolue : la liste ne tient rien de plus que l'analyse témoin, read_attachment la pièce lue et une marge (#389)", async () => {
      // Le test d'avant voit une pièce gardée parmi trois. Ici, chaque lecture est comparée à ce qui
      // passe, pas à une autre lecture : un code qui garderait toutes les pièces dans la liste comme
      // dans la lecture d'une pièce (le mutant de la PR 401) tiendrait dix pièces sur dix.
      const taille = 1_000_000;
      const grosses = 10;
      const source = await messageAPiecesDe(taille, grosses);

      // Le piège est armé : ce que tient un code qui garde tout se voit en entier, chaque morceau,
      // chaque pièce rassemblée, chaque bloc de la source.
      const garde = await tenuPendantLAnalyse(
        source,
        { grosses, taille },
        TEMOIN_QUI_GARDE,
      );
      expect(garde.vu.pieces).toBe(grosses * taille);
      expect(garde.tenu.pieces).toBe(grosses * taille);
      expect(garde.tenu.rassemblees).toEqual(Array(grosses).fill(taille));
      expect(garde.tenu.source).toBe(garde.vu.source);

      // mailparser, de lui-même, n'en tient rien (le témoin), la liste non plus, et la lecture d'une
      // pièce ne tient qu'elle, rassemblée.
      const rienDePlusQue = (
        mesure: Awaited<ReturnType<typeof tenuPendantLAnalyse>>,
        rassemblees: number[],
      ) => {
        expect(mesure.vu.pieces).toBe(grosses * taille);
        expect(mesure.tenu.pieces).toBeLessThan(taille / 2);
        expect(mesure.tenu.source).toBeLessThan(taille / 2);
        expect(mesure.tenu.rassemblees).toEqual(rassemblees);
        expect(mesure.tenu.petitsRassemblements).toBeLessThan(taille / 2);
      };
      rienDePlusQue(
        await tenuPendantLAnalyse(source, { grosses, taille }, TEMOIN),
        [],
      );
      const liste = await tenuPendantLAnalyse(
        source,
        { grosses, taille },
        undefined,
      );
      rienDePlusQue(liste, []);
      expect(liste.lu?.pieces).toHaveLength(grosses + 1);
      const gardee = await tenuPendantLAnalyse(source, { grosses, taille }, 1);
      rienDePlusQue(gardee, [taille]);
      expect(gardee.lu?.gardee?.octets).toBe(taille);
    }, 60_000);

    test("ni copie ni chaîne gardée à côté, en mémoire du processus : mesurée dans un processus qui ne fait que l'analyse, la liste ne tient rien de plus que le témoin, read_attachment la pièce lue (#389, revue de la PR 989)", async () => {
      // Le suivi objet par objet ne voit pas une copie d'un morceau ni une chaîne qui en est décodée,
      // gardées à côté : ce sont d'autres objets. La mémoire hors du tas les voit, mais celle de ce
      // processus compte aussi ce que les autres fichiers de la part laissent en route. Chaque
      // analyse est donc mesurée seule, dans un processus à part qui ne fait qu'elle
      // (`support/memoire-lecture-messagerie.ts`), avec un environnement vide : rien de celui des
      // tests, ni base ni réglage.
      const mesurer = async (lecture: Lecture) => {
        const fils = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "support", "memoire-lecture-messagerie.ts"),
            lecture,
          ],
          {
            cwd: join(import.meta.dir, ".."),
            env: {},
            stdout: "pipe",
            stderr: "pipe",
            // Tué bien avant le délai du test : un fils qui ne rend rien fait échouer la mesure.
            timeout: 30_000,
          },
        );
        const [sortie, erreurs, code] = await Promise.all([
          new Response(fils.stdout).text(),
          new Response(fils.stderr).text(),
          fils.exited,
        ]);
        if (code !== 0)
          throw new Error(
            `la mesure « ${lecture} » a échoué (code ${code}, signal ${fils.signalCode}) : ${erreurs}`,
          );
        const mesure: unknown = JSON.parse(sortie);
        if (typeof mesure !== "number" || !Number.isFinite(mesure))
          throw new Error(
            `la mesure « ${lecture} » n'est pas un nombre d'octets : ${sortie}`,
          );
        return mesure;
      };
      const mesures = Object.fromEntries(
        await Promise.all(
          LECTURES.map(async (lecture) => [lecture, await mesurer(lecture)]),
        ),
      ) as Record<Lecture, number>;
      const auDelaDuTemoin = (lecture: Lecture) =>
        mesures[lecture] - mesures.témoin;
      const taille = TAILLE_MESUREE;
      // Le piège est armé : ce que garde le témoin qui garde tout, chaque morceau et chaque pièce
      // rassemblée, deux fois le corps du message, se voit.
      expect(auDelaDuTemoin("témoin qui garde tout")).toBeGreaterThan(
        PIECES_MESUREES * taille,
      );
      // La liste ne tient rien de plus que le témoin : moins d'une demi-pièce, sur dix.
      expect(auDelaDuTemoin("liste")).toBeLessThan(taille / 2);
      // La lecture d'une pièce tient cette pièce, et moins d'une demi-pièce de plus.
      expect(auDelaDuTemoin("pièce lue")).toBeGreaterThan(taille / 2);
      expect(auDelaDuTemoin("pièce lue")).toBeLessThan(taille + taille / 2);
    }, 60_000);
  });
});

describe("la file elle-même, sans messagerie (#317)", () => {
  test("une lecture qui échoue ne fait pas échouer la suivante de la même personne", async () => {
    const file = creerFileDeLectures({
      enMemeTemps: 1,
      enAttente: 16,
      parPersonne: 8,
    });
    let lacher = () => {};
    const tenue = new Promise<void>((resolve) => {
      lacher = resolve;
    });
    const premiere = file("p", async () => {
      await tenue;
      throw new Error("premiere");
    });
    const suivante = file("p", async () => 42);
    lacher();
    await expect(premiere).rejects.toThrow("premiere");
    expect(await suivante).toEqual({ lu: 42 });
  });

  test("l'attente est bornée : au-delà, « réessayez », sans attendre la lecture en cours, et rien n'est lu", async () => {
    const file = creerFileDeLectures({ enMemeTemps: 1, attenteMs: 50 });
    const a = tache("a");
    const enCours = file("a", a.lecture);
    const autre = tache("b");
    const autrePersonne = suivie(file("b", autre.lecture));
    const memePersonne = tache("a");
    const derriere = suivie(file("a", memePersonne.lecture));
    // Dans la file commune comme dans la voie de la personne : la réponse vient au délai, pas à la
    // fin de la lecture qui tient la place. Et elle dit où le délai est échu : dans la file commune,
    // le déploiement est occupé ; dans la voie, ce sont les lectures que la personne a demandées
    // avant celle-ci qui ne sont pas finies (revue de la PR 342, #350).
    expect(await avant(autrePersonne.promesse)).toEqual({
      occupee: "instance",
    });
    expect(await avant(derriere.promesse)).toEqual({ occupee: "voie" });
    // Ce que le collègue IA lit : ses propres lectures, pas le déploiement.
    const phrase = lectureOccupee({ occupee: "voie" }).text;
    expect(phrase).toContain(
      "lectures de messages que cette personne a demandées avant celle-ci",
    );
    expect(phrase).not.toContain("sur ce déploiement");
    a.lacher();
    expect(await enCours).toEqual({ lu: "a" });
    await LAISSER_VENIR();
    expect(autre.commencee).toBe(false);
    expect(memePersonne.commencee).toBe(false);
  });

  test("le délai échu dans la voie : la phrase vaut pour une comme pour sept lectures devant (#350)", async () => {
    // Trois lectures d'une même personne : la première lit, les deux autres attendent dans sa voie,
    // l'une derrière une lecture, l'autre derrière deux. Les deux reçoivent la même phrase.
    const file = creerFileDeLectures({ attenteMs: 50 });
    const a = tache("p");
    const enCours = file("p", a.lecture);
    const deuxieme = suivie(file("p", tache("p").lecture));
    const troisieme = suivie(file("p", tache("p").lecture));
    expect(await avant(deuxieme.promesse)).toEqual({ occupee: "voie" });
    expect(await avant(troisieme.promesse)).toEqual({ occupee: "voie" });
    a.lacher();
    expect(await enCours).toEqual({ lu: "p" });

    const phrase = lectureOccupee({ occupee: "voie" }).text;
    // Ni « la lecture précédente », au singulier, ni le seul nombre d'une voie pleine.
    expect(phrase).not.toContain("la lecture de message précédente");
    expect(phrase).toContain("une ou plusieurs lectures de messages");
    expect(phrase).toContain(`jusqu'à ${parPersonne - 1}, lues une à la fois`);
    expect(phrase).toContain(`${LIMITES_LECTURES.attenteMs / 1000} secondes`);
    expect(phrase).toContain("une fois celles-ci finies");
    expect(transientAnswer(lectureOccupee({ occupee: "voie" }))).toBe(false);
  });

  test("Stop, dans la file commune : la demande sort tout de suite, sa place passe à la suivante, et elle ne s'exécute jamais", async () => {
    const file = creerFileDeLectures({ enMemeTemps: 1, enAttente: 1 });
    const a = tache("a");
    const enCours = file("a", a.lecture);
    const stop = new AbortController();
    const annulee = tache("b");
    const attend = suivie(file("b", annulee.lecture, stop.signal));
    await LAISSER_VENIR();
    // La seule place d'attente est prise : une troisième personne est refusée.
    expect(await file("c", async () => "c")).toEqual({ occupee: "instance" });
    stop.abort();
    expect(await avant(attend.promesse)).toEqual({ annulee: true });
    // Sa place est rendue : la personne suivante entre en attente, au lieu d'être refusée.
    const suivante = tache("d");
    const entree = suivie(file("d", suivante.lecture));
    await LAISSER_VENIR();
    expect(entree.reglee).toBe(false);
    a.lacher();
    await enCours;
    suivante.lacher();
    expect(await entree.promesse).toEqual({ lu: "d" });
    expect(annulee.commencee).toBe(false);
  });

  test("Stop, dans la voie de la personne : la demande sort tout de suite, et la suivante attend toujours la première", async () => {
    const file = creerFileDeLectures({ parPersonne: 2 });
    const a = tache("p");
    const enCours = file("p", a.lecture);
    const stop = new AbortController();
    const annulee = tache("p");
    const attend = suivie(file("p", annulee.lecture, stop.signal));
    await LAISSER_VENIR();
    expect(await file("p", async () => "trop")).toEqual({
      occupee: "personne",
    });
    stop.abort();
    expect(await avant(attend.promesse)).toEqual({ annulee: true });
    // Sa place dans la voie est rendue, et une lecture à la fois reste la règle.
    const suivante = tache("p");
    const entree = suivie(file("p", suivante.lecture));
    await LAISSER_VENIR();
    expect(entree.reglee).toBe(false);
    expect(suivante.commencee).toBe(false);
    a.lacher();
    await enCours;
    await jusqua(() => suivante.commencee);
    suivante.lacher();
    expect(await entree.promesse).toEqual({ lu: "p" });
    expect(annulee.commencee).toBe(false);
  });

  test("aucun refus de la file ni de la borne n'est rejoué comme une panne passagère", () => {
    for (const occupee of [
      "personne",
      "instance",
      "voie",
      "connexions",
    ] as const) {
      const refus = lectureOccupee({ occupee });
      expect(refus.isError).toBe(true);
      expect(transientAnswer(refus)).toBe(false);
    }
  });

  test("un appel déjà annulé n'entre pas dans la file", async () => {
    const file = creerFileDeLectures();
    const lecture = tache("p");
    expect(await file("p", lecture.lecture, AbortSignal.abort())).toEqual({
      annulee: true,
    });
    expect(lecture.commencee).toBe(false);
  });

  test("une lecture commencée garde sa place jusqu'à sa fin, même annulée : la borne de mémoire tient", async () => {
    const file = creerFileDeLectures({ enMemeTemps: 1 });
    const stop = new AbortController();
    const a = tache("a");
    const enCours = suivie(file("a", a.lecture, stop.signal));
    await jusqua(() => a.commencee);
    const b = tache("b");
    const suivante = suivie(file("b", b.lecture));
    stop.abort();
    await LAISSER_VENIR();
    // La file ne la retire pas de sa place : c'est la lecture elle-même qui s'arrête (la messagerie
    // ferme sa connexion), et la place se rend à sa fin. Ici, elle ne s'arrête pas.
    expect(enCours.reglee).toBe(false);
    expect(b.commencee).toBe(false);
    a.lacher();
    expect(await enCours.promesse).toEqual({ lu: "a" });
    await jusqua(() => b.commencee);
    b.lacher();
    expect(await suivante.promesse).toEqual({ lu: "b" });
  });
});

describe("la borne des connexions des autres outils, sans messagerie (#317)", () => {
  test("deux à la fois par personne ; les autres attendent, et une autre personne ne les attend pas", async () => {
    const borne = creerBorneDeConnexions();
    const travaux = [tache("p"), tache("p"), tache("p")];
    const appels = travaux.map((travail) =>
      suivie(borne("p", travail.lecture)),
    );
    await LAISSER_VENIR();
    expect(travaux.map((travail) => travail.commencee)).toEqual([
      true,
      true,
      false,
    ]);
    const autre = tache("q");
    const autrePersonne = borne("q", autre.lecture);
    await jusqua(() => autre.commencee);
    autre.lacher();
    expect(await autrePersonne).toEqual({ fait: "q" });
    travaux[0]?.lacher();
    await jusqua(() => travaux[2]?.commencee === true);
    for (const travail of travaux) travail.lacher();
    for (const appel of appels)
      expect(await appel.promesse).toEqual({ fait: "p" });
  });

  test("une connexion commencée garde sa place jusqu'à la fin de son travail, même annulée (revue de la PR 342)", async () => {
    const borne = creerBorneDeConnexions({ aLaFois: 1 });
    const stop = new AbortController();
    const enCours = tache("p");
    const premiere = suivie(borne("p", enCours.lecture, stop.signal));
    await jusqua(() => enCours.commencee);
    const suivante = tache("p");
    const derriere = suivie(borne("p", suivante.lecture));
    stop.abort();
    await LAISSER_VENIR();
    // Une écriture coupée en route ne dirait plus si elle a eu lieu : la borne ne la retire pas.
    expect(premiere.reglee).toBe(false);
    expect(suivante.commencee).toBe(false);
    enCours.lacher();
    expect(await premiere.promesse).toEqual({ fait: "p" });
    await jusqua(() => suivante.commencee);
    suivante.lacher();
    expect(await derriere.promesse).toEqual({ fait: "p" });
  });

  test("l'attente est bornée, et Stop fait sortir tout de suite : rien n'est fait", async () => {
    const borne = creerBorneDeConnexions({ attenteMs: 50 });
    const tenues = [tache("p"), tache("p")];
    const appels = tenues.map((travail) => borne("p", travail.lecture));
    const echue = tache("p");
    expect(await avant(borne("p", echue.lecture))).toEqual({
      occupee: "connexions",
    });
    const sansDelai = creerBorneDeConnexions({ aLaFois: 1 });
    const tenue = tache("p");
    const enCours = sansDelai("p", tenue.lecture);
    const stop = new AbortController();
    const annulee = tache("p");
    const attend = sansDelai("p", annulee.lecture, stop.signal);
    stop.abort();
    expect(await avant(attend)).toEqual({ annulee: true });
    tenue.lacher();
    await enCours;
    for (const travail of tenues) travail.lacher();
    await Promise.all(appels);
    await LAISSER_VENIR();
    expect(echue.commencee).toBe(false);
    expect(annulee.commencee).toBe(false);
  });
});

describe("le message reçu en flux, par morceaux : la même analyse, la même numérotation (#404)", () => {
  /** Un texte ASCII de `octets` octets au moins, reconnaissable à son nom, en lignes CRLF. */
  const texteDe = (nom: string, octets: number) => {
    const ligne = `Ligne de la piece ${nom}.\r\n`;
    return ligne.repeat(Math.ceil(octets / ligne.length));
  };

  /** Un contenu binaire de `octets` octets, qui ne se répète pas d'une ligne de base64 à l'autre. */
  const binaireDe = (octets: number) => {
    const contenu = Buffer.alloc(octets);
    for (let rang = 0; rang < octets; rang++)
      contenu[rang] = (rang * 7919 + (rang >> 8)) & 0xff;
    return contenu;
  };

  /** Une pièce binaire qui fait passer le message au-delà de deux morceaux, devant la forme. */
  const VOLUME = 1_700_000;

  /**
   * Les deux formes de message où la PR 401 a vu `BODYSTRUCTURE` et mailparser diverger :
   *  - un message joint en pièce jointe (`message/rfc822`, disposition `attachment`), qui porte son
   *    propre texte et sa propre pièce : une seule pièce pour mailparser, plusieurs feuilles pour
   *    `BODYSTRUCTURE` ;
   *  - un texte qui porte un nom sans disposition (`text/plain; name="notes.txt"`) : aucune pièce
   *    pour mailparser, une pour qui lit les noms.
   * Chacune entre des pièces jointes : un texte avant, une pièce binaire de 1,7 Mo qui fait passer
   * le message en trois morceaux et met la forme dans un morceau qui n'est pas le premier, et un
   * texte après, dont le numéro est à garder.
   *
   * Leurs uid (7 et 9) ne sont pas leur rang dans le dossier (1 et 2) : une lecture qui demanderait
   * les morceaux par le rang ne les trouverait pas.
   */
  async function formesDivergentes() {
    const interne = await new MailComposer({
      from: "Carole Petit <carole@ministere.test>",
      to: "bob@ministere.test",
      subject: "Le message transféré",
      text: "Le texte du message transféré.",
      attachments: [
        {
          filename: "interne.txt",
          content: texteDe("interne", 20_000),
          contentType: "text/plain; charset=us-ascii",
        },
      ],
    })
      .compile()
      .build();
    const joint = await new MailComposer({
      from: "Bob Martin <bob@ministere.test>",
      to: IDENTIFIANT,
      subject: "Un message joint en pièce jointe",
      messageId: "<forme-joint@ministere.test>",
      text: "Le message de Carole, en pièce jointe.",
      attachments: [
        {
          filename: "avant.txt",
          content: texteDe("avant", 60_000),
          contentType: "text/plain; charset=us-ascii",
        },
        {
          filename: "volume.bin",
          content: binaireDe(VOLUME),
          contentType: "application/octet-stream",
        },
        {
          filename: "transfert.eml",
          content: interne,
          contentType: "message/rfc822",
          // nodemailer pose `inline` pour un message joint, la forme qui concorde ; celle-ci diverge.
          contentDisposition: "attachment",
        },
        {
          filename: "apres.txt",
          content: texteDe("apres", 60_000),
          contentType: "text/plain; charset=us-ascii",
        },
      ],
    })
      .compile()
      .build();
    const volume = (
      binaireDe(VOLUME)
        .toString("base64")
        .match(/.{1,76}/g) ?? []
    ).join("\r\n");
    const nomme = [
      "From: Bob Martin <bob@ministere.test>",
      `To: ${IDENTIFIANT}`,
      "Subject: Un texte nomme sans disposition",
      "Message-ID: <forme-nomme@ministere.test>",
      "Date: Sun, 6 Dec 2026 09:00:00 +0100",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="frontiere"',
      "",
      "--frontiere",
      "Content-Type: text/plain; charset=us-ascii",
      "",
      "Bonjour Alice, les notes suivent.",
      "--frontiere",
      "Content-Type: text/plain; charset=us-ascii",
      'Content-Disposition: attachment; filename="avant.txt"',
      "",
      texteDe("avant", 60_000),
      "--frontiere",
      "Content-Type: application/octet-stream",
      "Content-Transfer-Encoding: base64",
      'Content-Disposition: attachment; filename="volume.bin"',
      "",
      volume,
      "--frontiere",
      'Content-Type: text/plain; charset=us-ascii; name="notes.txt"',
      "",
      "Des notes qui portent un nom, sans disposition.",
      "--frontiere",
      "Content-Type: text/plain; charset=us-ascii",
      'Content-Disposition: attachment; filename="apres.txt"',
      "",
      texteDe("apres", 60_000),
      "--frontiere--",
      "",
    ].join("\r\n");
    return [
      {
        uid: 7,
        brut: joint.toString("binary"),
        // Le message joint est une pièce ; son texte et sa pièce n'en sont pas.
        pieces: ["avant.txt", "volume.bin", "transfert.eml", "apres.txt"],
        // Pour `BODYSTRUCTURE`, la troisième feuille nommée est la pièce du message joint.
        feuilles: ["avant.txt", "volume.bin", "interne.txt", "apres.txt"],
      },
      {
        uid: 9,
        brut: nomme,
        // Le texte nommé sans disposition n'est pas une pièce : « apres.txt » est la troisième.
        pieces: ["avant.txt", "volume.bin", "apres.txt"],
        // Pour qui lit les noms de `BODYSTRUCTURE`, il en est une, et « apres.txt » la quatrième.
        feuilles: ["avant.txt", "volume.bin", "notes.txt", "apres.txt"],
      },
    ];
  }

  let FORMES: Awaited<ReturnType<typeof formesDivergentes>> = [];
  let boite: Awaited<ReturnType<typeof demarrerMessagerieDeTest>> | undefined;
  beforeAll(async () => {
    FORMES = await formesDivergentes();
    boite = await demarrerMessagerieDeTest({
      dossiers: {
        Formes: {
          messages: FORMES.map(({ brut, uid }) => ({ raw: brut, uid })),
        },
      },
    });
  });
  afterAll(() => boite?.arreter());

  /** La messagerie de ces formes, démarrée avant les tests. */
  const laBoite = () => {
    if (!boite) throw new Error("la messagerie des formes n'est pas démarrée");
    return boite;
  };

  const appel = (
    personne: string,
    nom: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => {
    const lance = callTool(
      {
        url: "builtin://messagerie",
        actorId: personne,
        ...(signal ? { signal } : {}),
      },
      nom,
      { folder: "Formes", ...args },
      laBoite().environnement(),
    );
    lances.push(lance);
    return lance;
  };

  /** La ligne des pièces jointes, dans un `read_mail` comme dans les en-têtes de `lireSource`. */
  const lignePieces = (texte: string) =>
    texte.split("\n").find((ligne) => ligne.startsWith("Attachments ("));

  test("le piège est armé : la boîte rend ces messages tels quels, plus grands que deux morceaux, et leur uid n'est pas leur rang", async () => {
    const client = await laBoite().ouvrir();
    try {
      await client.mailboxOpen("Formes", { readOnly: true });
      for (const [rang, forme] of FORMES.entries()) {
        const lu = await client.fetchOne(
          String(forme.uid),
          { uid: true, source: true },
          { uid: true },
        );
        if (!lu) throw new Error(`uid ${forme.uid} absent`);
        expect(lu.seq).toBe(rang + 1);
        expect(lu.source?.toString("binary")).toBe(forme.brut);
        expect(forme.brut.length).toBeGreaterThan(2 * MORCEAU_IMAP);
        // Ce que déclare le serveur (`BODYSTRUCTURE`) ne numérote pas les pièces comme mailparser :
        // ses feuilles nommées ne sont pas la liste de `read_mail`.
        const structure = await client.fetchOne(
          String(forme.uid),
          { uid: true, bodyStructure: true },
          { uid: true },
        );
        type Noeud = {
          childNodes?: Noeud[];
          parameters?: Record<string, string>;
          dispositionParameters?: Record<string, string>;
        };
        const feuillesNommees = (noeud: Noeud | undefined): string[] =>
          !noeud
            ? []
            : noeud.childNodes?.length
              ? noeud.childNodes.flatMap(feuillesNommees)
              : [
                  noeud.dispositionParameters?.filename ??
                    noeud.parameters?.name,
                ].filter((nom): nom is string => typeof nom === "string");
        expect(
          feuillesNommees(
            structure ? (structure.bodyStructure as Noeud) : undefined,
          ),
        ).toEqual(forme.feuilles);
        expect(forme.feuilles).not.toEqual(forme.pieces);
      }
    } finally {
      await client.logout();
    }
  });

  test("read_mail numérote les pièces comme l'analyse de la source entière, et read_attachment lit sous chaque numéro la même pièce, aux mêmes octets", async () => {
    for (const forme of FORMES) {
      // L'analyse de la source entière, en un bloc : le chemin d'avant #404, dont la numérotation
      // est à garder. Elle-même suit mailparser, pas `BODYSTRUCTURE`.
      const source = Buffer.from(forme.brut, "binary");
      const entiere = await lireSource(source);
      expect(entiere.pieces.map((piece) => piece.nom)).toEqual(forme.pieces);

      demandesDeSource.length = 0;
      const lu = await appel("formes", "read_mail", { uid: forme.uid });
      expect(lu.isError).toBe(false);
      expect(lignePieces(lu.text)).toBe(
        lignePieces(entiere.entetes.join("\n")),
      );
      expect(lu.text).toContain(entiere.texte);
      // Reçu en morceaux, jamais en entier.
      expect(demandesDeSource.length).toBeGreaterThan(2);

      for (const rang of forme.pieces.keys()) {
        const attendue = (await lireSource(source, rang + 1)).gardee;
        if (!attendue) throw new Error(`pièce ${rang + 1} absente`);
        const piece = await appel("formes", "read_attachment", {
          uid: forme.uid,
          attachment: rang + 1,
        });
        expect(piece.identifiers?.attachment).toBe(attendue.nom);
        expect(piece.identifiers?.attachmentNumber).toBe(String(rang + 1));
        if (!attendue.type.startsWith("text/")) {
          // Ni texte ni PDF : refusée, sous son nom et son type.
          expect(piece.isError).toBe(true);
          expect(piece.text).toContain(
            `« ${attendue.nom} » : seules les pièces jointes PDF et texte sont lues, et celle-ci est de type ${attendue.type}.`,
          );
          continue;
        }
        expect(piece.isError).toBe(false);
        expect(piece.text).toContain(
          `attachment ${rang + 1} of ${forme.pieces.length}: ${attendue.nom} (${attendue.type}, ${attendue.octets} bytes)`,
        );
        expect(piece.text).toContain(
          attendue.contenu.toString("utf8").slice(0, 2_000),
        );
      }
    }
  });

  test("la source n'est jamais demandée entière : chaque demande porte un morceau, et la suivante reprend où la précédente s'arrête", async () => {
    for (const forme of FORMES) {
      demandesDeSource.length = 0;
      const lu = await appel("formes-morceaux", "read_mail", {
        uid: forme.uid,
      });
      expect(lu.isError).toBe(false);
      expect(demandesDeSource).toEqual(
        Array.from(
          { length: Math.floor(forme.brut.length / MORCEAU_IMAP) + 1 },
          (_, rang) => ({
            start: rang * MORCEAU_IMAP,
            maxLength: MORCEAU_IMAP,
          }),
        ),
      );
    }
  });

  test("Stop, entre deux morceaux : la connexion est fermée, l'analyse s'arrête au lieu d'attendre la suite, et la suivante de la personne passe", async () => {
    const [forme] = FORMES;
    if (!forme) throw new Error("aucune forme");
    fermerLaPorteDesSuites();
    const personne = "stop-en-flux";
    const stop = new AbortController();
    const enLecture = suivie(
      appel(personne, "read_mail", { uid: forme.uid }, stop.signal),
    );
    // Le premier morceau est passé à l'analyse ; le deuxième est tenu.
    await jusqua(() => suitesEnCours >= 1);
    const suivante = suivie(appel(personne, "read_mail", { uid: forme.uid }));
    await LAISSER_VENIR();
    expect(suivante.reglee).toBe(false);
    stop.abort();
    const lu = await avant(enLecture.promesse);
    expect(lu.isError).toBe(true);
    expect(lu.text).toContain(ANNULE);
    // Sa place est rendue : la suivante de la personne la prend, et la porte la tient à son tour.
    await jusqua(() => suitesEnCours >= 1);
    expect(suivante.reglee).toBe(false);
    ouvrirLesPortes();
    const apres = await avant(suivante.promesse);
    expect(apres.isError).toBe(false);
    expect(lignePieces(apres.text)).toContain("3. transfert.eml");
  });
});
