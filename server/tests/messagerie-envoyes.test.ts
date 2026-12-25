// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import {
  callTool,
  type Dossier,
  dossierEnvoyes,
} from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import { configurationMessagerie } from "../src/plugins/messagerie-config";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1402 : après un envoi accepté, sa copie dans le dossier des messages envoyés de la personne.
 * OX App Suite (la Messagerie de La Suite de l'État), Dovecot, BlueMind, Zimbra et Exchange sur site
 * ne gardent pas eux-mêmes ce qu'on leur soumet en SMTP : sans cette copie, le compte rendu envoyé
 * depuis Escouade n'apparaissait pas dans les envoyés de l'agent.
 *
 * Le connecteur est appelé directement : la carte de validation, que `send_mail` passe toujours, est
 * prouvée dans `messagerie.integration.test.ts`. Ce qui est simulé : le coffre (l'accès de la boîte
 * de test). Ce qui est réel : IMAP (hoodiecrow) et SMTP (smtp-server), sur le bouclage.
 */

const BOB = `bob@${DOMAINE}`;
const REFUSEE = `inconnu@${DOMAINE}`;
const COUPURE = `coupure@${DOMAINE}`;
const ENVOI = {
  to: [BOB],
  subject: "Compte rendu du comité de mardi",
  body: "Bonjour Bob, voici le compte rendu du comité. Alice",
};

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});
afterAll(() => acces.mockRestore());

type Boite = Awaited<ReturnType<typeof demarrerMessagerieDeTest>>;

async function avecBoite(
  options: Parameters<typeof demarrerMessagerieDeTest>[0],
  travail: (boite: Boite) => Promise<void>,
): Promise<void> {
  const boite = await demarrerMessagerieDeTest({
    refusSmtp: new Set([REFUSEE]),
    coupureApresDonnees: COUPURE,
    ...options,
  });
  try {
    await travail(boite);
  } finally {
    await boite.arreter();
  }
}

const envoyer = (
  boite: Boite,
  args: Record<string, unknown> = ENVOI,
  environnement: Record<string, string> = {},
) =>
  callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    "send_mail",
    args,
    { ...boite.environnement(), ...environnement },
  );

/** Les messages d'un dossier, lus par le client du test, sans passer par le code vérifié. */
async function messagesDe(
  boite: Boite,
  dossier: string,
): Promise<{ source: string; flags: string[] }[]> {
  const client = await boite.ouvrir();
  try {
    const ouvert = await client.mailboxOpen(dossier, { readOnly: true });
    if (!ouvert.exists) return [];
    const lus: { source: string; flags: string[] }[] = [];
    for await (const message of client.fetch("1:*", {
      source: true,
      flags: true,
    }))
      lus.push({
        source: message.source?.toString("utf8") ?? "",
        flags: [...(message.flags ?? [])],
      });
    return lus;
  } finally {
    await client.logout();
  }
}

const messageIdDe = async (brut: string) =>
  (await simpleParser(brut)).messageId;

