// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { callTool } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1588 : un courriel en plusieurs parties dont le corps n'existe qu'en HTML se lit avec son texte.
 *
 * mailparser ne tire le texte d'un HTML que si le HTML est tout le message, ou s'il voisine avec un
 * texte. Un corps HTML à côté d'une pièce jointe, d'une image en ligne (le logo d'une signature), ou
 * une `multipart/alternative` sans partie texte arrivaient au modèle en « (no text) », et
 * `summarize_mail` les présentait comme vides.
 *
 * Ce qui est réel : IMAP (hoodiecrow, la messagerie de test), `read_mail` et `summarize_mail` par
 * `callTool`. Ce qui est simulé : le coffre.
 */

const DOSSIER = "Html";
const FRONTIERE = "frontiere-1588";

/** Un message brut, en octets d'un caractère chacun : hoodiecrow le garde tel quel. */
function brut(entetes: Record<string, string>, parties: string[]): string {
  const lignes = Object.entries(entetes).map(
    ([nom, valeur]) => `${nom}: ${valeur}`,
  );
  return Buffer.from(
    [
      ...lignes,
      "MIME-Version: 1.0",
      "",
      ...parties.flatMap((partie) => [`--${FRONTIERE}`, partie]),
      `--${FRONTIERE}--`,
      "",
    ].join("\r\n"),
    "utf8",
  ).toString("binary");
}

const entetes = (sujet: string, type: string, jour: number) => ({
  From: `Bob Martin <bob@${DOMAINE}>`,
  To: IDENTIFIANT,
  Subject: sujet,
  "Message-ID": `<html-${jour}@${DOMAINE}>`,
  Date: `Mon, ${jour} Dec 2026 10:00:00 +0100`,
  "Content-Type": `${type}; boundary="${FRONTIERE}"`,
});

const html = (corps: string, charset = "utf-8") =>
  `Content-Type: text/html; charset=${charset}\r\n\r\n${corps}`;

/** Dans l'ordre des uid : 1 à 5. */
const MESSAGES = [
  // 1. Un corps HTML et une pièce jointe, sans partie texte.
  brut(entetes("Ordre du jour du comité", "multipart/mixed", 7), [
    html(
      "<html><body><p>Bonjour Alice,</p><p>Voici <b>l&#39;ordre du jour</b> du comit&eacute; de jeudi.</p></body></html>",
    ),
    [
      "Content-Type: application/pdf; name=ordre-du-jour.pdf",
      "Content-Disposition: attachment; filename=ordre-du-jour.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      "JVBERi0xLjQK",
    ].join("\r\n"),
  ]),
  // 2. Un corps HTML et le logo de la signature, en ligne.
  brut(entetes("Relevé de décisions", "multipart/related", 8), [
    html(
      '<p>Les d&eacute;cisions de la r&eacute;union sont valid&eacute;es.</p><p><img src="cid:logo"> Service des achats</p>',
    ),
    [
      "Content-Type: image/png",
      "Content-ID: <logo>",
      "Content-Transfer-Encoding: base64",
      "",
      "iVBORw0KGgo=",
    ].join("\r\n"),
  ]),
  // 3. Une `multipart/alternative` qui ne porte que sa partie HTML, en ISO-8859-1.
  brut(entetes("Date de la prochaine réunion", "multipart/alternative", 9), [
    `Content-Type: text/html; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>La prochaine r=E9union aura lieu le 12 janvier.</p>`,
  ]),
  // 4. Un HTML trop imbriqué pour être converti : il est dit tel, jamais « sans texte ».
  brut(entetes("Lettre d'information", "multipart/mixed", 10), [
    html(`${"<div>".repeat(1_200)}Contenu profond${"</div>".repeat(1_200)}`),
  ]),
  // 5. Un texte et un HTML : le texte reste lu, comme avant.
  brut(entetes("Compte rendu", "multipart/alternative", 11), [
    "Content-Type: text/plain; charset=utf-8\r\n\r\nLe texte du compte rendu.",
    html("<p>Le HTML du compte rendu.</p>"),
  ]),
];

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});

const boite = await demarrerMessagerieDeTest({
  dossiers: { [DOSSIER]: { messages: MESSAGES } },
});

afterAll(async () => {
  acces.mockRestore();
  await boite.arreter();
});

const appel = (outil: string, args: Record<string, unknown>) =>
  callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    outil,
    args,
    boite.environnement(),
  );

/** Le corps rendu par `read_mail` : ce qui suit la première ligne vide. */
async function corps(uid: number): Promise<string> {
  const lu = await appel("read_mail", { folder: DOSSIER, uid });
  expect(lu.isError).toBe(false);
  return lu.text.slice(lu.text.indexOf("\n\n") + 2);
}

describe("read_mail : le corps HTML seul d'un message en plusieurs parties", () => {
  test("à côté d'une pièce jointe (multipart/mixed) : son texte, et la pièce listée", async () => {
    const lu = await appel("read_mail", { folder: DOSSIER, uid: 1 });
    expect(lu.text).toContain("1. ordre-du-jour.pdf (application/pdf");
    expect(await corps(1)).toBe(
      "Bonjour Alice,\n\nVoici l'ordre du jour du comité de jeudi.",
    );
  });

  test("à côté d'une image en ligne (multipart/related) : son texte", async () => {
    expect(await corps(2)).toBe(
      "Les décisions de la réunion sont validées.\n\n[cid:logo] Service des achats",
    );
  });

  test("seul dans une multipart/alternative, en ISO-8859-1 : son texte, décodé", async () => {
    expect(await corps(3)).toBe(
      "La prochaine réunion aura lieu le 12 janvier.",
    );
  });

  test("un HTML qui ne se convertit pas est dit tel, jamais « (no text) »", async () => {
    expect(await corps(4)).toBe(
      "(the message has only an HTML body, which could not be converted to text)",
    );
  });

  test("un texte à côté du HTML reste le texte lu", async () => {
    expect(await corps(5)).toBe("Le texte du compte rendu.");
  });
});

test("summarize_mail : le début du texte d'un corps HTML seul, pas « (no text) »", async () => {
  const resume = await appel("summarize_mail", { folder: DOSSIER });
  expect(resume.isError).toBe(false);
  const blocs = resume.text.split("\n### ").slice(1);
  expect(blocs).toHaveLength(5);
  const fin = (uid: number) => {
    const bloc = blocs.find((texte) => texte.startsWith(`uid ${uid}\n`)) ?? "";
    return bloc.slice(bloc.indexOf("\n\n") + 2).trim();
  };
  expect(fin(1)).toBe(
    "Bonjour Alice,\n\nVoici l'ordre du jour du comité de jeudi.",
  );
  expect(fin(2)).toBe(
    "Les décisions de la réunion sont validées.\n\n[cid:logo] Service des achats",
  );
  expect(fin(3)).toBe("La prochaine réunion aura lieu le 12 janvier.");
  expect(fin(4)).toBe(
    "(the message has only an HTML body, which could not be converted to text)",
  );
  expect(resume.text).not.toContain("(no text)");
});
