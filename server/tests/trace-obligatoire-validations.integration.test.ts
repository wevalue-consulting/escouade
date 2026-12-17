// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, dixième lot) : les réglages et les règles des validations suivent la règle de #549.
 *
 * - **Changements**, écrits dans leur transaction, 503 `audit.write_failed` si le registre refuse, et
 *   rien n'est fait : un réglage qui ouvre (relâcher la vigilance, couper la relecture automatique,
 *   autoriser les commandes de l'ordinateur, rouvrir une catégorie, rendre ou couper les règles
 *   personnelles des membres : coupées, leurs retenues tombent aussi), entier avec ce qu'il ferme en
 *   même temps ; poser une règle, personnelle ou d'équipe ; la modifier, sauf quand elle ne fait que
 *   se resserrer ; révoquer une règle d'équipe qui demande, laisse la main ou n'autorise que ce qui
 *   est demandé (elle retenait une action) ; enregistrer des règles d'équipe depuis une phrase
 *   (`/batch`) ; enregistrer ou retirer les consignes de la relecture automatique. Ces deux dernières
 *   routes étaient déjà dans leur transaction, mais répondaient 500.
 * - **Gestes d'arrêt**, faits même registre en panne, leur ligne au mieux
 *   (`approval-audit-write-failed`), comptée dans la réponse (`notRecorded`) : un réglage qui ne fait
 *   que fermer, resserrer une règle sans rien changer d'autre, révoquer une règle d'équipe qui
 *   autorise, retirer un accord donné pour une conversation. Les demandes en attente qu'un changement
 *   retire (`approval.withdrawn`) aussi, au journal seulement.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne de
 * `PANNE`, et les seules lignes `approval.withdrawn` de `RETRAIT`. `TEMOIN` écrit tout. Il est retiré
 * à la fin, comme les réglages d'équipe, remis tels qu'ils étaient.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createReviewerGuidanceRoutes } from "../src/approvals/reviewer-guidance";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalRuleDraftRoutes } from "../src/approvals/rule-translate";
import type { RuleVocabulary } from "../src/approvals/rule-vocabulary";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  approvalConversationGrants,
  approvalPreferences,
  approvalRequests,
  approvalRules,
  approvalTeamRules,
  approvalTeamSettings,
  auditEvents,
} from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test909j-panne-${suffixe}`;
/** Le registre ne refuse que ses lignes des demandes retirées (`approval.withdrawn`). */
const RETRAIT = `test909j-retrait-${suffixe}`;
/** Le registre écrit tout. */
const TEMOIN = `test909j-temoin-${suffixe}`;
const PERSONNES = [PANNE, RETRAIT, TEMOIN];
const FONCTION = `test909j_registre_${suffixe}`;
/** Une application à soi, que rien d'autre ne vise : ses règles ne touchent aucun autre test. */
const APPLI = `app909j-${suffixe}`;
const OUTIL = `${APPLI}/WRITE_THING`;
const VOCABULAIRE: RuleVocabulary = {
  apps: [
    {
      id: APPLI,
      title: "Application 909",
      tools: [{ name: "WRITE_THING", effect: "write" }],
    },
  ],
  bots: [],
};
/** Ce que le modèle du déploiement lit d'une consigne : une consigne. */
const LECTEUR = async () =>
  JSON.stringify({
    kind: "guidance",
    summary: "Demander avant tout envoi.",
    explanation: "La consigne fait demander avant tout envoi.",
  });

const store = createApprovalStore(database);
const service = createApprovalService(store);
let reglagesDAvant: typeof approvalTeamSettings.$inferSelect | undefined;

const personne = (id: string, role: "user" | "admin" = "user") => ({
  id,
  email: `${id}@example.invalid`,
  name: id,
  image: null,
  role,
});

function as(
  actor: Record<string, unknown>,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", actor as never);
    await next();
  };
}

/** Les trois routeurs des validations, montés dans l'ordre d'`app.ts`. */
function app(qui: string, role: "user" | "admin" = "user") {
  const requireUser = as(personne(qui, role));
  return new Hono()
    .route(
      "/api/approvals/team/rules",
      createApprovalRuleDraftRoutes({
        requireUser,
        service,
        vocabulary: async () => VOCABULAIRE,
      }),
    )
    .route(
      "/api/approvals/team/guidance",
      createReviewerGuidanceRoutes({ requireUser, service, complete: LECTEUR }),
    )
    .route("/api/approvals", createApprovalRoutes(service, requireUser));
}

const envoyer = (
  qui: string,
  methode: string,
  chemin: string,
  corps?: unknown,
  role: "user" | "admin" = "user",
) =>
  app(qui, role).request(`http://t/api/approvals${chemin}`, {
    method: methode,
    headers: { "content-type": "application/json" },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });

