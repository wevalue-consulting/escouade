// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  CATALOGUE,
  catalogueEntry,
  catalogueOffered,
  closedEntryRefusal,
  messagerieFor,
} from "../src/plugins/catalogue";
import {
  adresseNue,
  callTool,
  horsOrganisation,
  listTools,
  refusalBeforeApproval,
} from "../src/plugins/messagerie";
import {
  accesLuSurEntree,
  accesRefuse,
} from "../src/plugins/messagerie-coffre";
import { configurationMessagerie } from "../src/plugins/messagerie-config";
import { pendantLaSession } from "../src/plugins/pendant-la-session";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";

/**
 * La messagerie de l'organisation (#5), sans serveur : sa configuration, fermée par défaut, et les
 * règles qui ne demandent aucun serveur pour être jugées. Le bout en bout, contre une messagerie de
 * test, est dans `messagerie.integration.test.ts`.
 */

const POSEE = {
  MESSAGERIE_IMAP_URL: "imaps://imap.ministere.example",
  MESSAGERIE_SMTP_URL: "smtps://smtp.ministere.example",
  MESSAGERIE_DOMAINES: "ministere.example, Agence.Example",
};
const entree = catalogueEntry("messagerie");
const aucunHote = new Set<string>();

describe("fermée par défaut", () => {
  test("sans variable, l'application n'est pas offerte, et l'appel est refusé en nommant les variables", async () => {
    if (!entree) throw new Error("la messagerie n'est pas dans le catalogue");
    expect(catalogueOffered(entree, {})).toBe(false);
    expect(messagerieFor({})).toBeNull();
    expect(closedEntryRefusal(entree, {})).toBe(
      "La messagerie n'est pas configurée sur ce déploiement : MESSAGERIE_IMAP_URL, MESSAGERIE_SMTP_URL et MESSAGERIE_DOMAINES ne sont pas posées. Aucun message n'a été lu ni envoyé.",
    );
    const appel = callTool(
      { url: "builtin://messagerie", actorId: "alice" },
      "search_mail",
      { query: "budget" },
      {},
    );
    await expect(appel).rejects.toBeInstanceOf(PluginRefusedError);
  });

  test("posée et valide, elle est offerte", () => {
    if (!entree) throw new Error("la messagerie n'est pas dans le catalogue");
    expect(catalogueOffered(entree, POSEE)).toBe(true);
    expect(closedEntryRefusal(entree, POSEE)).toBeNull();
    expect(messagerieFor(POSEE)).toEqual({
      imap: { host: "imap.ministere.example", port: 993, chiffrement: "tls" },
      smtp: { host: "smtp.ministere.example", port: 465, chiffrement: "tls" },
      domaines: ["ministere.example", "agence.example"],
    });
  });

  test("une variable vide n'ouvre rien", () => {
    expect(messagerieFor({ ...POSEE, MESSAGERIE_DOMAINES: " , " })).toBeNull();
    expect(messagerieFor({ ...POSEE, MESSAGERIE_SMTP_URL: "  " })).toBeNull();
  });
});

