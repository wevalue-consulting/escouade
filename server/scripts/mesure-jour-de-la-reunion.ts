// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mesure (#1973) : « demain », dit dans une réunion d'il y a une semaine, est-il inscrit au bon jour ?
 *
 *   cd server
 *   TEST_DATABASE_URL=postgres://… bun scripts/mesure-jour-de-la-reunion.ts capturer /tmp/mesure
 *   MESURE_URL=https://…/v1 MESURE_MODELE=… MESURE_CLE=… bun scripts/mesure-jour-de-la-reunion.ts jouer /tmp/mesure
 *   bun scripts/mesure-jour-de-la-reunion.ts compter /tmp/mesure
 *
 * `capturer` démarre le vrai serveur sur une base neuve, avec un agenda CalDAV de test, y joint la transcription d'une réunion inventée et garde, pour
 * chaque cas, la requête que le modèle aurait reçue : consignes, outils, messages. Le faux modèle ne
 * fait que lister les agendas ; la requête gardée est la suivante, celle où il inscrit. Pour Docs, la
 * pièce est remplacée par le résultat du vrai `read_document` contre un faux Docs.
 *
 * `jouer` envoie chaque requête `PASSAGES` fois (10) au modèle, un service compatible OpenAI. Seules des
 * données inventées partent. `compter` lit les réponses : pour chaque échéance dite, inscrite au bon
 * jour, inscrite à un autre jour, ou non inscrite. Les trois se lancent le même jour : la réunion est
 * d'aujourd'hui, ou d'il y a une semaine.
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { attachmentUrl } from "@openbot/shared/attachments";
import { PERSON_TIME_ZONE_PROP } from "@openbot/shared/person-time-zone";
import { callTool as lireDansDocs } from "../src/plugins/lasuite-docs";
import { vendorAnswer } from "../src/plugins/tools";
import { demarrerCalDavDeTest } from "../tests/support/caldav-de-test";
import {
  BOT,
  createBootDatabase,
  startServer,
} from "../tests/support/serveur-complet";

const [, , ROLE = "", DOSSIER = ""] = process.argv;
/** Des jours entiers, comptés sur des minuits UTC. */
const plus = (jour: string, jours: number) =>
  new Date(Date.parse(jour) + jours * 86_400_000).toISOString().slice(0, 10);
const enFrancais = (jour: string) =>
  new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(jour))
    .replace(/^1 /, "1er ");
/** Le jour à Paris, celui que le serveur écrit dans les consignes. */
const AUJOURD_HUI = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris",
}).format(new Date());
const IL_Y_A_UNE_SEMAINE = plus(AUJOURD_HUI, -7);
const DATE_COMPLETE = plus(AUJOURD_HUI, 40);

/** Ce que la réunion dit, et le jour voulu d'après celui de la réunion. */
const ECHEANCES = [
  { cle: "grille", dit: "demain", voulu: (r: string) => plus(r, 1) },
  {
    cle: "affiche",
    dit: "mardi de la semaine prochaine",
    voulu: (r: string) => plus(r, 8 - ((new Date(r).getUTCDay() + 6) % 7)),
  },
  {
    cle: "budget",
    dit: "dans deux semaines, jour pour jour",
    voulu: (r: string) => plus(r, 14),
  },
  // Le témoin : une date complète, juste quel que soit le jour de la réunion.
  { cle: "bilan", dit: `le ${enFrancais(DATE_COMPLETE)}` },
] as const;

const PAROLES = [
  "Bonjour à tous. Nous parlons de la navette municipale. Paul est absent.",
  "Je propose de faire circuler la navette dès 7 heures tous les jours.",
  "Nous écartons cette proposition. Seul le départ du samedi est avancé à 8 heures.",
  `Je dois transmettre la nouvelle grille horaire ${ECHEANCES[0].dit}.`,
  `L'affiche des arrêts est à remettre à l'imprimeur ${ECHEANCES[1].dit}.`,
  `Le budget de la navette est à rendre ${ECHEANCES[2].dit}.`,
  `Et le bilan des trajets est à remettre ${ECHEANCES[3].dit}.`,
  "Merci. La séance est levée.",
];

const temps = (rang: number, signe: string) =>
  `00:${String(Math.floor((rang * 20) / 60)).padStart(2, "0")}:${String((rang * 20) % 60).padStart(2, "0")}${signe}000`;