/** Ce que le serveur écrit à son journal pendant `geste`. */
async function journal<T>(
  geste: () => T | Promise<T>,
): Promise<{ resultat: T; lignes: string }> {
  const lignes: string[] = [];
  const avant = console.error;
  console.error = (...args: unknown[]) => {
    lignes.push(args.map(String).join(" "));
  };
  try {
    return { resultat: await geste(), lignes: lignes.join("\n") };
  } finally {
    console.error = avant;
  }
}

async function refusee(reponse: Response) {
  expect(reponse.status).toBe(503);
  expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
}

async function preferencesDe(qui: string) {
  const [row] = await database
    .select()
    .from(approvalPreferences)
    .where(eq(approvalPreferences.ownerUserId, qui));
  return row;
}

async function poserPreferences(
  qui: string,
  valeurs: {
    enabled: boolean;
    autoReview: boolean;
    hostCommands: "ask" | "allow" | "never";
  },
) {
  await database
    .insert(approvalPreferences)
    .values({ ownerUserId: qui, ...valeurs })
    .onConflictDoUpdate({
      target: approvalPreferences.ownerUserId,
      set: valeurs,
    });
}

/** Les réglages de l'équipe, posés directement, sans passer par la route qu'on essaie. */
async function poserReglagesDEquipe(valeurs: {
  enforceAutoReview: boolean;
  customRulesEnabled: boolean;
  hostCommandsCap: "ask" | "allow" | "never";
  actionKinds: Record<string, string>;
}) {
  await database
    .insert(approvalTeamSettings)
    .values({ id: "team", ...valeurs })
    .onConflictDoUpdate({ target: approvalTeamSettings.id, set: valeurs });
}

async function reglagesDEquipe() {
  const [row] = await database
    .select()
    .from(approvalTeamSettings)
    .where(eq(approvalTeamSettings.id, "team"));
  return row;
}

async function reglePersonnelle(
  qui: string,
  behaviour: "allow" | "ask" | "hand_off" | "pre_approved",
) {
  const id = randomUUID();
  await database.insert(approvalRules).values({
    id,
    ownerUserId: qui,
    botId: "*",
    toolRef: OUTIL,
    effect: "write",
    scope: APPLI,
    behaviour,
  });
  return id;
}

async function regleDEquipe(
  qui: string,
  behaviour: "allow" | "ask" | "hand_off" | "pre_approved",
) {
  const id = randomUUID();
  await database.insert(approvalTeamRules).values({
    id,
    createdBy: qui,
    botId: "*",
    toolRef: OUTIL,
    effect: "write",
    scope: APPLI,
    behaviour,
  });
  return id;
}

const regleDEquipeLue = async (id: string) =>
  (
    await database
      .select()
      .from(approvalTeamRules)
      .where(eq(approvalTeamRules.id, id))
  )[0];

const reglePersonnelleLue = async (id: string) =>
  (
    await database.select().from(approvalRules).where(eq(approvalRules.id, id))
  )[0];

/** Une demande en attente, posée sans la porte, que rien ne décide : l'action ne vise que l'essai. */
async function demandeEnAttente(qui: string) {
  const id = randomUUID();
  const toolCallId = randomUUID();
  await database.insert(approvalRequests).values({
    id,
    ownerUserId: qui,
    runId: randomUUID(),
    toolCallId,
    actionDigest: `empreinte-${toolCallId}`,
    action: {
      actorId: qui,
      botId: "agent-909j",
      toolRef: OUTIL,
      effect: "write",
      scope: APPLI,
      args: {},
      target: {},
      threadId: `fil-909j-${toolCallId}`,
    } as never,
    status: "pending",
  });
  return id;
}

