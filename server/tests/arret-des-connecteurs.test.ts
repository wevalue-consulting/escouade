// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#379) : l'arrêt du tour (bouton Stop) dans les connecteurs qui parlent HTTP. Microsoft
 * 365, Docs, Fichiers, Google Drive, collections Albert, Grist et SearXNG (`arret-des-appels.ts`).
 *
 * Chaque appel long a son faux serveur : un vrai serveur TCP, qui accepte la connexion et ne répond
 * jamais (`muet`), ou envoie ses en-têtes puis jamais la fin de son corps (`en-tetes-seuls`). L'arrêt
 * tombe une fois la requête arrivée chez lui, et l'appel doit rendre la main dans les deux secondes,
 * en disant qu'il a été arrêté. Sans le branchement, il attendrait son délai, 15 ou 30 secondes : le
 * test échoue au bout de deux. Le serveur voit ensuite la connexion fermée : l'appel est coupé, pas
 * seulement abandonné.
 *
 * Les écritures : un appel déjà arrêté n'envoie rien ; une écriture partie va à son terme, même si
 * l'arrêt tombe pendant qu'elle est chez le fournisseur.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { DEPOT_A_VERIFIER } from "@openbot/shared/lasuite-drive";
import { APPEL_COUPE_PAR_UNE_ATTENTE } from "@openbot/shared/approval-outcomes";
import { UNE_ETAPE_ATTEND_LA_PERSONNE } from "@openbot/toolkit/run-stop";
import {
  appelArrete,
  messagerieAnnulee,
} from "../src/plugins/arret-des-appels";
import * as albert from "../src/plugins/albert-collections";
import { laSuiteDriveFor, laSuiteFor } from "../src/plugins/catalogue";
import * as googleDrive from "../src/plugins/google-drive-rest";
import * as grist from "../src/plugins/grist";
import * as docs from "../src/plugins/lasuite-docs";
import * as fichiers from "../src/plugins/lasuite-drive";
import type { McpCallResult } from "../src/plugins/mcp";
import * as microsoft from "../src/plugins/microsoft-graph";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import * as searxng from "../src/plugins/searxng";

/** Ce que dit un appel arrêté avec son tour (`phraseAppelArrete`). */
const ARRETE = "L'appel a été arrêté avant d'aboutir, avec le tour";

type Requete = { methode: string; chemin: string };
type Conduite =
  | "muet"
  | "en-tetes-seuls"
  | { statut?: number; json?: unknown; enTetes?: Record<string, string> };

/**
 * Un faux fournisseur, en TCP : il lit la ligne de requête et ses en-têtes, puis fait ce que `route`
 * décide. Une réponse ferme la connexion (`connection: close`).
 */
async function serveurDeTest(
  route: (requete: Requete) => Conduite | Promise<Conduite>,
) {
  const requetes: Requete[] = [];
  const ouvertes = new Set<Socket>();
  const serveur = createServer((socket) => {
    ouvertes.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => ouvertes.delete(socket));
    let tete = Buffer.alloc(0);
    let lue = false;
    socket.on("data", (morceau: Buffer) => {
      if (lue) return;
      tete = Buffer.concat([tete, morceau]);
      const fin = tete.indexOf("\r\n\r\n");
      if (fin < 0) return;
      lue = true;
      const [ligne = ""] = tete
        .subarray(0, fin)
        .toString("latin1")
        .split("\r\n");
      const [methode = "", chemin = ""] = ligne.split(" ");
      const requete = { methode, chemin };
      requetes.push(requete);
      void Promise.resolve(route(requete)).then((conduite) => {
        if (conduite === "muet" || socket.destroyed) return;
        if (conduite === "en-tetes-seuls") {
          socket.write(
            'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 100000\r\n\r\n{"files": [',
          );
          return;
        }
        const corps = JSON.stringify(conduite.json ?? {});
        const enTetes = {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(corps)),
          connection: "close",
          ...conduite.enTetes,
        };
        socket.end(
          `HTTP/1.1 ${conduite.statut ?? 200} Test\r\n${Object.entries(enTetes)
            .map(([nom, valeur]) => `${nom}: ${valeur}`)
            .join("\r\n")}\r\n\r\n${corps}`,
        );
      });
    });
  });
  await new Promise<void>((resolve) =>
    serveur.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = serveur.address() as AddressInfo;
  const ouvert = {
    origine: `http://127.0.0.1:${port}`,
    port,
    requetes,
    /** Les connexions encore ouvertes. */
    ouvertes: () => ouvertes.size,
    async arreter() {
      for (const socket of ouvertes) socket.destroy();
      await new Promise<void>((resolve) => serveur.close(() => resolve()));
    },
  };
  aArreter.push(ouvert);
  return ouvert;
}

