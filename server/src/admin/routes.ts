/**
 * `/api/admin/enterprise`: the screen behind Admin > Enterprise controls.
 *
 * Every write is administrator-only, validated, saved with a NOTIFY (see settings-store.ts) and put
 * on the audit trail with who made it. `GET /me` is the one read any signed-in person may make: the
 * capabilities that apply to them, so the app can hide what they may not use.
 *
 * Escouade (#909) : un changement et sa trace s'écrivent dans la même transaction
 * (`trace-obligatoire.ts`). Ouvrir une permission, changer un réglage, poser ou retirer une politique
 * réseau : si le registre refuse la ligne, rien n'est enregistré, et la route répond 503
 * `audit.write_failed`. Fermer une permission, et rendre l'authentification unique obligatoire (avec
 * la fin des sessions ouvertes autrement), sont des gestes d'arrêt : faits même quand le registre
 * est en panne, leur ligne écrite après eux au mieux (`admin-audit-write-failed` au journal).
 */
import { personError } from "@openbot/shared/person-messages";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AuditEventInput } from "../audit";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { scimStatus } from "../auth/scim";
import {
  hasIdentityProvider,
  peopleWithoutSso,
  revokeSessionsWithoutSso,
} from "../auth/sso-required";
import {
  DEFAULT_EGRESS_DESTINATIONS,
  parseEgressRules,
} from "../computer/policy-network";
import { computerToolsRefusedOutright } from "../computer/policy-withheld";
import { mcpServers } from "../db/schema";
import { entreesHorsUe } from "../lieu-des-modeles";
import { parsePageLimit } from "../paging";
import { grantSuspensionEvents } from "../passwords/grants";
import { otelConfigured } from "../telemetry/otel";
import {
  auMieux,
  inscription,
  inscriptions,
  refusSansTrace,
} from "../trace-obligatoire";
import {
  CAPABILITIES,
  CAPABILITY_LABELS,
  DEFAULT_CAPABILITIES,
  isCapability,
  neFaitQueFermer,
} from "./capabilities";
import { ACTION_RECORD_RETENTION_DAYS, enterpriseControls } from "./controls";
import { parseMetricsDays, proactiveMetrics } from "./proactive-metrics";
import {
  type EnterpriseSettings,
  fixedSettingKeys,
  type SuspendedGrants,
} from "./settings-store";

/**
 * Strict readers for the two paged enterprise GETs, matching the shared `parsePageLimit`
 * rule every other paged list follows: a run of digits is clamped into range, anything
 * else is a 400 naming the parameter rather than a silently coerced page.
 *
 * `GET /models/usage?days=` used `Number(raw) || 30`, so `?days=abc`, `?days=12abc`
 * and `?days=` all quietly returned the 30-day view, and `?days=3.9` averaged a
 * fractional window. `GET /actions?limit=` did the same with the 100-row default.
 * Exported pure so the 400 paths are unit-tested without standing up the controls.
 */
export const ENTERPRISE_DAYS_ERROR =
  'Query parameter "days" must be a positive integer.';

export function parseEnterpriseDays(
  raw: string | null,
): { ok: true; days: number } | { ok: false; error: string } {
  if (raw === null || raw.trim() === "") return { ok: true, days: 30 };
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed))
    return { ok: false, error: ENTERPRISE_DAYS_ERROR };
  return {
    ok: true,
    days: Math.min(Math.max(Number.parseInt(trimmed, 10), 1), 365),
  };
}

export function parseEnterpriseActionsLimit(
  raw: string | null,
): { ok: true; limit: number } | { ok: false; error: string } {
  const parsed = parsePageLimit(raw, 500);
  if (!parsed.ok) return parsed;
  return { ok: true, limit: parsed.limit ?? 100 };
}

const capabilityInput = z.strictObject({
  scopeKind: z.enum(["organization", "role", "group"]),
  scopeId: z.string().trim().max(200).default(""),
  capability: z.string(),
  allowed: z.boolean().nullable(),
});

const networkInput = z.strictObject({
  scopeKind: z.enum(["organization", "group"]),
  scopeId: z.string().trim().max(200).default(""),
  mode: z.enum(["allow_all", "defaults_plus_allowlist", "allowlist_only"]),
  rules: z.array(z.unknown()).max(5_000),
  locked: z.boolean().default(false),
  /**
   * Where the list came from when it was not typed: a sentence in plain English that the
   * deployment's model wrote as the list the admin then saved (admin/network-translate.ts). Recorded
   * with the save, as a boundary's and a team approval rule's are.
   */
  authoring: z
    .strictObject({
      source: z.literal("english"),
      text: z.string().trim().min(1).max(2_000),
    })
    .optional(),
});