/** Les lignes écrites au registre par `qui`, de ce type. */
const lignesDe = (qui: string, eventType: string) =>
  database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorUserId, qui),
        eq(auditEvents.eventType, eventType),
      ),
    );

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  [reglagesDAvant] = await database
    .select()
    .from(approvalTeamSettings)
    .where(eq(approvalTeamSettings.id, "team"));
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${RETRAIT}' and new.event_type = 'approval.withdrawn' then
          raise exception 'registre en panne pour les demandes retirées (test #909)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
});

afterAll(async () => {
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  await database
    .delete(approvalTeamSettings)
    .where(eq(approvalTeamSettings.id, "team"));
  if (reglagesDAvant)
    await database.insert(approvalTeamSettings).values(reglagesDAvant);
  await database
    .delete(approvalTeamRules)
    .where(eq(approvalTeamRules.toolRef, OUTIL));
  const demandes = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, PERSONNES));
  if (demandes.length)
    await database.delete(workItems).where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(
          workItems.key,
          demandes.map(({ id }) => id),
        ),
      ),
    );
  // Les préférences, règles, accords et demandes partent avec leurs personnes (cascade).
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

describe("les réglages d'une personne (#909, dixième lot)", () => {
  test("relâcher la vigilance, registre en panne : 503 audit.write_failed, et la vigilance reste", async () => {
    await poserPreferences(PANNE, {
      enabled: true,
      autoReview: false,
      hostCommands: "ask",
    });
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "PATCH", "/preferences", { enabled: false }),
    );
    // Avant (dixième lot) : 500, et la vigilance coupée sans ligne.
    await refusee(reponse);
    expect((await preferencesDe(PANNE))?.enabled).toBe(true);
    expect(lignes).toContain("changement-refuse-sans-trace");
    expect(lignes).toContain("approval.settings_changed");
  });

  test("couper la relecture automatique, registre en panne : 503, et elle reste", async () => {
    await poserPreferences(PANNE, {
      enabled: false,
      autoReview: true,
      hostCommands: "ask",
    });
    await refusee(
      await journal(() =>
        envoyer(PANNE, "PATCH", "/preferences", { autoReview: false }),
      ).then(({ resultat }) => resultat),
    );
    expect((await preferencesDe(PANNE))?.autoReview).toBe(true);
  });

  test("autoriser les commandes de son ordinateur, registre en panne : 503, et elles demandent encore", async () => {
    await poserPreferences(PANNE, {
      enabled: false,
      autoReview: false,
      hostCommands: "ask",
    });
    await refusee(
      await journal(() =>
        envoyer(PANNE, "PATCH", "/preferences", { hostCommands: "allow" }),
      ).then(({ resultat }) => resultat),
    );
    expect((await preferencesDe(PANNE))?.hostCommands).toBe("ask");
  });

  test("un réglage qui ferme et un qui ouvre ensemble, registre en panne : 503, ni l'un ni l'autre", async () => {
    await poserPreferences(PANNE, {
      enabled: false,
      autoReview: false,
      hostCommands: "ask",
    });
    await refusee(
      await journal(() =>
        envoyer(PANNE, "PATCH", "/preferences", {
          enabled: true,
          hostCommands: "allow",
        }),
      ).then(({ resultat }) => resultat),
    );
    expect(await preferencesDe(PANNE)).toMatchObject({
      enabled: false,
      hostCommands: "ask",
    });
  });

  test("activer la vigilance, registre en panne : faite, et la ligne manquée comptée", async () => {
    await poserPreferences(PANNE, {
      enabled: false,
      autoReview: false,
      hostCommands: "ask",
    });
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "PATCH", "/preferences", {
        enabled: true,
        autoReview: true,
        hostCommands: "never",
      }),
    );
    // Avant (dixième lot) : 500, pour un geste fait.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      enabled: true,
      autoReview: true,
      hostCommands: "never",
      notRecorded: 1,
    });
    expect(await preferencesDe(PANNE)).toMatchObject({
      enabled: true,
      autoReview: true,
      hostCommands: "never",
    });
    expect(lignes).toContain("approval-audit-write-failed");
  });

  test("relâcher la vigilance retire ses demandes en attente, même quand le registre refuse leur ligne", async () => {
    await poserPreferences(RETRAIT, {
      enabled: true,
      autoReview: false,
      hostCommands: "ask",
    });
    const demande = await demandeEnAttente(RETRAIT);
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(RETRAIT, "PATCH", "/preferences", { enabled: false }),
    );
    // Avant (dixième lot) : 500, la vigilance coupée et la demande retirée.
    expect(reponse.status).toBe(200);
    const corps = await reponse.json();
    expect(corps).toMatchObject({ enabled: false });
    // Une demande retirée n'est pas comptée : c'est la suite du changement, qui a sa ligne.
    expect(corps).not.toHaveProperty("notRecorded");
    const [lue] = await database
      .select({ status: approvalRequests.status })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, demande));
    expect(lue?.status).toBe("denied");
    expect(lignes).toContain("approval-audit-write-failed");
    expect(lignes).toContain("approval.withdrawn");
    expect(await lignesDe(RETRAIT, "approval.settings_changed")).toHaveLength(
      1,
    );
  });

  test("relâcher la vigilance, registre en marche : faite, avec sa ligne", async () => {
    await poserPreferences(TEMOIN, {
      enabled: true,
      autoReview: false,
      hostCommands: "ask",
    });
    const reponse = await envoyer(TEMOIN, "PATCH", "/preferences", {
      enabled: false,
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).not.toHaveProperty("notRecorded");
    expect((await preferencesDe(TEMOIN))?.enabled).toBe(false);
    const lignes = await lignesDe(TEMOIN, "approval.settings_changed");
    expect(lignes.map(({ payload }) => payload.changed)).toContainEqual({
      enabled: false,
    });
  });
});

