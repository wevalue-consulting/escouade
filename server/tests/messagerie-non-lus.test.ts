// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import path from "node:path";
import { ImapFlow } from "imapflow";
import { callTool, listTools } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import { loadTenantPackage } from "../src/tenant-package";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1610 : les non lus d'une période, par `search_mail`.
 *
 * Le paquet par défaut donne à l'Assistant général la proposition « Trier mes courriels de la
 * semaine » (« vos courriels non lus des sept derniers jours »), qui demande `search_mail` et
 * `read_mail`, et la méthode `trier-messagerie`, qui prend par défaut les non lus des sept derniers
 * jours. `search_mail` ne savait pas ce qui est lu : le collègue IA rangeait toute la semaine comme
 * non lue. Il filtre maintenant les non lus (`unread: true`, critère IMAP `UNSEEN`), avec les autres
 * critères.
 *
 * Ce qui est réel : le serveur IMAP (hoodiecrow, sur le bouclage) et ses drapeaux. Ce qui est
 * simulé : le coffre qui donne l'accès de la personne.
 */

const DOSSIER = "Tri";

function courriel(sujet: string, date: string): string {
  return [
    `From: Bob Martin <bob@${DOMAINE}>`,
    `To: ${IDENTIFIANT}`,
    `Subject: ${sujet}`,
    `Date: ${date}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    `Corps de « ${sujet} ».`,
  ].join("\r\n");
}

const LU_CETTE_SEMAINE = "Ordre du jour du comite de suivi";
const NON_LU_CETTE_SEMAINE = "Demande de pieces pour le dossier";
const NON_LU_ANCIEN = "Relance de novembre";

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});

const boite = await demarrerMessagerieDeTest({
  dossiers: {
    [DOSSIER]: {
      messages: [
        courriel(LU_CETTE_SEMAINE, "Thu, 10 Dec 2026 09:00:00 +0100"),
        courriel(NON_LU_CETTE_SEMAINE, "Fri, 11 Dec 2026 09:00:00 +0100"),
        courriel(NON_LU_ANCIEN, "Tue, 10 Nov 2026 09:00:00 +0100"),
      ],
    },
  },
});

beforeAll(async () => {
  // Le premier courriel est lu : la personne l'a ouvert dans sa messagerie.
  const client = await boite.ouvrir();
  try {
    await client.mailboxOpen(DOSSIER);
    await client.messageFlagsAdd("1", ["\\Seen"]);
  } finally {
    await client.logout();
  }
});

afterAll(async () => {
  acces.mockRestore();
  await boite.arreter();
});

const chercher = (args: Record<string, unknown>) =>
  callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    "search_mail",
    { folder: DOSSIER, ...args },
    boite.environnement(),
  );

/** Les sujets trouvés, dans l'ordre de la réponse. */
const sujets = (texte: string) =>
  [LU_CETTE_SEMAINE, NON_LU_CETTE_SEMAINE, NON_LU_ANCIEN].filter((sujet) =>
    texte.includes(sujet),
  );

/** Les drapeaux de chaque courriel du dossier, lus sans passer par le code vérifié. */
async function drapeaux(): Promise<Record<string, string[]>> {
  const client = await boite.ouvrir();
  try {
    await client.mailboxOpen(DOSSIER, { readOnly: true });
    const lus: Record<string, string[]> = {};
    for await (const message of client.fetch("1:*", {
      envelope: true,
      flags: true,
    }))
      lus[message.envelope?.subject ?? ""] = [...(message.flags ?? [])];
    return lus;
  } finally {
    await client.logout();
  }
}

describe("search_mail : les non lus (#1610)", () => {
  test("avec since : les seuls non lus de la période", async () => {
    const resultat = await chercher({ since: "2026-12-08", unread: true });
    expect(resultat.isError).toBeFalsy();
    expect(sujets(resultat.text)).toEqual([NON_LU_CETTE_SEMAINE]);
  });

  test("seul, unread suffit comme critère : tous les non lus du dossier", async () => {
    const resultat = await chercher({ unread: true });
    expect(resultat.isError).toBeFalsy();
    expect(sujets(resultat.text)).toEqual([
      NON_LU_CETTE_SEMAINE,
      NON_LU_ANCIEN,
    ]);
  });

  test("sans unread, ou à false : lus et non lus, comme avant", async () => {
    for (const args of [
      { since: "2026-12-08" },
      { since: "2026-12-08", unread: false },
    ]) {
      const resultat = await chercher(args);
      expect(resultat.isError).toBeFalsy();
      expect(sujets(resultat.text)).toEqual([
        LU_CETTE_SEMAINE,
        NON_LU_CETTE_SEMAINE,
      ]);
    }
  });

  test("unread à false ne compte pas comme un critère", async () => {
    await expect(chercher({ unread: false })).rejects.toThrow(
      "search_mail attend au moins un critère parmi query, sender, to, cc, since, before et unread.",
    );
  });

  test("autre chose qu'un booléen est refusé, avant toute connexion", async () => {
    const connexion = spyOn(ImapFlow.prototype, "connect");
    try {
      for (const unread of ["oui", "true", 1, null]) {
        const appel = chercher({ since: "2026-12-08", unread });
        await expect(appel).rejects.toBeInstanceOf(PluginRefusedError);
        await expect(appel).rejects.toThrow(
          "unread doit valoir true ou false.",
        );
      }
      expect(connexion).not.toHaveBeenCalled();
    } finally {
      connexion.mockRestore();
    }
  });

  test("chercher les non lus ne les marque pas lus", async () => {
    await chercher({ since: "2026-11-01", unread: true });
    const apres = await drapeaux();
    expect(apres[LU_CETTE_SEMAINE]).toContain("\\Seen");
    expect(apres[NON_LU_CETTE_SEMAINE]).not.toContain("\\Seen");
    expect(apres[NON_LU_ANCIEN]).not.toContain("\\Seen");
  });

  test("le schéma de l'outil déclare unread, un booléen", async () => {
    const outil = (await listTools()).find(
      (candidat) => candidat.name === "search_mail",
    );
    const proprietes = outil?.inputSchema.properties as Record<string, unknown>;
    expect(proprietes.unread).toMatchObject({ type: "boolean" });
    expect(outil?.description).toContain(
      "Give at least one of query, sender, to, cc, since, before or unread.",
    );
  });
});

describe("le paquet par défaut ne demande pas les non lus à un outil qui ne les filtre pas", () => {
  test("une proposition qui parle de non lus nomme un outil de la messagerie qui sait les filtrer", async () => {
    const paquet = await loadTenantPackage(
      path.resolve(import.meta.dir, "../../examples/service-public"),
    );
    const outils = await listTools();
    const filtreLesNonLus = (nom: string) => {
      const proprietes = (outils.find((outil) => outil.name === nom)
        ?.inputSchema.properties ?? {}) as Record<string, { type?: string }>;
      return ["unread", "unreadOnly"].some(
        (cle) => proprietes[cle]?.type === "boolean",
      );
    };
    const propositions = paquet.agents.flatMap((agent) =>
      (agent.starterSuggestions ?? [])
        .filter((proposition) => /non lus/i.test(proposition.message))
        .map((proposition) => ({ agent: agent.id, ...proposition })),
    );
    // « Trier mes courriels de la semaine », de l'Assistant général : sans elle, ce test ne vérifie rien.
    expect(
      propositions.map(({ agent, title }) => `${agent} : ${title}`),
    ).toEqual(["general-assistant : Trier mes courriels de la semaine"]);
    for (const proposition of propositions) {
      const messagerie = proposition.tools
        .filter((ref) => ref.startsWith("messagerie/"))
        .map((ref) => ref.slice("messagerie/".length));
      expect(messagerie.length).toBeGreaterThan(0);
      expect(messagerie.filter(filtreLesNonLus)).not.toEqual([]);
    }
  });
});