const aArreter: { arreter(): Promise<void> }[] = [];
afterEach(async () => {
  for (const serveur of aArreter.splice(0)) await serveur.arreter();
});

/** Une promesse que l'on tient de l'extérieur : la requête attendue est arrivée. */
function atteinte() {
  let tenir: () => void = () => undefined;
  const promesse = new Promise<void>((resolve) => {
    tenir = resolve;
  });
  return { promesse, tenir };
}

/**
 * Tenue une fois les en-têtes partis et lus par le client : l'arrêt tombe alors pendant la lecture du
 * corps, et pas avant la réponse (un autre chemin, que les tests `muet` tiennent).
 */
function apresLesEnTetes(vue: { tenir: () => void }): "en-tetes-seuls" {
  setTimeout(vue.tenir, 150);
  return "en-tetes-seuls";
}

const TOUJOURS_EN_ATTENTE = "l'appel n'a pas rendu la main dans les 2 secondes";

/**
 * L'appel, arrêté une fois `quand` tenue : ce qu'il rend dans les deux secondes qui suivent, ou
 * {@link TOUJOURS_EN_ATTENTE}.
 */
async function stopPendant(
  appel: (signal: AbortSignal) => Promise<unknown>,
  quand: Promise<void>,
  raison?: unknown,
): Promise<unknown> {
  const arret = new AbortController();
  const rendu = appel(arret.signal).then(
    (valeur) => valeur,
    (erreur: unknown) => erreur,
  );
  await quand;
  arret.abort(raison);
  return await Promise.race([
    rendu,
    Bun.sleep(2_000).then(() => TOUJOURS_EN_ATTENTE),
  ]);
}

/** La connexion coupée côté client : le faux serveur la voit fermée. */
async function connexionsFermees(serveur: { ouvertes(): number }) {
  for (let essai = 0; essai < 50 && serveur.ouvertes() > 0; essai++)
    await Bun.sleep(20);
  expect(serveur.ouvertes()).toBe(0);
}

function arrete(rendu: unknown): McpCallResult {
  expect(rendu).not.toBe(TOUJOURS_EN_ATTENTE);
  const resultat = rendu as McpCallResult;
  expect(resultat.isError).toBe(true);
  expect(resultat.text).toContain(ARRETE);
  return resultat;
}

const ALICE = "alice";
const JETON = "jeton-de-test";
const DOCUMENT = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const FICHIER = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const DOSSIER = "cccccccc-3333-4333-8333-cccccccccccc";

// ---------------------------------------------------------------------------------------------
// Microsoft 365.
// ---------------------------------------------------------------------------------------------