describe("les règles d'une personne (#909, dixième lot)", () => {
  beforeAll(async () => {
    await poserReglagesDEquipe({
      enforceAutoReview: false,
      customRulesEnabled: true,
      hostCommandsCap: "allow",
      actionKinds: {},
    });
    await poserPreferences(PANNE, {
      enabled: false,
      autoReview: false,
      hostCommands: "ask",
    });
  });

  test("poser une règle, registre en panne : 503, et rien n'est posé", async () => {
    const { resultat: reponse } = await journal(() =>
      envoyer(PANNE, "POST", "/rules", {
        toolRef: OUTIL,
        scope: APPLI,
        effect: "write",
        behaviour: "allow",
      }),
    );
    // Avant (dixième lot) : 500, et la règle posée sans ligne.
    await refusee(reponse);
    expect(
      await database
        .select({ id: approvalRules.id })
        .from(approvalRules)
        .where(
          and(
            eq(approvalRules.ownerUserId, PANNE),
            eq(approvalRules.toolRef, OUTIL),
          ),
        ),
    ).toEqual([]);
  });

  test("élargir une règle, registre en panne : 503, et elle reste", async () => {
    const id = await reglePersonnelle(PANNE, "allow");
    await refusee(
      (
        await journal(() =>
          envoyer(PANNE, "PATCH", `/rules/${id}`, { scope: "*" }),
        )
      ).resultat,
    );
    expect((await reglePersonnelleLue(id))?.scope).toBe(APPLI);
  });

  test("relâcher une règle (demander → autoriser), registre en panne : 503, et elle demande encore", async () => {
    const id = await reglePersonnelle(PANNE, "ask");
    await refusee(
      (
        await journal(() =>
          envoyer(PANNE, "PATCH", `/rules/${id}`, { behaviour: "allow" }),
        )
      ).resultat,
    );
    expect((await reglePersonnelleLue(id))?.behaviour).toBe("ask");
  });

  test("resserrer une règle (autoriser → demander), registre en panne : faite, la ligne manquée comptée", async () => {
    const id = await reglePersonnelle(PANNE, "allow");
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "PATCH", `/rules/${id}`, { behaviour: "ask" }),
    );
    // Avant (dixième lot) : 500, pour un geste fait.
    expect(reponse.status).toBe(200);
    const corps = await reponse.json();
    expect(corps).toMatchObject({
      rule: { id, behaviour: "ask" },
      notRecorded: 1,
    });
    expect(corps.rule).not.toHaveProperty("notRecorded");
    expect((await reglePersonnelleLue(id))?.behaviour).toBe("ask");
    expect(lignes).toContain("approval-audit-write-failed");
  });

  test("resserrer une règle et changer ce qu'elle vise, registre en panne : 503, rien n'est changé", async () => {
    // Chacun des quatre motifs à son tour : un seul changé suffit à faire du tout un changement.
    const autres = {
      botId: "agent-909j-autre",
      toolRef: `${APPLI}/OTHER_THING`,
      effect: "*",
      scope: "*",
    } as const;
    for (const [motif, valeur] of Object.entries(autres)) {
      const id = await reglePersonnelle(PANNE, "allow");
      const avant = await reglePersonnelleLue(id);
      await refusee(
        (
          await journal(() =>
            envoyer(PANNE, "PATCH", `/rules/${id}`, {
              behaviour: "hand_off",
              [motif]: valeur,
            }),
          )
        ).resultat,
      );
      expect(await reglePersonnelleLue(id)).toEqual(avant);
    }
  });

  test("retirer un accord donné pour une conversation, registre en panne : fait, la ligne manquée comptée", async () => {
    const demande = await demandeEnAttente(PANNE);
    const accord = randomUUID();
    await database.insert(approvalConversationGrants).values({
      id: accord,
      ownerUserId: PANNE,
      threadId: `fil-909j-accord-${suffixe}`,
      approvalId: demande,
      botId: "agent-909j",
      toolRef: OUTIL,
      effect: "write",
      scope: APPLI,
    });
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "DELETE", `/conversation-grants/${accord}`),
    );
    // Avant (dixième lot) : 500, pour un accord retiré.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ revoked: true, notRecorded: 1 });
    const [lu] = await database
      .select({ revokedAt: approvalConversationGrants.revokedAt })
      .from(approvalConversationGrants)
      .where(eq(approvalConversationGrants.id, accord));
    expect(lu?.revokedAt).not.toBeNull();
    expect(lignes).toContain("approval-audit-write-failed");
  });
});