describe("après un envoi accepté, sa copie dans les envoyés", () => {
  test("le dossier déclaré \\Sent reçoit les octets partis, une fois, marqués lus", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const resultat = await envoyer(boite);
      expect(resultat.isError).toBe(false);
      expect(boite.recus).toHaveLength(1);
      const [recu] = boite.recus;
      const [copie, ...autres] = await messagesDe(boite, "Sent");
      expect(autres).toEqual([]);
      if (!copie || !recu) throw new Error("copie et envoi attendus");
      // Exactement ce que le serveur SMTP a reçu : en-têtes, Message-ID et texte.
      expect(copie.source.trimEnd()).toBe(recu.brut.trimEnd());
      expect(copie.flags).toContain("\\Seen");
      const messageId = await messageIdDe(recu.brut);
      expect(messageId).toMatch(/^<.+@ministere\.test>$/);
      expect(resultat.text).toContain("Delivery is not confirmed.");
      expect(resultat.text).toContain("A copy is saved in Sent");
      expect(resultat.identifiers).toMatchObject({
        messageId,
        recipients: [BOB],
        smtpOutcome: "accepted",
        sentCopy: "saved",
        sentFolder: "Sent",
      });
    });
  });

  test("sans dossier déclaré, le premier niveau nommé « Envoyés »", async () => {
    await avecBoite(
      { envoyes: { nom: "Envoyés", marque: false } },
      async (boite) => {
        const resultat = await envoyer(boite);
        expect(resultat.identifiers).toMatchObject({
          sentCopy: "saved",
          sentFolder: "Envoyés",
        });
        expect(await messagesDe(boite, "Envoyés")).toHaveLength(1);
      },
    );
  });

  test("une acceptation partielle a sa copie, avec tous les destinataires de la carte", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const resultat = await envoyer(boite, { ...ENVOI, cc: [REFUSEE] });
      expect(resultat.identifiers).toMatchObject({
        smtpOutcome: "partial",
        sentCopy: "saved",
      });
      const [copie] = await messagesDe(boite, "Sent");
      const lue = await simpleParser(copie?.source ?? "");
      expect(lue.cc && !Array.isArray(lue.cc) ? lue.cc.text : "").toBe(REFUSEE);
    });
  });

  test("une messagerie qui garde déjà la copie n'en reçoit pas une seconde", async () => {
    await avecBoite({ envoyes: { copieParLeServeur: true } }, async (boite) => {
      const resultat = await envoyer(boite);
      expect(resultat.isError).toBe(false);
      expect(resultat.text).toContain("no second copy");
      expect(resultat.identifiers).toMatchObject({
        sentCopy: "present",
        sentFolder: "Sent",
      });
      expect(await messagesDe(boite, "Sent")).toHaveLength(1);
    });
  });
});

describe("pas de copie, et l'envoi accepté reste accepté", () => {
  test("une boîte sans dossier des envoyés : l'envoi le dit", async () => {
    await avecBoite({}, async (boite) => {
      const resultat = await envoyer(boite);
      expect(resultat.isError).toBe(false);
      expect(boite.recus).toHaveLength(1);
      expect(resultat.text).toContain("no Sent folder");
      expect(resultat.identifiers).toMatchObject({
        smtpOutcome: "accepted",
        sentCopy: "no_folder",
      });
      expect(resultat.identifiers).not.toHaveProperty("sentFolder");
    });
  });

  test("MESSAGERIE_COPIE_ENVOYES=non : aucune connexion IMAP après l'envoi", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const avant = boite.authentificationsImap();
      const resultat = await envoyer(boite, ENVOI, {
        MESSAGERIE_COPIE_ENVOYES: "non",
      });
      expect(resultat.isError).toBe(false);
      expect(boite.recus).toHaveLength(1);
      expect(boite.authentificationsImap()).toBe(avant);
      expect(resultat.identifiers).toMatchObject({ sentCopy: "off" });
      expect(await messagesDe(boite, "Sent")).toEqual([]);
    });
  });

  test("un dépôt que la messagerie ne confirme pas : « ne le renvoyez pas »", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const ajout = spyOn(ImapFlow.prototype, "append").mockResolvedValue(
        false,
      );
      try {
        const resultat = await envoyer(boite);
        expect(resultat.isError).toBe(false);
        expect(ajout).toHaveBeenCalledTimes(1);
        expect(resultat.text).toContain("do not send it again");
        expect(resultat.identifiers).toMatchObject({
          smtpOutcome: "accepted",
          sentCopy: "failed",
        });
      } finally {
        ajout.mockRestore();
      }
      expect(boite.recus).toHaveLength(1);
    });
  });
});

describe("jamais dans une boîte d'envoi ni dans la corbeille, même déclarée \\Sent", () => {
  for (const nom of ["Outbox", "Corbeille"])
    test(`« ${nom} » déclaré \\Sent : aucune copie, aucun dépôt`, async () => {
      // Une boîte d'envoi (Courier-IMAP et son OUTBOX) enverrait de nouveau, sans carte, ce qu'on y
      // dépose ; la corbeille reviendrait à supprimer. La règle de `move_mail`.
      await avecBoite({ envoyes: { nom } }, async (boite) => {
        const ajout = spyOn(ImapFlow.prototype, "append");
        try {
          const resultat = await envoyer(boite);
          expect(resultat.isError).toBe(false);
          expect(boite.recus).toHaveLength(1);
          expect(ajout).not.toHaveBeenCalled();
          expect(resultat.identifiers).toMatchObject({
            sentCopy: "no_folder",
          });
        } finally {
          ajout.mockRestore();
        }
        expect(await messagesDe(boite, nom)).toEqual([]);
      });
    });
});