describe("Microsoft 365 (#379)", () => {
  const connexion = (origine: string, signal: AbortSignal) => ({
    url: origine,
    token: JETON,
    actorId: ALICE,
    signal,
  });

  test("une lecture que Graph ne rend pas : le Stop coupe l'attente", async () => {
    const vue = atteinte();
    const serveur = await serveurDeTest(() => {
      vue.tenir();
      return "muet";
    });
    const rendu = await stopPendant(
      (signal) =>
        microsoft.callTool(
          connexion(serveur.origine, signal),
          "list_recent_mail",
          {},
        ),
      vue.promesse,
    );
    arrete(rendu);
    await connexionsFermees(serveur);
  });

  test("read_file : le téléchargement chez SharePoint qui s'arrête en route est coupé aussi", async () => {
    const vue = atteinte();
    const serveur = await serveurDeTest(({ chemin }) => {
      if (chemin.startsWith("/drives/lecteur/items/element/content"))
        return {
          statut: 302,
          enTetes: { location: `${serveur.origine}/telechargement/notes.txt` },
        };
      if (chemin.startsWith("/drives/lecteur/items/element"))
        return {
          json: {
            id: "element",
            name: "notes.txt",
            file: { mimeType: "text/plain" },
            size: 100_000,
          },
        };
      return apresLesEnTetes(vue);
    });
    const rendu = arrete(
      await stopPendant(
        (signal) =>
          microsoft.callTool(connexion(serveur.origine, signal), "read_file", {
            driveId: "lecteur",
            itemId: "element",
          }),
        vue.promesse,
      ),
    );
    // Le registre garde ce qui était demandé.
    expect(rendu.identifiers).toEqual({ file: "lecteur/element" });
    expect(serveur.requetes.map((r) => r.chemin.split("?")[0])).toEqual([
      "/drives/lecteur/items/element",
      "/drives/lecteur/items/element/content",
      "/telechargement/notes.txt",
    ]);
    await connexionsFermees(serveur);
  });

  const INVITATION = {
    subject: "Point d'étape",
    start: "2027-01-12T09:00:00Z",
    end: "2027-01-12T09:30:00Z",
  };

  test("une invitation déjà arrêtée ne part pas", async () => {
    const serveur = await serveurDeTest(() => ({ json: {} }));
    const rendu = await microsoft.callTool(
      connexion(serveur.origine, AbortSignal.abort()),
      "create_event",
      INVITATION,
    );
    arrete(rendu);
    expect(serveur.requetes).toEqual([]);
  });

  test("une invitation partie va à son terme, même arrêtée pendant que Graph l'écrit", async () => {
    const vue = atteinte();
    const serveur = await serveurDeTest(async () => {
      vue.tenir();
      await Bun.sleep(300);
      return { statut: 201, json: { id: "evenement-1" } };
    });
    const rendu = (await stopPendant(
      (signal) =>
        microsoft.callTool(
          connexion(serveur.origine, signal),
          "create_event",
          INVITATION,
        ),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(false);
    expect(rendu.text).toContain("Event created");
    expect(rendu.text).toContain("evenement-1");
  });

  test("une invitation partie qui échoue après l'arrêt dit son échec, jamais « rien n'a été écrit »", async () => {
    const vue = atteinte();
    const serveur = await serveurDeTest(async () => {
      vue.tenir();
      await Bun.sleep(300);
      return { statut: 503, json: { error: { message: "Service occupé" } } };
    });
    const rendu = (await stopPendant(
      (signal) =>
        microsoft.callTool(
          connexion(serveur.origine, signal),
          "create_event",
          INVITATION,
        ),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(true);
    expect(rendu.text).toContain("Microsoft 365 refused this request (503)");
    expect(rendu.text).not.toContain(ARRETE);
  });

  /*
   * `create_draft` écrit par deux chemins, chacun une seule requête : un nouveau message
   * (`/me/messages`) ou une réponse (`createReply`). Revue de la PR 417 : les deux ont leurs tests.
   */
  const BROUILLONS = [
    {
      chemin: "un nouveau message",
      args: {
        to: ["claire@example.org"],
        subject: "Compte rendu",
        body: "Bonjour",
      },
      requete: "/me/messages",
      dit: "Draft saved in Drafts",
    },
    {
      chemin: "une réponse",
      args: { replyToMessageId: "message-1", body: "Merci" },
      requete: "/me/messages/message-1/createReply",
      dit: "Reply draft saved in Drafts",
    },
  ] as const;

  for (const brouillon of BROUILLONS) {
    test(`create_draft, ${brouillon.chemin} : un brouillon déjà arrêté ne part pas`, async () => {
      const serveur = await serveurDeTest(() => ({ json: {} }));
      const rendu = await microsoft.callTool(
        connexion(serveur.origine, AbortSignal.abort()),
        "create_draft",
        { ...brouillon.args },
      );
      arrete(rendu);
      expect(serveur.requetes).toEqual([]);
    });

    test(`create_draft, ${brouillon.chemin} : un brouillon parti va à son terme, même arrêté pendant que Graph l'écrit`, async () => {
      const vue = atteinte();
      const serveur = await serveurDeTest(async () => {
        vue.tenir();
        await Bun.sleep(300);
        return { statut: 201, json: { id: "brouillon-1" } };
      });
      const rendu = (await stopPendant(
        (signal) =>
          microsoft.callTool(
            connexion(serveur.origine, signal),
            "create_draft",
            { ...brouillon.args },
          ),
        vue.promesse,
      )) as McpCallResult;
      expect(rendu.isError).toBe(false);
      expect(rendu.text).toContain(brouillon.dit);
      expect(rendu.text).toContain("brouillon-1");
      expect(serveur.requetes).toEqual([
        { methode: "POST", chemin: brouillon.requete },
      ]);
    });

    test(`create_draft, ${brouillon.chemin} : un brouillon parti qui échoue après l'arrêt dit son échec, jamais « rien n'a été écrit »`, async () => {
      const vue = atteinte();
      const serveur = await serveurDeTest(async () => {
        vue.tenir();
        await Bun.sleep(300);
        return { statut: 503, json: { error: { message: "Service occupé" } } };
      });
      const rendu = (await stopPendant(
        (signal) =>
          microsoft.callTool(
            connexion(serveur.origine, signal),
            "create_draft",
            { ...brouillon.args },
          ),
        vue.promesse,
      )) as McpCallResult;
      expect(rendu.isError).toBe(true);
      expect(rendu.text).toContain("Microsoft 365 refused this request (503)");
      expect(rendu.text).not.toContain(ARRETE);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Google Drive.
// ---------------------------------------------------------------------------------------------

describe("Google Drive (#379)", () => {
  test("une réponse dont le corps ne finit jamais : le Stop coupe la lecture du corps", async () => {
    const vue = atteinte();
    const serveur = await serveurDeTest(() => {
      return apresLesEnTetes(vue);
    });
    const rendu = await stopPendant(
      (signal) =>
        googleDrive.callTool(
          { url: serveur.origine, token: JETON, signal },
          "search_files",
          { query: "budget" },
        ),
      vue.promesse,
    );
    arrete(rendu);
    await connexionsFermees(serveur);
  });
});

// ---------------------------------------------------------------------------------------------
// Docs et Fichiers (La Suite).
// ---------------------------------------------------------------------------------------------

const laSuite = (serveur: { origine: string; port: number }) => ({
  LASUITE_DOCS_URL: serveur.origine,
  LASUITE_DRIVE_URL: serveur.origine,
  LASUITE_OIDC_AUTHORIZATION_URL: `${serveur.origine}/auth`,
  LASUITE_OIDC_TOKEN_URL: `${serveur.origine}/token`,
  LASUITE_DRIVE_STORAGE_URL: `${serveur.origine}/seau`,
  MCP_ALLOWED_HOSTS: `127.0.0.1:${serveur.port}`,
});

describe("Docs (#379)", () => {
  const ouvrir = async (route: Parameters<typeof serveurDeTest>[0]) => {
    const serveur = await serveurDeTest(route);
    const environnement = laSuite(serveur);
    const api = laSuiteFor(environnement)?.docsApiUrl;
    if (!api) throw new Error("Docs n'est pas configuré pour le test");
    return { serveur, environnement, api };
  };

  test("une recherche que Docs ne rend pas : le Stop coupe l'attente", async () => {
    const vue = atteinte();
    const { serveur, environnement, api } = await ouvrir(() => {
      vue.tenir();
      return "muet";
    });
    const rendu = await stopPendant(
      (signal) =>
        docs.callTool(
          { url: api, token: JETON, signal },
          "search_documents",
          { query: "budget" },
          environnement,
        ),
      vue.promesse,
    );
    arrete(rendu);
    await connexionsFermees(serveur);
  });

  test("avant la carte : la lecture du parent est coupée, et rien n'est soumis ni créé", async () => {
    const vue = atteinte();
    const { serveur, environnement, api } = await ouvrir(() => {
      vue.tenir();
      return "muet";
    });
    const rendu = await stopPendant(
      (signal) =>
        docs.readBeforeApproval(
          "create_document",
          { title: "Compte rendu", parentId: DOCUMENT },
          async () => ({ url: api, token: JETON, signal }),
          environnement,
        ),
      vue.promesse,
    );
    expect(rendu).not.toBe(TOUJOURS_EN_ATTENTE);
    expect((rendu as { refusal?: string }).refusal).toContain(ARRETE);
    expect(serveur.requetes.map((r) => r.methode)).toEqual(["GET"]);
    await connexionsFermees(serveur);
  });

  test("une création déjà arrêtée ne part pas", async () => {
    const { serveur, environnement, api } = await ouvrir(() => ({ json: {} }));
    arrete(
      await docs.callTool(
        { url: api, token: JETON, signal: AbortSignal.abort() },
        "create_document",
        { title: "Compte rendu" },
        environnement,
      ),
    );
    expect(serveur.requetes).toEqual([]);
  });

  test("une création partie va à son terme, même arrêtée pendant que Docs l'écrit", async () => {
    const vue = atteinte();
    const { environnement, api } = await ouvrir(async () => {
      vue.tenir();
      await Bun.sleep(300);
      return { statut: 201, json: { id: DOCUMENT, title: "Compte rendu" } };
    });
    const rendu = (await stopPendant(
      (signal) =>
        docs.callTool(
          { url: api, token: JETON, signal },
          "create_document",
          { title: "Compte rendu" },
          environnement,
        ),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(false);
    expect(rendu.text).toContain(`documentId: ${DOCUMENT}`);
  });

  /*
   * Escouade (#637, revue de la PR 644) : avec un contenu, la création se termine par le renommage
   * du document créé. Le Stop tombé pendant que Docs écrit le document ne coupe pas ce renommage :
   * sinon, le document resterait nommé d'après son fichier, `.md` compris.
   */
  test("une création partie avec son contenu va jusqu'au renommage, même arrêtée pendant que Docs l'écrit", async () => {
    const vue = atteinte();
    const { serveur, environnement, api } = await ouvrir(
      async ({ methode }) => {
        if (methode === "PATCH")
          return { json: { id: DOCUMENT, title: "Compte rendu" } };
        vue.tenir();
        await Bun.sleep(300);
        return {
          statut: 201,
          json: { id: DOCUMENT, title: "Compte rendu.md" },
        };
      },
    );
    const rendu = (await stopPendant(
      (signal) =>
        docs.callTool(
          { url: api, token: JETON, signal },
          "create_document",
          { title: "Compte rendu", content: "- Go" },
          environnement,
        ),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(false);
    expect(serveur.requetes.map((r) => r.methode)).toEqual(["POST", "PATCH"]);
    expect(rendu.text).toContain("Created [Compte rendu](");
    expect(rendu.text).not.toContain("Note:");
  });

  test("une création partie qui échoue après l'arrêt dit son échec, jamais « rien n'a été écrit »", async () => {
    const vue = atteinte();
    const { environnement, api } = await ouvrir(async () => {
      vue.tenir();
      await Bun.sleep(300);
      return { statut: 503, json: { detail: "Service occupé" } };
    });
    const rendu = (await stopPendant(
      (signal) =>
        docs.callTool(
          { url: api, token: JETON, signal },
          "create_document",
          { title: "Compte rendu" },
          environnement,
        ),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(true);
    expect(rendu.text).toContain("503");
    expect(rendu.text).not.toContain(ARRETE);
  });
});

describe("Fichiers (#379)", () => {
  const ouvrir = async (route: Parameters<typeof serveurDeTest>[0]) => {
    const serveur = await serveurDeTest(route);
    const environnement = laSuite(serveur);
    const api = laSuiteDriveFor(environnement)?.driveApiUrl;
    if (!api) throw new Error("Fichiers n'est pas configuré pour le test");
    return { serveur, environnement, api };
  };

  test("read_file : un téléchargement qui ne finit jamais est coupé", async () => {
    const vue = atteinte();
    const { serveur, environnement, api } = await ouvrir(({ chemin }) => {
      if (chemin.startsWith(`/external_api/v1.0/items/${FICHIER}/`))
        return {
          json: {
            id: FICHIER,
            title: "notes.txt",
            type: "file",
            mimetype: "text/plain",
            upload_state: "ready",
            url: `${serveur.origine}/media/item/${FICHIER}/notes.txt`,
          },
        };
      return apresLesEnTetes(vue);
    });
    const rendu = arrete(
      await stopPendant(
        (signal) =>
          fichiers.callTool(
            { url: api, token: JETON, actorId: ALICE, signal },
            "read_file",
            { fileId: FICHIER },
            environnement,
          ),
        vue.promesse,
      ),
    );
    expect(rendu.identifiers).toEqual({ fileId: FICHIER });
    expect(serveur.requetes.map((r) => r.chemin)).toEqual([
      `/external_api/v1.0/items/${FICHIER}/`,
      `/media/item/${FICHIER}/notes.txt`,
    ]);
    await connexionsFermees(serveur);
  });

  test("avant la carte : la lecture du dossier est coupée, et rien n'est soumis ni déposé", async () => {
    const vue = atteinte();
    const { serveur, environnement, api } = await ouvrir(() => {
      vue.tenir();
      return "muet";
    });
    const rendu = await stopPendant(
      (signal) =>
        fichiers.readBeforeApproval(
          "upload_file",
          { filename: "notes.md", content: "Notes", folderId: DOSSIER },
          async () => ({ url: api, token: JETON, signal }),
          environnement,
        ),
      vue.promesse,
    );
    expect(rendu).not.toBe(TOUJOURS_EN_ATTENTE);
    expect((rendu as { refusal?: string }).refusal).toContain(ARRETE);
    await connexionsFermees(serveur);
  });

  const DEPOT = { filename: "notes.md", content: "# Notes\n\nÀ relire." };

  test("un dépôt déjà arrêté ne part pas", async () => {
    const { serveur, environnement, api } = await ouvrir(() => ({ json: {} }));
    arrete(
      await fichiers.callTool(
        { url: api, token: JETON, signal: AbortSignal.abort() },
        "upload_file",
        DEPOT,
        environnement,
      ),
    );
    expect(serveur.requetes).toEqual([]);
  });

  test("un dépôt parti va au bout de ses trois étapes, même arrêté pendant la première", async () => {
    const vue = atteinte();
    const { serveur, environnement, api } = await ouvrir(
      async ({ methode, chemin }) => {
        if (methode === "POST" && chemin === "/external_api/v1.0/items/") {
          vue.tenir();
          await Bun.sleep(300);
          return {
            statut: 201,
            json: {
              id: FICHIER,
              policy: `${serveur.origine}/seau/${FICHIER}?X-Amz-Signature=signature`,
            },
          };
        }
        if (methode === "PUT") return { json: {} };
        return { json: { title: "notes.md" } };
      },
    );
    const rendu = (await stopPendant(
      (signal) =>
        fichiers.callTool(
          { url: api, token: JETON, signal },
          "upload_file",
          DEPOT,
          environnement,
        ),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(false);
    expect(rendu.text).toContain("Uploaded");
    expect(
      serveur.requetes.map((r) => `${r.methode} ${r.chemin.split("?")[0]}`),
    ).toEqual([
      "POST /external_api/v1.0/items/",
      `PUT /seau/${FICHIER}`,
      `POST /external_api/v1.0/items/${FICHIER}/upload-ended/`,
    ]);
  });

  for (const statut of [403, 503]) {
    test(`dépôt parti avant l'arrêt, réponse finale ${statut} : distinguer refus et incertitude (#1244)`, async () => {
      const vue = atteinte();
      const { serveur, environnement, api } = await ouvrir(
        async ({ methode, chemin }) => {
          if (methode === "POST" && chemin === "/external_api/v1.0/items/") {
            vue.tenir();
            await Bun.sleep(300);
            return {
              statut: 201,
              json: {
                id: FICHIER,
                policy: `${serveur.origine}/seau/${FICHIER}?X-Amz-Signature=signature`,
              },
            };
          }
          if (methode === "PUT") return { json: {} };
          return { statut, json: { detail: "Erreur du service" } };
        },
      );
      const rendu = (await stopPendant(
        (signal) =>
          fichiers.callTool(
            { url: api, token: JETON, signal },
            "upload_file",
            DEPOT,
            environnement,
          ),
        vue.promesse,
      )) as McpCallResult;
      expect(rendu.isError).toBe(true);
      expect(rendu.identifiers).toEqual({ fileId: FICHIER });
      if (statut === 403)
        expect(rendu.text).toContain(
          "The file was sent, but Drive did not accept it: Drive refused this request (403)",
        );
      else expect(rendu.text).toBe(DEPOT_A_VERIFIER);
      expect(rendu.text).not.toContain(ARRETE);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Collections Albert.
// ---------------------------------------------------------------------------------------------

describe("collections Albert (#379)", () => {
  /** Les quatre étapes d'une recherche : chacune est coupée quand c'est elle qui n'en finit pas. */
  const ETAPES = {
    "le compte de la clé": "GET /v1/me",
    "la collection": "GET /v1/collections/1",
    "la recherche": "POST /v1/search",
    "le document d'un passage": "GET /v1/documents/10",
  } as const;

  const reponses: Record<string, unknown> = {
    "GET /v1/me": { id: 7 },
    "GET /v1/collections/1": { id: 1, owner: 7, name: "Textes" },
    "POST /v1/search": {
      data: [
        {
          score: 0.9,
          chunk: {
            id: 100,
            document_id: 10,
            collection_id: 1,
            content: "Un passage.",
          },
        },
      ],
    },
    "GET /v1/documents/10": { id: 10, collection_id: 1, name: "Note" },
  };

  for (const [etape, muette] of Object.entries(ETAPES))
    test(`${etape} qu'Albert ne rend pas : le Stop coupe l'attente`, async () => {
      const vue = atteinte();
      const serveur = await serveurDeTest(({ methode, chemin }) => {
        const cle = `${methode} ${chemin}`;
        if (cle === muette) {
          vue.tenir();
          return "muet";
        }
        return { json: reponses[cle] ?? {} };
      });
      const environnement = {
        OPENAI_BASE_URL: `${serveur.origine}/v1`,
        OPENAI_API_KEY: "cle-albert-de-test",
        MCP_ALLOWED_HOSTS: `127.0.0.1:${serveur.port}`,
      };
      const rendu = await stopPendant(
        (signal) =>
          albert.callTool(
            { url: "builtin://albert", botId: "collegue", signal },
            albert.toolNameFor(1),
            { query: "congés" },
            environnement,
          ),
        vue.promesse,
      );
      arrete(rendu);
      await connexionsFermees(serveur);
    });
});

// ---------------------------------------------------------------------------------------------
// Grist.
// ---------------------------------------------------------------------------------------------

describe("Grist (#379)", () => {
  const reponses: Record<string, unknown> = {
    "GET /api/orgs/escouade": { id: 1 },
    "GET /api/docs/Doc1": {
      id: "Doc1",
      access: "editors",
      workspace: { id: 2, org: { id: 1 } },
    },
    "GET /api/docs/Doc1/tables": {
      tables: [
        {
          id: "Projets",
          fields: { tableRef: 1 },
          columns: [
            {
              id: "Nom",
              fields: { colRef: 2, isFormula: false, type: "Text" },
            },
          ],
        },
      ],
    },
  };
  const ouvrir = async (route: Parameters<typeof serveurDeTest>[0]) => {
    const serveur = await serveurDeTest(route);
    const environnement = {
      LASUITE_GRIST_URL: serveur.origine,
      LASUITE_GRIST_API_KEY: "cle-de-service-escouade-0123456789abcdef",
      LASUITE_GRIST_ORG: "escouade",
      MCP_ALLOWED_HOSTS: `127.0.0.1:${serveur.port}`,
    };
    return { serveur, environnement, url: `${serveur.origine}/api` };
  };
  const AJOUT = {
    docId: "Doc1",
    tableId: "Projets",
    columns: ["Nom"],
    rows: [["Pivot"]],
  };

  const LECTURES = [
    ["list_documents", {}, "GET /api/orgs/escouade/workspaces"],
    ["list_tables", { docId: "Doc1" }, "GET /api/docs/Doc1/tables"],
    [
      "read_records",
      { docId: "Doc1", tableId: "Projets" },
      "GET /api/docs/Doc1/tables/Projets/records",
    ],
    // Les lectures d'avant une écriture : coupées, et rien n'est écrit.
    ["add_records", AJOUT, "GET /api/docs/Doc1/tables"],
  ] as const;

  for (const [outil, args, muette] of LECTURES)
    test(`${outil} : la lecture que Grist ne rend pas est coupée par le Stop`, async () => {
      const vue = atteinte();
      const { serveur, environnement, url } = await ouvrir(
        ({ methode, chemin }) => {
          const cle = `${methode} ${chemin.split("?")[0]}`;
          if (cle === muette) {
            vue.tenir();
            return "muet";
          }
          return { json: reponses[cle] ?? {} };
        },
      );
      arrete(
        await stopPendant(
          (signal) =>
            grist.callTool(
              { url, signal },
              outil,
              args as Record<string, unknown>,
              environnement,
            ),
          vue.promesse,
        ),
      );
      expect(serveur.requetes.map((r) => r.methode)).not.toContain("POST");
      await connexionsFermees(serveur);
    });

  test("une écriture déjà arrêtée ne part pas, et rien n'est lu", async () => {
    const { serveur, environnement, url } = await ouvrir(() => ({ json: {} }));
    arrete(
      await grist.callTool(
        { url, signal: AbortSignal.abort() },
        "add_records",
        AJOUT,
        environnement,
      ),
    );
    expect(serveur.requetes).toEqual([]);
  });

  test("une écriture partie va à son terme, même arrêtée pendant que Grist l'écrit", async () => {
    const vue = atteinte();
    const { environnement, url } = await ouvrir(async ({ methode, chemin }) => {
      const cle = `${methode} ${chemin.split("?")[0]}`;
      if (methode === "POST") {
        vue.tenir();
        await Bun.sleep(300);
        return { json: { records: [{ id: 7 }] } };
      }
      return { json: reponses[cle] ?? {} };
    });
    const rendu = (await stopPendant(
      (signal) =>
        grist.callTool({ url, signal }, "add_records", AJOUT, environnement),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(false);
    expect(rendu.text).toContain("Added 1 record");
  });

  test("une écriture partie qui échoue après l'arrêt dit qu'elle a peut-être eu lieu, jamais « rien n'a été écrit »", async () => {
    const vue = atteinte();
    const { environnement, url } = await ouvrir(async ({ methode, chemin }) => {
      const cle = `${methode} ${chemin.split("?")[0]}`;
      if (methode === "POST") {
        vue.tenir();
        await Bun.sleep(300);
        return { statut: 503, json: { error: "Service occupé" } };
      }
      return { json: reponses[cle] ?? {} };
    });
    const rendu = (await stopPendant(
      (signal) =>
        grist.callTool({ url, signal }, "add_records", AJOUT, environnement),
      vue.promesse,
    )) as McpCallResult;
    expect(rendu.isError).toBe(true);
    expect(rendu.text).toContain("Rien ne dit que l'écriture a eu lieu");
    expect(rendu.text).not.toContain(ARRETE);
  });

  test("un refus reste un refus, même si le Stop tombe pendant l'appel", async () => {
    const arret = new AbortController();
    const { serveur, environnement, url } = await ouvrir(() => ({ json: {} }));
    // Le Stop tombe quand le connecteur lit l'identifiant, qui n'en est pas un : refusé (spec 05).
    const args = {
      get docId() {
        arret.abort();
        return "pas un identifiant";
      },
    };
    const erreur = await grist
      .callTool(
        { url, signal: arret.signal },
        "list_tables",
        args,
        environnement,
      )
      .catch((error: unknown) => error);
    expect(erreur).toBeInstanceOf(PluginRefusedError);
    expect(String(erreur)).toContain("docId doit être l'identifiant");
    expect(serveur.requetes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// SearXNG.
// ---------------------------------------------------------------------------------------------

describe("SearXNG (#379)", () => {
  const avant = process.env.SEARXNG_URL;
  afterEach(() => {
    if (avant === undefined) delete process.env.SEARXNG_URL;
    else process.env.SEARXNG_URL = avant;
  });

  test("une recherche que SearXNG ne rend pas : le Stop coupe l'attente", async () => {
    searxng.resetSearchBudget();
    const vue = atteinte();
    const serveur = await serveurDeTest(() => {
      vue.tenir();
      return "muet";
    });
    process.env.SEARXNG_URL = serveur.origine;
    const rendu = await stopPendant(
      (signal) =>
        searxng.callTool({ url: "builtin://searxng", signal }, "web_search", {
          query: "marchés publics",
        }),
      vue.promesse,
    );
    arrete(rendu);
    expect(serveur.requetes.map((r) => `${r.methode} ${r.chemin}`)).toEqual([
      "POST /search",
    ]);
    await connexionsFermees(serveur);
  });

  test("une recherche déjà arrêtée ne part pas, et ne compte pas parmi celles de la minute", async () => {
    searxng.resetSearchBudget();
    const serveur = await serveurDeTest(() => ({ json: { results: [] } }));
    process.env.SEARXNG_URL = serveur.origine;
    // Un plafond entier de recherches arrêtées avant de partir : aucune n'arrive à SearXNG.
    for (let rang = 0; rang < searxng.SEARCHES_PER_MINUTE; rang++)
      arrete(
        await searxng.callTool(
          { url: "builtin://searxng", signal: AbortSignal.abort() },
          "web_search",
          { query: "marchés publics" },
        ),
      );
    expect(serveur.requetes).toEqual([]);
    // La suivante, pas arrêtée, a encore sa place dans la minute.
    const rendu = await searxng.callTool(
      { url: "builtin://searxng" },
      "web_search",
      { query: "marchés publics" },
    );
    expect(rendu.isError).toBe(false);
    expect(serveur.requetes.map((r) => `${r.methode} ${r.chemin}`)).toEqual([
      "POST /search",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Une carte attend la personne (#1995).
// ---------------------------------------------------------------------------------------------

describe("une autre étape attend la personne (#1995)", () => {
  /** Le même appel, coupé par une carte puis par un Stop : seul le second dit un arrêt du tour. */
  async function lesDeux(
    appel: (
      serveur: Awaited<ReturnType<typeof serveurDeTest>>,
      signal: AbortSignal,
    ) => Promise<unknown>,
  ) {
    const dits: string[] = [];
    for (const raison of [UNE_ETAPE_ATTEND_LA_PERSONNE, undefined]) {
      const vue = atteinte();
      const serveur = await serveurDeTest(() => {
        vue.tenir();
        return "muet";
      });
      const rendu = (await stopPendant(
        (signal) => appel(serveur, signal),
        vue.promesse,
        raison,
      )) as { refusal?: string; text?: string };
      dits.push(rendu.refusal ?? rendu.text ?? String(rendu));
      await connexionsFermees(serveur);
    }
    expect(dits[0]).toBe(APPEL_COUPE_PAR_UNE_ATTENTE);
    expect(dits[1]).toContain(ARRETE);
  }

  test("Fichiers, un dépôt dans un dossier, avant sa carte", async () => {
    await lesDeux((serveur, signal) => {
      const environnement = laSuite(serveur);
      const url = laSuiteDriveFor(environnement)?.driveApiUrl ?? "";
      return fichiers.readBeforeApproval(
        "upload_file",
        { filename: "notes.md", content: "Notes", folderId: DOSSIER },
        async () => ({ url, token: JETON, signal }),
        environnement,
      );
    });
  });

  test("Docs, une création sous un document, avant sa carte", async () => {
    await lesDeux((serveur, signal) => {
      const environnement = laSuite(serveur);
      const url = laSuiteFor(environnement)?.docsApiUrl ?? "";
      return docs.readBeforeApproval(
        "create_document",
        { title: "Compte rendu", parentId: DOCUMENT },
        async () => ({ url, token: JETON, signal }),
        environnement,
      );
    });
  });

  test("une lecture : une recherche dans Docs", async () => {
    await lesDeux((serveur, signal) => {
      const environnement = laSuite(serveur);
      const url = laSuiteFor(environnement)?.docsApiUrl ?? "";
      return docs.callTool(
        { url, token: JETON, signal },
        "search_documents",
        { query: "budget" },
        environnement,
      );
    });
  });

  test("un appel qui n'est pas encore parti, messagerie comprise", () => {
    const attente = AbortSignal.abort(UNE_ETAPE_ATTEND_LA_PERSONNE);
    // Le signal d'une requête joint celui du tour à son délai : la raison y reste.
    const joint = AbortSignal.any([attente, new AbortController().signal]);
    for (const signal of [attente, joint]) {
      expect(appelArrete("Grist", signal).text).toBe(
        APPEL_COUPE_PAR_UNE_ATTENTE,
      );
      expect(messagerieAnnulee(signal).text).toBe(APPEL_COUPE_PAR_UNE_ATTENTE);
    }
    expect(appelArrete("Grist", AbortSignal.abort()).text).toContain(ARRETE);
    expect(messagerieAnnulee(AbortSignal.abort()).text).toContain(
      "L'appel a été annulé avant d'aboutir",
    );
  });
});