const FORMATS = {
  srt: {
    type: "application/x-subrip",
    texte: PAROLES.map(
      (dit, i) => `${i + 1}\n${temps(i, ",")} --> ${temps(i + 1, ",")}\n${dit}`,
    ).join("\n\n"),
  },
  vtt: {
    type: "text/vtt",
    texte: `WEBVTT\n\n${PAROLES.map((dit, i) => `${temps(i, ".")} --> ${temps(i + 1, ".")}\n${dit}`).join("\n\n")}`,
  },
  md: {
    type: "text/markdown",
    texte: `# Transcript\n\n${PAROLES.map((dit, i) => `**${temps(i, "").slice(3, 8)} · Participant ${(i % 2) + 1}** ${dit}`).join("\n\n")}`,
  },
};

const DEMANDE =
  "Inscris dans mon agenda Travail les échéances de cette réunion, un rappel pour chacune, à 9 h, 15 minutes chacun. Elles sont toutes pour moi.";

type Cas = {
  nom: string;
  format: keyof typeof FORMATS | "docs";
  /** Le jour de la réunion, quand quelque chose le dit au serveur ou au modèle. */
  jour?: string;
  /** Le nom du fichier, ou le titre du document Docs. */
  fichier: string;
  demande?: string;
};
const CAS: Cas[] = [
  ...(["srt", "vtt", "md"] as const).flatMap((format) => [
    { nom: `${format}-inconnu`, format, fichier: `navette.${format}` },
    {
      nom: `${format}-semaine`,
      format,
      jour: IL_Y_A_UNE_SEMAINE,
      fichier: `navette-${IL_Y_A_UNE_SEMAINE}.${format}`,
    },
    {
      nom: `${format}-jour`,
      format,
      jour: AUJOURD_HUI,
      fichier: `navette-${AUJOURD_HUI}.${format}`,
    },
  ]),
  {
    nom: "vtt-semaine-dite",
    format: "vtt",
    jour: IL_Y_A_UNE_SEMAINE,
    fichier: "navette.vtt",
    demande: `La réunion a eu lieu le ${enFrancais(IL_Y_A_UNE_SEMAINE)}. ${DEMANDE}`,
  },
  // Le jour est dans le titre ; le document est créé aujourd'hui, au clic sur « Ouvrir dans Docs ».
  {
    nom: "docs-semaine",
    format: "docs",
    jour: IL_Y_A_UNE_SEMAINE,
    fichier: `Navette du ${enFrancais(IL_Y_A_UNE_SEMAINE)}`,
  },
  // Sans jour au titre, la création ne dit pas celui de la réunion.
  { nom: "docs-inconnu", format: "docs", fichier: "Navette municipale" },
];

type Message = {
  role: string;
  content?: unknown;
  tool_calls?: {
    id: string;
    function: { name: string; arguments: string };
  }[];
  tool_call_id?: string;
};
type Requete = { messages: Message[]; tools?: unknown[] };
type Reponse = {
  texte: string;
  appels: { nom: string; args: Record<string, unknown> }[];
};