describe("un envoi qui n'est pas accepté n'a pas de copie", () => {
  test("toutes les adresses refusées : rien dans les envoyés", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const resultat = await envoyer(boite, { ...ENVOI, to: [REFUSEE] });
      expect(resultat.isError).toBe(true);
      expect(resultat.identifiers).toEqual({ smtpOutcome: "rejected" });
      expect(await messagesDe(boite, "Sent")).toEqual([]);
    });
  });

  test("une coupure après DATA : incertain, rien dans les envoyés, et le Message-ID reste au registre", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const resultat = await envoyer(boite, { ...ENVOI, to: [COUPURE] });
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toContain("peut-être");
      // #2222 : arrivé, et pourtant sans copie : le collègue IA l'apprend, et qui peut le dire.
      expect(resultat.text).toContain(
        "son absence ne prouve pas que rien n'est parti",
      );
      expect(resultat.text).toContain("demandé à un destinataire");
      expect(boite.recus).toHaveLength(1);
      const [recu] = boite.recus;
      const messageId = await messageIdDe(recu?.brut ?? "");
      if (!messageId) throw new Error("Message-ID attendu dans l'envoi reçu");
      expect(resultat.identifiers).toEqual({
        smtpOutcome: "uncertain",
        messageId,
      });
      expect(await messagesDe(boite, "Sent")).toEqual([]);
    });
  });
});

describe("le dossier où l'envoi dépose sa copie (règle stricte, comme les brouillons)", () => {
  const dossier = (path: string, attributs: string[] = []): Dossier => ({
    path,
    role: null,
    attributs,
    separateur: "/",
  });

  test("le dossier que le serveur déclare \\Sent passe avant tout nom", () => {
    expect(
      dossierEnvoyes([
        dossier("Sent"),
        dossier("Partagé/Copies", ["\\HasNoChildren", "\\Sent"]),
      ]),
    ).toBe("Partagé/Copies");
  });

  test("le repli par le nom : exact, au premier niveau de l'espace personnel", () => {
    expect(dossierEnvoyes([dossier("Archives"), dossier("Sent Items")])).toBe(
      "Sent Items",
    );
    expect(dossierEnvoyes([dossier("Éléments envoyés")])).toBe(
      "Éléments envoyés",
    );
    expect(dossierEnvoyes([dossier("INBOX.Sent")], "INBOX.")).toBe(
      "INBOX.Sent",
    );
    // Rangé sous un autre, ou suivi d'un caractère invisible : jamais.
    expect(dossierEnvoyes([dossier("Partagé/Sent")])).toBeNull();
    expect(dossierEnvoyes([dossier("Envoyés ")])).toBeNull();
    expect(dossierEnvoyes([dossier("sent")])).toBeNull();
  });
});

describe("MESSAGERIE_COPIE_ENVOYES", () => {
  const POSEE = {
    MESSAGERIE_IMAP_URL: "imaps://imap.ministere.example",
    MESSAGERIE_SMTP_URL: "smtps://smtp.ministere.example",
    MESSAGERIE_DOMAINES: "ministere.example",
  };
  const lue = (valeur?: string) =>
    configurationMessagerie(
      valeur === undefined
        ? POSEE
        : { ...POSEE, MESSAGERIE_COPIE_ENVOYES: valeur },
      new Set(),
    );

  test("absente ou « oui » : la copie est déposée ; « non » la coupe", () => {
    for (const valeur of [undefined, "", "oui", " OUI "]) {
      const lu = lue(valeur);
      expect(lu.ok && lu.configuration.copieEnvoyes).toBe(true);
    }
    const coupee = lue("Non");
    expect(coupee.ok && coupee.configuration.copieEnvoyes).toBe(false);
  });

  test("une autre valeur ferme la messagerie, en nommant la variable", () => {
    for (const valeur of ["false", "peut-être", "0"])
      expect(lue(valeur)).toEqual({
        ok: false,
        cause: "MESSAGERIE_COPIE_ENVOYES vaut oui ou non.",
      });
  });
});