const MODEL = z.string().trim().min(1).max(200);
const SERVER = z.string().trim().min(1).max(200);
const DAILY_RUNS_ERROR = "Enter a whole number of check-ins from 1 to 1440.";

const settingInputs: {
  [K in keyof EnterpriseSettings]: z.ZodType<EnterpriseSettings[K]>;
} = {
  ssoRequired: z.boolean(),
  actionRecording: z.boolean(),
  inactiveComputerDays: z.number().int().min(0).max(3650),
  modelAllowlist: z.strictObject({
    enabled: z.boolean(),
    models: z.array(MODEL).max(500),
  }),
  mcpAllowlist: z.strictObject({
    enabled: z.boolean(),
    servers: z.array(SERVER).max(500),
  }),
  modelSelection: z.boolean(),
  /*
   * At least one. Stopping check-ins altogether is the Check-ins switch, which tells the people it
   * covers that an admin turned them off; a cap of none would tell them their Bot used its day. At
   * most one a minute, the sweep's own pace.
   */
  proactiveDailyRuns: z
    .number({ error: DAILY_RUNS_ERROR })
    .int({ error: DAILY_RUNS_ERROR })
    .min(1, { error: DAILY_RUNS_ERROR })
    .max(1440, { error: DAILY_RUNS_ERROR }),
};

