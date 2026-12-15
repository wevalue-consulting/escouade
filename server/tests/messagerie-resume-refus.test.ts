// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { ImapFlow } from "imapflow";
import { callTool } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import {
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1589 : une recherche refusée par le serveur ne fait pas dire à `summarize_mail` que le dossier
 * est vide. imapflow rend `false` quand le serveur répond NO ou BAD à SEARCH ; le résumé lisait ce
 * `false` comme une liste vide, et le collègue IA disait à la personne que sa boîte était vide alors
 * qu'elle n'avait pas été lue.
 *
 * Ce qui est réel : `callTool` de la messagerie, IMAP (hoodiecrow) sur le bouclage. Ce qui est
 * simulé : le coffre (l'accès de la boîte de test), et le refus du serveur, posé sur
 * `ImapFlow.prototype.search`, qui garde les options que le code lui passe.
 */

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});

const boite = await demarrerMessagerieDeTest();

const searchReel = ImapFlow.prototype.search;
/** Les options de chaque recherche, telles que le code les passe. */
const options: unknown[] = [];
let refuser = false;
const espion = spyOn(ImapFlow.prototype, "search").mockImplementation(
  async function (this: ImapFlow, ...args: Parameters<ImapFlow["search"]>) {
    options.push(args[1]);
    if (refuser) return false;
    return searchReel.apply(this, args);
  } as ImapFlow["search"],
);

afterEach(() => {
  refuser = false;
  options.length = 0;
});

afterAll(async () => {
  espion.mockRestore();
  acces.mockRestore();
  await boite.arreter();
});

const resumer = (args: Record<string, unknown> = { folder: "INBOX" }) =>
  callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    "summarize_mail",
    args,
    boite.environnement(),
  );

describe("summarize_mail, quand le serveur refuse la recherche (#1589)", () => {
  test("le témoin : sans refus, le résumé lit les messages de la boîte", async () => {
    const resultat = await resumer();
    expect(resultat.isError).toBe(false);
    expect(resultat.text).toContain("newest messages of INBOX");
    expect(resultat.text).not.toContain("nothing to summarise");
  });

  test("un refus rend une erreur qui dit que rien n'a été lu, jamais « aucun message »", async () => {
    refuser = true;
    for (const args of [
      { folder: "INBOX" },
      { folder: "INBOX", unreadOnly: true },
    ]) {
      const resultat = await resumer(args);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toContain(
        "Le serveur de messagerie a refusé la recherche : aucun message n'a été lu.",
      );
      expect(resultat.text).not.toContain("nothing to summarise");
      expect(resultat.text).not.toContain("No ");
    }
  });

  test("la recherche passe `strict` : une réponse incomplète échoue au lieu d'une liste courte", async () => {
    const resultat = await resumer();
    expect(resultat.isError).toBe(false);
    expect(options).toEqual([{ uid: true, strict: true }]);
  });
});