describe("la configuration", () => {
  const cause = (environment: Record<string, string>, hotes = aucunHote) => {
    const lue = configurationMessagerie(environment, hotes);
    return lue.ok ? null : lue.cause;
  };

  test("imap:// et smtp:// exigent STARTTLS, avec leurs ports usuels", () => {
    const lue = configurationMessagerie(
      {
        ...POSEE,
        MESSAGERIE_IMAP_URL: "imap://imap.ministere.example",
        MESSAGERIE_SMTP_URL: "smtp://smtp.ministere.example",
      },
      aucunHote,
    );
    expect(lue.ok && lue.configuration.imap).toEqual({
      host: "imap.ministere.example",
      port: 143,
      chiffrement: "starttls",
    });
    expect(lue.ok && lue.configuration.smtp).toEqual({
      host: "smtp.ministere.example",
      port: 587,
      chiffrement: "starttls",
    });
  });

  test("le clair n'est admis que pour un hôte de MCP_ALLOWED_HOSTS", () => {
    const lue = configurationMessagerie(
      {
        ...POSEE,
        MESSAGERIE_IMAP_URL: "imap://127.0.0.1:1143",
        MESSAGERIE_SMTP_URL: "smtp://relais.interne:2525",
      },
      new Set(["127.0.0.1", "relais.interne:2525"]),
    );
    expect(lue.ok && lue.configuration.imap.chiffrement).toBe("opportuniste");
    expect(lue.ok && lue.configuration.smtp.chiffrement).toBe("opportuniste");
    // imaps:// reste chiffré, même pour un hôte nommé.
    const chiffree = configurationMessagerie(
      POSEE,
      new Set(["imap.ministere.example"]),
    );
    expect(chiffree.ok && chiffree.configuration.imap.chiffrement).toBe("tls");
  });

  test("un autre protocole, un identifiant, un chemin, un paramètre ou le nuage sont refusés", () => {
    expect(
      cause({
        ...POSEE,
        MESSAGERIE_IMAP_URL: "https://imap.ministere.example",
      }),
    ).toBe("MESSAGERIE_IMAP_URL doit commencer par imaps:// ou imap://.");
    expect(
      cause({
        ...POSEE,
        MESSAGERIE_SMTP_URL: "imaps://smtp.ministere.example",
      }),
    ).toBe("MESSAGERIE_SMTP_URL doit commencer par smtps:// ou smtp://.");
    expect(
      cause({
        ...POSEE,
        MESSAGERIE_IMAP_URL: "imaps://alice:secret@imap.ministere.example",
      }),
    ).toBe(
      "MESSAGERIE_IMAP_URL ne doit porter ni nom d'utilisateur ni mot de passe : les accès de chaque personne sont dans le coffre.",
    );
    expect(
      cause({
        ...POSEE,
        MESSAGERIE_SMTP_URL: "smtps://smtp.ministere.example/relais",
      }),
    ).toBe("MESSAGERIE_SMTP_URL doit être l'hôte seul, sans chemin.");
    expect(
      cause({
        ...POSEE,
        MESSAGERIE_SMTP_URL: "smtps://smtp.ministere.example?x=1",
      }),
    ).toBe("MESSAGERIE_SMTP_URL ne doit porter ni paramètre ni fragment.");
    expect(
      cause({ ...POSEE, MESSAGERIE_IMAP_URL: "imaps://169.254.169.254" }),
    ).toBe(
      "MESSAGERIE_IMAP_URL nomme l'adresse qui garde les identifiants du cloud de ce déploiement.",
    );
  });

  test("les domaines sont exacts, sans joker", () => {
    expect(
      cause({ ...POSEE, MESSAGERIE_DOMAINES: "*.ministere.example" }),
    ).toBe(
      "MESSAGERIE_DOMAINES doit être une liste de domaines séparés par des virgules, sans joker (ministere.example,agence.example).",
    );
    expect(
      cause({ ...POSEE, MESSAGERIE_DOMAINES: "localhost" }),
    ).not.toBeNull();
  });
});

describe("les destinataires", () => {
  test("une adresse nue, et rien qui la cache", () => {
    expect(adresseNue("Bob@Ministere.Example")).toEqual({
      adresse: "Bob@Ministere.Example",
      domaine: "ministere.example",
    });
    for (const cachee of [
      '"bob@ministere.example" <x@ailleurs.example>',
      "Bob <bob@ministere.example>",
      "<bob@ministere.example>",
      "liste: bob@ministere.example;",
      "bob@ministere.example, x@ailleurs.example",
      "bob@ministere.example\r\nBcc: x@ailleurs.example",
      "x@ailleurs.example@ministere.example",
      "bob",
      42,
    ])
      expect(adresseNue(cachee)).toBeNull();
  });

  test("seuls les domaines écrits sont dans l'organisation", () => {
    const domaines = ["ministere.example"];
    const lues = [
      "a@ministere.example",
      "b@MINISTERE.example",
      "c@sous.ministere.example",
      "d@ministere.example.ailleurs.example",
      "e@fauxministere.example",
    ].map((adresse) => adresseNue(adresse));
    expect(
      horsOrganisation(
        lues.flatMap((lue) => (lue ? [lue] : [])),
        domaines,
      ),
    ).toEqual([
      "c@sous.ministere.example",
      "d@ministere.example.ailleurs.example",
      "e@fauxministere.example",
    ]);
  });

  test("un envoi hors de l'organisation est refusé avant la carte, un brouillon ne l'est pas", async () => {
    const envoi = {
      to: ["partenaire@ailleurs.example"],
      subject: "Point",
      body: "Bonjour",
    };
    expect(await refusalBeforeApproval("send_mail", envoi, POSEE)).toContain(
      "partenaire@ailleurs.example n'est pas dans les domaines de l'organisation (ministere.example, agence.example)",
    );
    expect(
      await refusalBeforeApproval("create_draft", envoi, POSEE),
    ).toBeNull();
    expect(
      await refusalBeforeApproval(
        "send_mail",
        { ...envoi, to: ["collegue@agence.example"] },
        POSEE,
      ),
    ).toBeNull();
    // Un corps que la carte ne montrerait pas en entier.
    expect(
      await refusalBeforeApproval(
        "send_mail",
        { ...envoi, to: ["collegue@agence.example"], body: "x".repeat(2001) },
        POSEE,
      ),
    ).toBe("body dépasse 2000 caractères.");
    // Une lecture n'a pas de carte à éviter.
    expect(
      await refusalBeforeApproval("read_mail", { uid: 1 }, POSEE),
    ).toBeNull();
  });
});