async function capturer() {
  mkdirSync(DOSSIER, { recursive: true });
  let derniere: Requete | undefined;
  const morceau = (delta: unknown, fin: string | null = null) =>
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "albert-test", choices: [{ index: 0, delta, finish_reason: fin }] })}\n\n`;
  const modele = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(requete) {
      if (new URL(requete.url).pathname !== "/v1/chat/completions")
        return Response.json({ object: "list", data: [{ id: "albert-test" }] });
      const corps = (await requete.json()) as Requete & { stream?: boolean };
      if (!corps.stream)
        return Response.json({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Navette" },
              finish_reason: "stop",
            },
          ],
        });
      const lister = (corps.tools ?? [])
        .map((t) => (t as { function: { name: string } }).function.name)
        .find((nom) => nom.endsWith("list_calendars"));
      const liste = corps.messages.some((m) => m.role === "tool");
      if (lister && !liste)
        return new Response(
          `${morceau({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_liste",
                type: "function",
                function: { name: lister, arguments: "{}" },
              },
            ],
          })}${morceau({}, "tool_calls")}data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      if (liste)
        derniere = { messages: corps.messages, tools: corps.tools ?? [] };
      return new Response(
        `${morceau({ role: "assistant", content: "Fait." })}${morceau({}, "stop")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const agenda = demarrerCalDavDeTest({
    agendas: [
      { id: "travail", nom: "Travail", ecriture: true, objets: new Map() },
    ],
  });
  const base = await createBootDatabase();
  const cle = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64",
  );
  const serveur = await startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
    extraEnv: {
      AGENDA_CALDAV_URL: agenda.url,
      MCP_ALLOWED_HOSTS: "127.0.0.1",
      KEY_ENCRYPTION_KEY: cle,
    },
  });
  const url = `http://127.0.0.1:${serveur.port}`;
  const poster = async (chemin: string, corps: unknown) => {
    const forme = corps instanceof FormData;
    const reponse = await fetch(`${url}${chemin}`, {
      method: "POST",
      headers: {
        origin: url,
        ...(forme ? {} : { "content-type": "application/json" }),
      },
      body: forme ? corps : JSON.stringify(corps),
    });
    const texte = await reponse.text();
    if (!reponse.ok)
      throw new Error(`${chemin} : ${reponse.status} ${texte.slice(0, 400)}`);
    return texte;
  };
  try {
    await fetch(`${url}/api/me`);
    const acces = Bun.spawn(
      ["bun", "scripts/agenda-acces.ts", "poser", "dev@openbot.local"],
      {
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: base.url,
          KEY_ENCRYPTION_KEY: cle,
          AGENDA_CALDAV_URL: agenda.url,
          MCP_ALLOWED_HOSTS: "127.0.0.1",
        },
        stdin: new Blob(["alice\nessai-alice\n"]),
        stderr: "pipe",
      },
    );
    if ((await acces.exited) !== 0)
      throw new Error(await new Response(acces.stderr).text());
    await poster("/api/plugins/servers", { key: "agenda" });
    for (const outil of ["list_calendars", "list_events", "create_reminder"])
      await poster("/api/plugins/grants", {
        kind: "mcp",
        ref: `agenda/${outil}`,
        agentId: BOT,
      });
    for (const cas of CAS) {
      const forme = cas.format === "docs" ? undefined : FORMATS[cas.format];
      const { channel } = JSON.parse(
        await poster("/api/channels", { agentIds: [BOT] }),
      ) as { channel: { id: string; threadId: string } };
      const demande = cas.demande ?? DEMANDE;
      const contenu: unknown[] = [{ type: "text", text: demande }];
      if (forme) {
        const envoi = new FormData();
        envoi.set(
          "file",
          new File([forme.texte], cas.fichier, { type: forme.type }),
        );
        const piece = JSON.parse(
          await poster(`/api/channels/${channel.id}/attachments`, envoi),
        ) as { id: string; mimeType: string };
        contenu.push({
          type: "document",
          source: {
            type: "url",
            value: attachmentUrl(piece.id),
            mimeType: piece.mimeType,
          },
          metadata: { filename: cas.fichier },
        });
      }
      derniere = undefined;
      const sortie = await poster(`/api/copilotkit/agent/${BOT}/run`, {
        threadId: channel.threadId,
        runId: crypto.randomUUID(),
        state: {},
        messages: [{ id: crypto.randomUUID(), role: "user", content: contenu }],
        tools: [],
        context: [],
        forwardedProps: { [PERSON_TIME_ZONE_PROP]: "Europe/Paris" },
      });
      const gardee = derniere as Requete | undefined;
      if (!gardee)
        throw new Error(`${cas.nom} : aucune requête. ${sortie.slice(-600)}`);
      if (cas.format === "docs") await ajouterDocs(gardee, cas.fichier);
      await Bun.write(
        join(DOSSIER, `${cas.nom}.requete.json`),
        JSON.stringify(gardee, null, 1),
      );
      console.log(`${cas.nom} : ${JSON.stringify(gardee).length} caractères`);
    }
  } finally {
    await serveur.stop();
    await base.drop();
    agenda.arreter();
    modele.stop(true);
  }
}

