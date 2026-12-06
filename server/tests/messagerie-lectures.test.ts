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
import { ImapFlow } from "imapflow";
import { encryptSecret } from "../src/credentials";
import { callTool } from "../src/plugins/messagerie";
import { installerCoffreMessagerie } from "../src/plugins/messagerie-coffre";
import { LIMITES_LECTURES } from "../src/plugins/messagerie-lectures";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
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
 * (`fetchOne` avec `source`), qui tient les lectures en cours le temps de les compter.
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

const fetchOneReel = ImapFlow.prototype.fetchOne;
let espion: { mockRestore: () => void } | undefined;

beforeAll(async () => {
  // Posé ici, et retiré dans `afterAll` : les autres fichiers de la même suite lisent le vrai.
  espion = spyOn(ImapFlow.prototype, "fetchOne").mockImplementation(
    async function (this: ImapFlow, ...args: Parameters<ImapFlow["fetchOne"]>) {
      const demande = args[1] as { source?: unknown } | undefined;
      if (!demande?.source) return fetchOneReel.apply(this, args);
      enCours += 1;
      auPlus = Math.max(auPlus, enCours);
      try {
        await porte;
        return await fetchOneReel.apply(this, args);
      } finally {
        enCours -= 1;
      }
    } as ImapFlow["fetchOne"],
  );
  const chiffre = async (motDePasse: string) =>
    encryptSecret(
      CLE,
      JSON.stringify({
        identifiant: IDENTIFIANT,
        motDePasse,
        adresse: IDENTIFIANT,
      }),
    );
  const bon = await chiffre(MOT_DE_PASSE);
  const faux = await chiffre("pas-le-bon-mot-de-passe");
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
});

afterAll(async () => {
  ouvrirLesPortes();
  espion?.mockRestore();
  installerCoffreMessagerie(null);
  await messagerie.arreter();
});

const outil = (
  personne: string,
  nom: string,
  args: Record<string, unknown> = { uid: 1 },
) => {
  const appel = callTool(
    { url: "builtin://messagerie", actorId: personne },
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

const OCCUPEE_INSTANCE = "trop de messages étaient en cours de lecture";
const OCCUPEE_PERSONNE = "lectures de messages de cette personne";

describe("les lectures de messages entiers, bornées (#299)", () => {
  test("les limites de production : quatre à la fois, seize en attente, huit par personne", () => {
    expect(enMemeTemps).toBe(4);
    expect(enAttente).toBe(16);
    expect(parPersonne).toBe(8);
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