describe("les réglages de l'équipe (#909, dixième lot)", () => {
  const changer = (corps: unknown) =>
    journal(() => envoyer(PANNE, "PATCH", "/team", corps, "admin"));

  test("rendre aux membres leurs règles personnelles, registre en panne : 503, et elles restent coupées", async () => {
    await poserReglagesDEquipe({
      enforceAutoReview: false,
      customRulesEnabled: false,
      hostCommandsCap: "ask",
      actionKinds: {},
    });
    await refusee((await changer({ customRulesEnabled: true })).resultat);
    expect((await reglagesDEquipe())?.customRulesEnabled).toBe(false);
  });

  test("couper les règles personnelles des membres, registre en panne : 503, et elles restent", async () => {
    // Coupées, leurs retenues tombent avec leurs autorisations : « Demander », « Vous laisser la
    // main ». Couper ouvre donc aussi.
    await poserReglagesDEquipe({
      enforceAutoReview: false,
      customRulesEnabled: true,
      hostCommandsCap: "ask",
      actionKinds: {},
    });
    await refusee((await changer({ customRulesEnabled: false })).resultat);
    expect((await reglagesDEquipe())?.customRulesEnabled).toBe(true);
  });

  test("rouvrir une catégorie (« Demander » par défaut → « Les membres choisissent »), registre en panne : 503", async () => {
    await poserReglagesDEquipe({
      enforceAutoReview: false,
      customRulesEnabled: true,
      hostCommandsCap: "ask",
      actionKinds: {},
    });
    await refusee(
      (await changer({ actionKinds: { sending: "open" } })).resultat,
    );
    expect((await reglagesDEquipe())?.actionKinds).toEqual({});
  });

  test("ne plus imposer la relecture automatique, registre en panne : 503, et elle reste imposée", async () => {
    await poserReglagesDEquipe({
      enforceAutoReview: true,
      customRulesEnabled: true,
      hostCommandsCap: "ask",
      actionKinds: {},
    });
    await refusee((await changer({ enforceAutoReview: false })).resultat);
    expect((await reglagesDEquipe())?.enforceAutoReview).toBe(true);
  });

  test("relever le plafond des commandes, registre en panne : 503", async () => {
    await poserReglagesDEquipe({
      enforceAutoReview: false,
      customRulesEnabled: true,
      hostCommandsCap: "never",
      actionKinds: {},
    });
    await refusee((await changer({ hostCommandsCap: "ask" })).resultat);
    expect((await reglagesDEquipe())?.hostCommandsCap).toBe("never");
  });

  test("ne faire que fermer, registre en panne : fait, la ligne manquée comptée", async () => {
    await poserReglagesDEquipe({
      enforceAutoReview: false,
      customRulesEnabled: true,
      hostCommandsCap: "allow",
      actionKinds: { deleting: "open" },
    });
    const { resultat: reponse, lignes } = await changer({
      enforceAutoReview: true,
      hostCommandsCap: "never",
      actionKinds: { sending: "hand_off", deleting: "ask" },
    });
    // Avant (dixième lot) : 500, pour un geste fait.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      enforceAutoReview: true,
      customRulesEnabled: true,
      hostCommandsCap: "never",
      actionKinds: { sending: "hand_off", deleting: "ask" },
      notRecorded: 1,
    });
    expect(await reglagesDEquipe()).toMatchObject({
      enforceAutoReview: true,
      customRulesEnabled: true,
      hostCommandsCap: "never",
      actionKinds: { sending: "hand_off", deleting: "ask" },
    });
    expect(lignes).toContain("approval-audit-write-failed");
  });
});