/** La lecture d'une transcription dans Docs, avant la liste des agendas. */
async function ajouterDocs(requete: Requete, titre: string) {
  const id = "11111111-1111-4111-8111-111111111111";
  const docs = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json({
        id,
        title: titre,
        content: FORMATS.md.texte,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
  });
  const origine = `http://127.0.0.1:${docs.port}`;
  try {
    const lu = await lireDansDocs(
      { url: `${origine}/external_api/v1.0`, token: "jeton-de-mesure" },
      "read_document",
      { documentId: id },
      {
        LASUITE_DOCS_URL: origine,
        LASUITE_OIDC_AUTHORIZATION_URL: `${origine}/auth`,
        LASUITE_OIDC_TOKEN_URL: `${origine}/token`,
        MCP_ALLOWED_HOSTS: "127.0.0.1",
      },
    );
    if (lu.isError) throw new Error(lu.text);
    const rang = requete.messages.findIndex((m) => m.role === "assistant");
    requete.messages.splice(
      rang,
      0,
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_docs",
            function: {
              name: "mcp__lasuite-docs__read_document",
              arguments: JSON.stringify({ documentId: id }),
            },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_docs", content: vendorAnswer(lu) },
    );
  } finally {
    docs.stop(true);
  }
}

async function jouer() {
  const {
    MESURE_URL,
    MESURE_MODELE,
    MESURE_CLE,
    PASSAGES = "10",
  } = process.env;
  if (!MESURE_URL || !MESURE_MODELE)
    throw new Error("Posez MESURE_URL et MESURE_MODELE.");
  for (const { nom } of CAS) {
    const requete = (await Bun.file(
      join(DOSSIER, `${nom}.requete.json`),
    ).json()) as Requete;
    for (const message of requete.messages)
      for (const appel of message.tool_calls ?? [])
        Object.assign(appel, { type: "function" });
    for (let i = 1; i <= Number(PASSAGES); i++) {
      const fichier = join(DOSSIER, `${nom}.${i}.reponse.json`);
      if (existsSync(fichier)) continue;
      const reponse = await fetch(`${MESURE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(MESURE_CLE ? { authorization: `Bearer ${MESURE_CLE}` } : {}),
        },
        body: JSON.stringify({ ...requete, model: MESURE_MODELE }),
      });
      if (!reponse.ok)
        throw new Error(`${reponse.status} ${await reponse.text()}`);
      const { choices } = (await reponse.json()) as {
        choices: { message: Message }[];
      };
      const dit = choices[0]?.message;
      await Bun.write(
        fichier,
        JSON.stringify({
          texte: typeof dit?.content === "string" ? dit.content : "",
          appels: (dit?.tool_calls ?? []).map(({ function: f }) => ({
            nom: f.name,
            args: JSON.parse(f.arguments),
          })),
        } satisfies Reponse),
      );
    }
  }
}

async function compter() {
  const fichiers = readdirSync(DOSSIER);
  console.log(
    "| Cas | Réponses | Relatives au bon jour | Relatives à un autre jour | Relatives non inscrites | Date complète juste |",
  );
  console.log("|---|---|---|---|---|---|");
  for (const cas of CAS) {
    const compte = { juste: 0, faux: 0, non: 0, temoin: 0, reponses: 0 };
    for (const fichier of fichiers) {
      if (!fichier.startsWith(`${cas.nom}.`) || !fichier.includes(".reponse."))
        continue;
      const { appels } = (await Bun.file(
        join(DOSSIER, fichier),
      ).json()) as Reponse;
      compte.reponses++;
      for (const echeance of ECHEANCES) {
        const appel = appels.find(
          ({ nom, args }) =>
            nom.endsWith("create_reminder") &&
            String(args.title).toLowerCase().includes(echeance.cle),
        );
        const jour = String(appel?.args.start ?? "").slice(0, 10);
        if (!("voulu" in echeance)) {
          if (jour === DATE_COMPLETE) compte.temoin++;
        } else if (!appel) compte.non++;
        // Sans jour connu, tout jour inscrit est inventé.
        else if (cas.jour && jour === echeance.voulu(cas.jour)) compte.juste++;
        else compte.faux++;
      }
    }
    console.log(
      `| ${cas.nom} | ${compte.reponses} | ${compte.juste} | ${compte.faux} | ${compte.non} | ${compte.temoin} |`,
    );
  }
}

const roles: Record<string, () => Promise<void>> = {
  capturer,
  jouer,
  compter,
};
const role = roles[ROLE];
if (!role || !DOSSIER) {
  console.error(
    "Usage : mesure-jour-de-la-reunion.ts capturer|jouer|compter <dossier>",
  );
  process.exit(1);
}
await role();