describe("les outils", () => {
  test("envoyer est un outil à part, déclaré écriture et toujours soumis ; il n'y a ni transfert ni suppression", async () => {
    if (!entree) throw new Error("la messagerie n'est pas dans le catalogue");
    const noms = (await listTools()).map((tool) => tool.name);
    expect(noms).toEqual([
      "list_folders",
      "search_mail",
      "read_mail",
      "summarize_mail",
      "create_draft",
      "move_mail",
      "send_mail",
    ]);
    expect(entree.writeTools).toEqual([
      "create_draft",
      "move_mail",
      "send_mail",
    ]);
    expect(entree.readTools).toEqual([
      "list_folders",
      "search_mail",
      "read_mail",
      "summarize_mail",
    ]);
    expect(entree.alwaysAsk).toEqual(["send_mail"]);
    expect(entree.shownWholeWhen).toEqual({ send_mail: "to" });
    expect(entree.auth).toEqual({ kind: "person-vault" });
    expect(entree.askerAccountOnly).toBe(true);
    expect(entree.sessionOnly).toBe(true);
    for (const nom of noms) expect(nom).not.toMatch(/forward|delete|transf/i);
    // Aucun outil ne prend une pièce jointe, une copie cachée, un expéditeur ou une personne.
    for (const tool of await listTools()) {
      const proprietes = Object.keys(
        (tool.inputSchema.properties ?? {}) as Record<string, unknown>,
      );
      for (const interdite of [
        "attachments",
        "bcc",
        "from",
        "replyTo",
        "actorId",
        "user",
      ])
        expect(proprietes).not.toContain(interdite);
    }
  });

  test("le seul catalogue à porter cette sorte d'accès", () => {
    expect(
      CATALOGUE.filter((entry) => entry.auth.kind === "person-vault").map(
        (entry) => entry.key,
      ),
    ).toEqual(["messagerie"]);
  });

  test("un appel attribué à personne est refusé avant le coffre", async () => {
    await expect(
      callTool({ url: "builtin://messagerie" }, "list_folders", {}, POSEE),
    ).rejects.toBeInstanceOf(PluginRefusedError);
  });
});

describe("pendant la session de la personne", () => {
  test("une conversation, une consultation ou un relais partis d'elle", () => {
    expect(pendantLaSession(undefined)).toBe(true);
    expect(pendantLaSession({ kind: "person" })).toBe(true);
    expect(pendantLaSession({ kind: "consultation", id: "tour" })).toBe(true);
    expect(
      pendantLaSession({
        kind: "handoff",
        id: "bot",
        origin: { kind: "person" },
      }),
    ).toBe(true);
  });

  test("ni une routine, ni une responsabilité, ni la mémoire, ni ce qu'elles relaient", () => {
    expect(pendantLaSession({ kind: "routine", id: "r" })).toBe(false);
    expect(pendantLaSession({ kind: "responsibility", id: "r" })).toBe(false);
    expect(pendantLaSession({ kind: "memory", id: "m" })).toBe(false);
    expect(pendantLaSession({ kind: "deployment" })).toBe(false);
    expect(pendantLaSession({ kind: "handoff", id: "bot" })).toBe(false);
    expect(
      pendantLaSession({
        kind: "consultation",
        id: "tour",
        origin: { kind: "routine", id: "r" },
      }),
    ).toBe(false);
  });
});

describe("l'accès posé par l'exploitant", () => {
  test("deux lignes sur l'entrée standard : l'identifiant, puis le mot de passe", () => {
    expect(
      accesLuSurEntree(
        "alice@ministere.example\r\nmot de passe factice\n",
        "alice@ministere.example",
      ),
    ).toEqual({
      identifiant: "alice@ministere.example",
      motDePasse: "mot de passe factice",
      adresse: "alice@ministere.example",
    });
    expect(() =>
      accesLuSurEntree(
        "alice\nfactice\nune troisième ligne\n",
        "alice@ministere.example",
      ),
    ).toThrow("L'entrée doit porter deux lignes");
  });

  test("un refus ne recopie jamais une valeur", () => {
    const refus = accesRefuse({
      identifiant: "alice",
      motDePasse: "secret-factice\u0000",
      adresse: "alice@ministere.example",
    });
    expect(refus).toBe(
      "Le mot de passe doit être une ligne de texte de 1 024 caractères au plus.",
    );
    expect(
      accesRefuse({
        identifiant: "alice",
        motDePasse: "secret-factice",
        adresse: "Alice <alice@ministere.example>",
      }),
    ).toBe(
      "L'adresse d'envoi doit être une adresse nue, comme agent@ministere.example.",
    );
  });
});