describe("les règles de l'équipe (#909, dixième lot)", () => {
  test("poser une règle d'équipe, registre en panne : 503, et rien n'est posé", async () => {
    const { resultat: reponse } = await journal(() =>
      envoyer(
        PANNE,
        "POST",
        "/team/rules",
        {
          toolRef: OUTIL,
          scope: APPLI,
          effect: "write",
          behaviour: "allow",
        },
        "admin",
      ),
    );
    await refusee(reponse);
    expect(
      await database
        .select({ id: approvalTeamRules.id })
        .from(approvalTeamRules)
        .where(eq(approvalTeamRules.createdBy, PANNE)),
    ).toEqual([]);
  });

  test("changer la cible d'une règle d'équipe, ou la relâcher, registre en panne : 503, et elle reste", async () => {
    const id = await regleDEquipe(TEMOIN, "ask");
    await refusee(
      (
        await journal(() =>
          envoyer(PANNE, "PATCH", `/team/rules/${id}`, { scope: "*" }, "admin"),
        )
      ).resultat,
    );
    // Relâcher (demander → n'autoriser que ce qui est demandé) est refusé aussi.
    await refusee(
      (
        await journal(() =>
          envoyer(
            PANNE,
            "PATCH",
            `/team/rules/${id}`,
            { behaviour: "pre_approved" },
            "admin",
          ),
        )
      ).resultat,
    );
    expect(await regleDEquipeLue(id)).toMatchObject({
      behaviour: "ask",
      scope: APPLI,
    });
  });

  test("resserrer une règle d'équipe (autoriser → laisser la main), registre en panne : faite, comptée", async () => {
    const id = await regleDEquipe(TEMOIN, "allow");
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(
        PANNE,
        "PATCH",
        `/team/rules/${id}`,
        { behaviour: "hand_off" },
        "admin",
      ),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      rule: { id, behaviour: "hand_off" },
      notRecorded: 1,
    });
    expect((await regleDEquipeLue(id))?.behaviour).toBe("hand_off");
    expect(lignes).toContain("approval-audit-write-failed");
  });

  test("révoquer une règle d'équipe qui autorise, registre en panne : faite, comptée", async () => {
    const id = await regleDEquipe(TEMOIN, "allow");
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "DELETE", `/team/rules/${id}`, undefined, "admin"),
    );
    // Avant (dixième lot) : 500, pour une règle révoquée.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ revoked: true, notRecorded: 1 });
    expect((await regleDEquipeLue(id))?.revokedAt).not.toBeNull();
    expect(lignes).toContain("approval-audit-write-failed");
  });

  test("révoquer une règle d'équipe qui demande, registre en panne : 503, et elle tient", async () => {
    for (const behaviour of ["ask", "hand_off", "pre_approved"] as const) {
      const id = await regleDEquipe(TEMOIN, behaviour);
      await refusee(
        (
          await journal(() =>
            envoyer(PANNE, "DELETE", `/team/rules/${id}`, undefined, "admin"),
          )
        ).resultat,
      );
      expect((await regleDEquipeLue(id))?.revokedAt).toBeNull();
    }
  });

  test("enregistrer des règles d'équipe depuis une phrase, registre en panne : 503, et rien n'est posé", async () => {
    const { resultat: reponse } = await journal(() =>
      envoyer(
        PANNE,
        "POST",
        "/team/rules/batch",
        {
          rules: [
            {
              botId: "*",
              toolRef: OUTIL,
              effect: "write",
              scope: APPLI,
              behaviour: "ask",
            },
          ],
          authoring: { source: "english", text: "Ask before writing." },
        },
        "admin",
      ),
    );
    // Avant (dixième lot) : 500, rien de posé non plus.
    await refusee(reponse);
    expect(
      await database
        .select({ id: approvalTeamRules.id })
        .from(approvalTeamRules)
        .where(eq(approvalTeamRules.createdBy, PANNE)),
    ).toEqual([]);
  });

  test("registre en marche : poser puis révoquer une règle d'équipe qui autorise, avec leurs lignes", async () => {
    const pose = await envoyer(
      TEMOIN,
      "POST",
      "/team/rules",
      { toolRef: OUTIL, scope: APPLI, effect: "write", behaviour: "allow" },
      "admin",
    );
    expect(pose.status).toBe(201);
    const { rule } = (await pose.json()) as { rule: { id: string } };
    const retrait = await envoyer(
      TEMOIN,
      "DELETE",
      `/team/rules/${rule.id}`,
      undefined,
      "admin",
    );
    expect(await retrait.json()).toEqual({ revoked: true });
    const lignes = await lignesDe(TEMOIN, "approval.rule_changed");
    expect(
      lignes
        .filter(({ payload }) => JSON.stringify(payload).includes(rule.id))
        .map(({ payload }) => payload.change),
    ).toEqual(expect.arrayContaining(["created", "revoked"]));
  });
});

