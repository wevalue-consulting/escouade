// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1731) : un 429 de Docs ou de Fichiers dit au collègue IA combien attendre.
 *
 * Docs et Fichiers (Django REST Framework) limitent les requêtes par un 429, et disent dans
 * `Retry-After` combien attendre, en secondes. Avant, le refus disait seulement « Try again in a
 * moment » : le collègue IA ne savait pas combien attendre, et pouvait réessayer aussitôt. Le délai
 * est lu par `delaiAnnonce` (#1726), comme pour Microsoft 365 et les données ouvertes.
 *
 * Le faux Docs répond le `Throttled` de DRF ; le faux Fichiers, le corps que choisit le test. Chacun
 * met l'en-tête que le test choisit.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  callTool as appelerDocs,
  creationPeutEtreFaite,
} from "../src/plugins/lasuite-docs";
import { callTool as appelerFichiers } from "../src/plugins/lasuite-drive";
import { reportedFailureForTheTrail } from "../src/plugins/plugin-store/model";
import { transientAnswer } from "../src/plugins/transient";
import { startFakeLaSuite } from "./support/fake-lasuite";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

const NOTE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

const docs = startFakeLaSuite({
  documents: [
    {
      id: NOTE,
      title: "Note de cadrage",
      content: "# Cadrage\n\nTexte.",
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const fichiers = startFakeLaSuiteDrive({
  items: [
    {
      id: NOTE,
      title: "notes.md",
      type: "file",
      mimetype: "text/markdown",
      content: "# Notes",
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const ENV_DOCS = docs.environment();
const ENV_FICHIERS = fichiers.environment();

afterAll(() => {
  docs.stop();
  fichiers.stop();
});

/** Les valeurs de `Retry-After` qui ne se lisent pas : la phrase dit environ une minute. */
const ILLISIBLES = [null, "", "  ", "abc", "-5", "1.5", "0x10", "<b>30</b>"];

/** Une lecture et l'écriture de chaque service : toutes passent par la même requête. */
const OUTILS_DOCS = [
  ["list_recent_documents", {}],
  ["read_document", { documentId: NOTE }],
  ["create_document", { title: "Compte rendu", content: "# CR\n\nTexte." }],
] as const;
/** Le dépôt refusé à sa première étape ajoute que rien n'a été déposé. */
const OUTILS_FICHIERS = [
  ["list_files", {}, ""],
  ["read_file", { fileId: NOTE }, ""],
  [
    "upload_file",
    { filename: "cr.md", content: "# CR" },
    " Nothing was uploaded.",
  ],
] as const;

describe("#1731. Un 429 de Docs dit combien attendre", () => {
  const REFUS = "Docs is limiting requests right now (429).";
  const apres = (secondes: number) =>
    `${REFUS} Wait ${secondes} s before trying again; nothing was retried.`;
  const SANS_DELAI = `${REFUS} Wait about a minute before trying again; nothing was retried.`;

  const appeler = async (
    retryAfter: string | null,
    outil: string,
    args: Record<string, unknown>,
  ) => {
    docs.throttleEverything({ retryAfter });
    try {
      return await appelerDocs(
        { url: docs.docsApiUrl, token: docs.issueAccessToken("alice") },
        outil,
        { ...args },
        ENV_DOCS,
      );
    } finally {
      docs.throttleEverything(null);
    }
  };

  test("un délai en secondes : le refus le dit, pour une lecture comme pour une création", async () => {
    for (const [outil, args] of OUTILS_DOCS) {
      const resultat = await appeler("30", outil, args);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toBe(apres(30));
    }
  });

  test("un délai en date HTTP : les secondes qui restent ; démesuré, une heure ; passé, 0 s", async () => {
    const resultat = await appeler(
      new Date(Date.now() + 90_000).toUTCString(),
      "list_recent_documents",
      {},
    );
    const secondes = Number(/Wait (\d+) s /.exec(resultat.text)?.[1]);
    // La date HTTP est à la seconde : 88 à 90 s selon l'instant de la requête.
    expect(secondes).toBeGreaterThanOrEqual(88);
    expect(secondes).toBeLessThanOrEqual(90);
    expect(resultat.text).toBe(apres(secondes));
    expect((await appeler("999999", "list_recent_documents", {})).text).toBe(
      apres(3_600),
    );
    expect(
      (
        await appeler(
          "Wed, 21 Oct 2015 07:28:00 GMT",
          "list_recent_documents",
          {},
        )
      ).text,
    ).toBe(apres(0));
  });

  test("une valeur absente ou illisible : environ une minute, rien de Docs recopié", async () => {
    for (const valeur of ILLISIBLES) {
      for (const [outil, args] of OUTILS_DOCS) {
        const resultat = await appeler(valeur, outil, args);
        expect(resultat.isError).toBe(true);
        expect(resultat.text).toBe(SANS_DELAI);
        expect(resultat.text).not.toContain("throttled");
      }
    }
  });

  test("la ligne du registre garde le délai, et rien ne rejoue le refus avant lui", async () => {
    for (const valeur of ["45", null]) {
      const resultat = await appeler(valeur, "list_recent_documents", {});
      expect(reportedFailureForTheTrail(resultat.text, "lasuite-docs")).toBe(
        resultat.text,
      );
      expect(transientAnswer(resultat)).toBe(false);
    }
  });

  test("une création refusée par un 429 n'a rien créé : pas de « peut-être faite » (#1417)", async () => {
    const avant = docs.created.length;
    const resultat = await appeler("30", ...OUTILS_DOCS[2]);
    expect(docs.created.length).toBe(avant);
    expect(
      creationPeutEtreFaite({ consommee: true, erreur: resultat.text }),
    ).toBe(false);
  });
});

describe("#1731. Un 429 de Fichiers dit combien attendre", () => {
  const REFUS = "Drive is limiting requests right now (429).";
  const apres = (secondes: number) =>
    `${REFUS} Wait ${secondes} s before trying again; nothing was retried.`;
  const SANS_DELAI = `${REFUS} Wait about a minute before trying again; nothing was retried.`;

  beforeEach(() => fichiers.refuseWith(null));

  const appeler = async (
    retryAfter: string | null,
    outil: string,
    args: Record<string, unknown>,
  ) => {
    fichiers.refuseWith({
      status: 429,
      body: {
        type: "client_error",
        errors: [
          {
            code: "throttled",
            detail: "Request was throttled. Expected available in 30 seconds.",
            attr: null,
          },
        ],
      },
      ...(retryAfter === null ? {} : { retryAfter }),
    });
    try {
      return await appelerFichiers(
        {
          url: fichiers.driveApiUrl,
          token: fichiers.issueAccessToken("alice"),
          actorId: "alice",
        },
        outil,
        { ...args },
        ENV_FICHIERS,
      );
    } finally {
      fichiers.refuseWith(null);
    }
  };

  test("un délai en secondes : le refus le dit, pour une lecture comme pour un dépôt", async () => {
    for (const [outil, args, suite] of OUTILS_FICHIERS) {
      const resultat = await appeler("30", outil, args);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toBe(`${apres(30)}${suite}`);
    }
  });

  test("un délai démesuré est borné à une heure", async () => {
    expect((await appeler("999999", "list_files", {})).text).toBe(apres(3_600));
  });

  test("une valeur absente ou illisible : environ une minute, rien de Fichiers recopié", async () => {
    for (const valeur of ILLISIBLES) {
      for (const [outil, args, suite] of OUTILS_FICHIERS) {
        const resultat = await appeler(valeur, outil, args);
        expect(resultat.isError).toBe(true);
        expect(resultat.text).toBe(`${SANS_DELAI}${suite}`);
        expect(resultat.text).not.toContain("throttled");
      }
    }
  });

  test("la ligne du registre garde le délai, et rien ne rejoue le refus avant lui", async () => {
    for (const valeur of ["45", null]) {
      const resultat = await appeler(valeur, "list_files", {});
      expect(reportedFailureForTheTrail(resultat.text, "lasuite-drive")).toBe(
        resultat.text,
      );
      expect(transientAnswer(resultat)).toBe(false);
    }
  });
});