export function createEnterpriseAdminRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);

  const unavailable = (context: Context) =>
    context.json(
      { error: "Admin settings aren't available on this server." },
      503,
    );

  routes.get("/me", async (context) => {
    const controls = enterpriseControls();
    // Escouade (#23) : les outils de l'ordinateur que la politique refuse sans condition, pour que
    // l'app ne les propose pas au modèle. Voir computer/policy-withheld.ts.
    const refusedTools = [...computerToolsRefusedOutright()];
    if (!controls) {
      return context.json({
        capabilities: DEFAULT_CAPABILITIES,
        enforced: false,
        refusedTools,
      });
    }
    return context.json({
      capabilities: await controls.capabilitiesFor(context.var.actor.id),
      enforced: true,
      refusedTools,
    });
  });

  routes.use("*", async (context, next) => {
    if (new URL(context.req.url).pathname.endsWith("/me")) return next();
    const denied = requireAdmin(context);
    if (denied) return denied;
    return next();
  });

  routes.get("/", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    // Sequential: see the note in controls.ts about concurrent statements on one connection.
    const rows = await controls.store.capabilityRows();
    const settings = await controls.store.settings();
    const groups = await controls.store.groups();
    const network = await controls.store.networkPolicies();
    const servers = await controls.deps.database
      .select({
        id: mcpServers.id,
        title: mcpServers.title,
        url: mcpServers.url,
      })
      .from(mcpServers);
    return context.json({
      capabilities: CAPABILITIES.map((capability) => ({
        capability,
        ...CAPABILITY_LABELS[capability],
        default: DEFAULT_CAPABILITIES[capability],
        organization:
          rows.find(
            (row) =>
              row.scopeKind === "organization" && row.capability === capability,
          )?.allowed ?? null,
        roles: Object.fromEntries(
          rows
            .filter(
              (row) =>
                row.scopeKind === "role" && row.capability === capability,
            )
            .map((row) => [row.scopeId, row.allowed]),
        ),
        groups: Object.fromEntries(
          rows
            .filter(
              (row) =>
                row.scopeKind === "group" && row.capability === capability,
            )
            .map((row) => [row.scopeId, row.allowed]),
        ),
      })),
      settings,
      fixedSettings: fixedSettingKeys(),
      groups,
      network,
      defaultDestinations: DEFAULT_EGRESS_DESTINATIONS,
      mcpServers: servers,
      builtInModel: controls.deps.builtInModel ?? null,
      scim: scimStatus(controls.deps.env ?? process.env),
      otel: { configured: otelConfigured(controls.deps.env ?? process.env) },
      actionRecordRetentionDays: ACTION_RECORD_RETENTION_DAYS,
    });
  });

  routes.put("/capabilities", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const parsed = capabilityInput.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success || !isCapability(parsed.data.capability)) {
      return context.json(
        { error: "Name a capability, a scope and true, false or null." },
        400,
      );
    }
    const input = parsed.data;
    if (input.scopeKind === "organization") input.scopeId = "";
    if (
      input.scopeKind === "role" &&
      !["admin", "user"].includes(input.scopeId)
    ) {
      return context.json({ error: 'A role is "admin" or "user".' }, 400);
    }
    if (input.scopeKind === "group" && !input.scopeId) {
      return context.json({ error: "Name the group." }, 400);
    }
    const ligne: AuditEventInput = {
      eventType: "capability.changed",
      targetType: "capability",
      targetId: input.capability,
      actorUserId: context.var.actor.id,
      // The permission by its title, so the trail reads which switch without a lookup.
      payload: {
        ...input,
        title: isCapability(input.capability)
          ? CAPABILITY_LABELS[input.capability].title
          : input.capability,
        by: context.var.actor.email,
      },
    };
    // Escouade (#225) : les accords de connexion suspendus par cette fermeture, chacun au registre.
    const lignes = (suspended: SuspendedGrants) => [
      ...grantSuspensionEvents(suspended, context.var.actor.id),
      ligne,
    ];
    /*
     * Escouade (#909) : fermer une permission (« non », ou retirer l'accord d'un groupe) la retire à
     * ceux qu'elle couvrait, et ne l'ouvre à personne : un geste d'arrêt, fait même quand le registre
     * est en panne. « Oui », ou retirer l'interrupteur d'un rôle ou de l'organisation (le niveau du
     * dessous décide alors, qui peut l'ouvrir), sont des changements, écrits avec leur trace ou pas
     * du tout.
     */
    if (neFaitQueFermer(input)) {
      const suspended = await controls.store.setCapability(
        input,
        context.var.actor.email,
      );
      await controls.refresh();
      for (const event of lignes(suspended))
        await auMieux(
          controls.deps.auditStore,
          "admin-audit-write-failed",
          event,
        );
      return context.json({ saved: input });
    }
    try {
      await controls.store.setCapability(
        input,
        context.var.actor.email,
        inscriptions(controls.deps.auditStore, lignes),
      );
    } catch (error) {
      const refus = refusSansTrace(context, error);
      if (refus) return refus;
      throw error;
    }
    await controls.refresh();
    return context.json({ saved: input });
  });

  routes.put("/settings/:key", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const key = context.req.param("key") as keyof EnterpriseSettings;
    const schema = settingInputs[key];
    if (!schema) return context.json({ error: "Unknown setting." }, 400);
    // Escouade (#29) : un réglage que la configuration fixe ne s'écrit pas d'ici, sinon l'écran
    // montrerait une liste enregistrée que le serveur ne lit jamais.
    if (fixedSettingKeys().includes(key))
      return context.json(
        {
          error:
            key === "modelAllowlist"
              ? "La liste des modèles est fixée par la configuration du déploiement (MODEL_ALLOWLIST, ou le mode une personne, qui offre tous les modèles). Elle ne se modifie pas ici."
              : "Ce réglage est fixé par la configuration du déploiement.",
        },
        409,
      );
    const raw = (await context.req.json().catch(() => null)) as {
      value?: unknown;
    } | null;
    const parsed = schema.safeParse(raw?.value);
    if (!parsed.success) {
      return context.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid value." },
        400,
      );
    }
    /*
     * Escouade (#589) : avec `MODELES_EN_UE=exige`, la liste n'autorise pas un modèle servi hors de
     * l'Union européenne, ni un modèle dont le lieu est inconnu, celui d'un collègue IA distant par
     * exemple. Toute la liste est relue, pour qu'une entrée enregistrée avant l'exigence ne passe
     * pas au prochain enregistrement.
     */
    if (key === "modelAllowlist") {
      const refusees = entreesHorsUe(
        (parsed.data as EnterpriseSettings["modelAllowlist"]).models,
        controls.deps.env ?? process.env,
      );
      if (refusees.length > 0)
        return context.json(
          personError("models.outside_eu", {
            models: refusees.join(", "),
            count: refusees.length,
          }),
          409,
        );
    }
    // Requiring SSO with nothing to sign in through leaves only the break-glass addresses able to.
    if (
      key === "ssoRequired" &&
      parsed.data === true &&
      !(await hasIdentityProvider(controls.deps.database))
    )
      return context.json(
        {
          error:
            "Register an identity provider before requiring SSO, or nobody but the break-glass administrators can sign in.",
        },
        409,
      );
    const before = (await controls.store.settings())[key];
    const ligne: AuditEventInput = {
      eventType: "enterprise.setting_changed",
      targetType: "enterprise_setting",
      targetId: key,
      actorUserId: context.var.actor.id,
      payload: {
        setting: key,
        before,
        after: parsed.data,
        by: context.var.actor.email,
      },
    };
    /*
     * Escouade (#909) : un réglage est un changement, quel que soit son sens. Couper l'enregistrement
     * des actions ou une liste autorisée relâche la sécurité autant qu'en ajouter la resserre : aucun
     * ne passe sans sa trace. Une exception : rendre l'authentification unique obligatoire ne fait que
     * fermer (les sessions ouvertes autrement finissent, plus bas), et ne l'ouvre à personne. C'est
     * un geste d'arrêt, fait même quand le registre est en panne, sa ligne écrite après lui au mieux.
     * La rendre facultative, elle, est un changement.
     */
    const arret = key === "ssoRequired" && parsed.data === true;
    if (arret) {
      await controls.store.setSetting(
        key,
        parsed.data as never,
        context.var.actor.email,
      );
    } else {
      try {
        await controls.store.setSetting(
          key,
          parsed.data as never,
          context.var.actor.email,
          inscription(controls.deps.auditStore, () => ligne),
        );
      } catch (error) {
        const refus = refusSansTrace(context, error);
        if (refus) return refus;
        throw error;
      }
    }
    await controls.refresh();
    if (arret)
      await auMieux(
        controls.deps.auditStore,
        "admin-audit-write-failed",
        ligne,
      );
    // Sign-in is checked only when a session is made, so turning SSO-required on must end the
    // sessions made before it, or everyone already signed in another way stays in. Every time it is
    // saved on, not only on the change: a failed attempt is then put right by saving again.
    if (key === "ssoRequired" && parsed.data === true) {
      /*
       * Their browsers' Recorders end with their sessions, and first: a Recorder outlives any session it was made from
       * while it is used, so one left standing would go on recording as somebody who can no longer sign in. Asked of
       * everybody holding one, not of the sessions, so saving again finishes a save that failed here after the
       * sessions had gone. When one cannot be ended, the save says so and no session has ended yet. Escouade (#909) :
       * only the database refusing to end them leads there; a trail that is down does not, their rows written after,
       * au mieux (recorder/connections.ts), a missed one in the server's log.
       */
      const recorders = controls.deps.recorders;
      if (recorders) {
        const signingOut = await peopleWithoutSso(
          controls.deps.database,
          controls.deps.initialAdminEmails ?? [],
          await recorders.holders(),
          context.var.actor.id,
        );
        try {
          for (const userId of signingOut)
            await recorders.signOut(userId, "sso_required");
        } catch {
          return context.json(
            {
              error:
                "SSO is now required, but not everybody could be signed out yet. Save it again to finish.",
            },
            503,
          );
        }
      }
      const ended = await revokeSessionsWithoutSso(
        controls.deps.database,
        controls.deps.initialAdminEmails ?? [],
        context.var.actor.id,
      );
      // Escouade (#909) : finir des sessions est un geste d'arrêt, sa ligne écrite après lui au mieux.
      await auMieux(controls.deps.auditStore, "admin-audit-write-failed", {
        eventType: "auth.sessions_revoked",
        targetType: "enterprise_setting",
        targetId: key,
        actorUserId: context.var.actor.id,
        payload: { reason: "sso_required", ended },
      });
    }
    return context.json({ key, value: parsed.data });
  });

  routes.put("/network", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const parsed = networkInput.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(
        {
          error:
            parsed.error.issues[0]?.path[0] === "authoring"
              ? 'authoring must be { source: "english", text } with text of at most 2000 characters.'
              : (parsed.error.issues[0]?.message ?? "Invalid policy."),
        },
        400,
      );
    }
    const rules = parseEgressRules(parsed.data.rules);
    if (!rules.ok) return context.json({ error: rules.error }, 400);
    const { authoring, ...policy } = parsed.data;
    const input = {
      ...policy,
      scopeId: policy.scopeKind === "organization" ? "" : policy.scopeId,
      rules: rules.rules,
    };
    if (input.scopeKind === "group" && !input.scopeId) {
      return context.json({ error: "Name the group." }, 400);
    }
    /*
     * Escouade (#909) : une politique réseau est un changement, qu'elle resserre ou desserre la
     * sortie. Les distinguer demanderait de comparer les règles, et une comparaison qui se trompe
     * laisserait passer un élargissement sans trace. Arrêter un ordinateur, lui, reste un geste
     * d'arrêt (`computer.terminated`).
     */
    try {
      await controls.store.setNetworkPolicy(
        input,
        context.var.actor.email,
        inscription(controls.deps.auditStore, () => ({
          eventType: "network_policy.changed",
          targetType: "network_policy",
          targetId:
            input.scopeKind === "group"
              ? `group:${input.scopeId}`
              : "organization",
          actorUserId: context.var.actor.id,
          payload: {
            scopeKind: input.scopeKind,
            scopeId: input.scopeId,
            mode: input.mode,
            locked: input.locked,
            ruleCount: input.rules.length,
            rules: input.rules,
            by: context.var.actor.email,
            ...(authoring ? { authoring } : {}),
          },
        })),
      );
    } catch (error) {
      const refus = refusSansTrace(context, error);
      if (refus) return refus;
      throw error;
    }
    await controls.refresh();
    void controls.pushNetworkPolicies();
    return context.json({ saved: input });
  });

  routes.delete("/network/:scopeKind", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const scopeKind = context.req.param("scopeKind");
    if (scopeKind !== "organization" && scopeKind !== "group") {
      return context.json({ error: "organization or group." }, 400);
    }
    const scopeId =
      scopeKind === "group" ? (context.req.query("group") ?? "") : "";
    // Escouade (#909) : retirer une politique rend la main au niveau du dessous, qui peut ouvrir plus
    // large ; un changement, comme la poser.
    let removed: boolean;
    try {
      removed = await controls.store.removeNetworkPolicy(
        scopeKind,
        scopeId,
        inscription<boolean>(controls.deps.auditStore, (retiree) => ({
          eventType: "network_policy.removed",
          targetType: "network_policy",
          targetId: scopeKind === "group" ? `group:${scopeId}` : "organization",
          actorUserId: context.var.actor.id,
          payload: {
            scopeKind,
            scopeId,
            removed: retiree,
            by: context.var.actor.email,
          },
        })),
      );
    } catch (error) {
      const refus = refusSansTrace(context, error);
      if (refus) return refus;
      throw error;
    }
    await controls.refresh();
    void controls.pushNetworkPolicies();
    return context.json({ removed });
  });

  routes.get("/models/usage", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const parsedDays = parseEnterpriseDays(context.req.query("days") ?? null);
    if (!parsedDays.ok) {
      return context.json({ error: parsedDays.error }, 400);
    }
    const days = parsedDays.days;
    const summary = await controls.store.modelUsageSummary(days);
    const recent = await controls.store.recentModelUsage(50);
    const emails = await controls.store.usersById([
      ...new Set(recent.flatMap((row) => (row.userId ? [row.userId] : []))),
    ]);
    return context.json({
      days,
      summary,
      recent: recent.map((row) => ({
        ...row,
        email: row.userId ? (emails.get(row.userId) ?? null) : null,
      })),
    });
  });

  routes.get("/actions", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const parsedLimit = parseEnterpriseActionsLimit(
      context.req.query("limit") ?? null,
    );
    if (!parsedLimit.ok) {
      return context.json({ error: parsedLimit.error }, 400);
    }
    return context.json({
      actions: await controls.store.actions(parsedLimit.limit),
    });
  });

  routes.post("/people/:userId/terminate-computers", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const result = await controls.terminateMemberComputers(
      context.req.param("userId"),
      {
        id: context.var.actor.id,
        email: context.var.actor.email,
      },
    );
    return context.json(result);
  });

  routes.post("/computers/terminate-inactive", async (context) => {
    const controls = enterpriseControls();
    if (!controls) return unavailable(context);
    const result = await controls.terminateInactiveComputers();
    return context.json(
      result ?? {
        stopped: [],
        skipped: "another server is sweeping, or the sweep is off",
      },
    );
  });

  return routes;
}

/**
 * `/api/admin/proactive`: the numbers behind Admin, Check-ins (`proactive-metrics.ts`). Admins only.
 * The switch and the daily cap it shows are enterprise controls, changed through the routes above
 * (`PUT /api/admin/enterprise/capabilities` with `proactive`, and
 * `PUT /api/admin/enterprise/settings/proactiveDailyRuns`), so they are audited like every other.
 */
export function createProactiveAdminRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);

  routes.get("/", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const controls = enterpriseControls();
    if (!controls)
      return context.json(
        { error: "Admin settings aren't available on this server." },
        503,
      );
    const parsed = parseMetricsDays(context.req.query("days") ?? null);
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    // Sequential: see the note in controls.ts about concurrent statements on one connection.
    const capabilityRows = await controls.store.capabilityRows();
    const admins = await controls.store.adminIds();
    const settings = await controls.store.settings();
    return context.json(
      await proactiveMetrics(controls.deps.database, {
        days: parsed.days,
        dailyRuns: settings.proactiveDailyRuns,
        capabilityRows,
        admins,
      }),
    );
  });

  return routes;
}