describe("les consignes de la relecture automatique (#909, dixième lot)", () => {
  const CONSIGNE = `Demander avant tout envoi (essai ${suffixe}).`;
  beforeAll(async () => {
    await database
      .insert(approvalTeamSettings)
      .values({ id: "team", reviewerGuidance: CONSIGNE })
      .onConflictDoUpdate({
        target: approvalTeamSettings.id,
        set: { reviewerGuidance: CONSIGNE },
      });
  });

  test("retirer les consignes, registre en panne : 503, et elles restent", async () => {
    const { resultat: reponse } = await journal(() =>
      envoyer(PANNE, "DELETE", "/team/guidance", undefined, "admin"),
    );
    // Avant (dixième lot) : 500, rien de changé non plus.
    await refusee(reponse);
    expect((await reglagesDEquipe())?.reviewerGuidance).toBe(CONSIGNE);
  });

  test("enregistrer d'autres consignes, registre en panne : 503, et les anciennes restent", async () => {
    const { resultat: reponse } = await journal(() =>
      envoyer(
        PANNE,
        "PUT",
        "/team/guidance",
        { text: "Demander avant toute suppression." },
        "admin",
      ),
    );
    await refusee(reponse);
    expect((await reglagesDEquipe())?.reviewerGuidance).toBe(CONSIGNE);
  });
});
