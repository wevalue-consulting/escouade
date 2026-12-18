import { personError } from "@openbot/shared/person-messages";
import { z } from "zod";
import type { AppVariables } from "../../auth/guards";
import { currentEdition } from "../../edition";
import { approveOwnersSharedUse, ownerGrantRefusal } from "../owner-grants";
import {
  ALWAYS_ON_REFUSAL,
  EVERY_BOT_ASKS_REFUSAL,
  EVERY_BOT_REFUSAL,
  isAlwaysOn,
} from "../personal-defaults";
import type { SettleCause } from "../plugin-store/app-access";
import { settleAfterGrant } from "../settle-after-grant";
import {
  asSharedUseApproval,
  exposureOf,
  type SharedUseApproval,
} from "../shared-use";
import type { PluginKind } from "../store";
import type { PluginRouteContext } from "./context";

/**
 * Escouade (#631) : le refus de poser la compétence d'une autre personne, sur une instance à
 * services. `enablementRefusal` rend une phrase ; celle-ci part avec son code, que le navigateur
 * traduit (`shared/person-messages.ts`).
 */
const CONSIGNES_RETENUES = personError("skill.withheld_grant");

/**
 * What a grant of one MCP tool must record beside it: the approval for who may use a Shared app's
 * one account through this Bot.
 *
 * Without an approval the gate refuses every call the grant just allowed, so a grant with none sent
 * approves the Bot's exposure as it stands now — unless an approval is already recorded, which is
 * an administrator's earlier decision and not this grant's to widen (one an owner's grant set is not
 * that, and is replaced). "Is Shared" is the app's
 * answer (its answering row), never the granted row's own column. Null `approval` is nothing to
 * record; `unreadable` is an approval sent that this deployment cannot read, which the caller
 * refuses.
 *
 * A FUNCTION RATHER THAN LINES IN THE ROUTE because approving an access request grants through the
 * same rule, and a Shared app granted from the request inbox must land with the same approval it
 * would have had from the grant switch.
 */
export async function sharedGrantApproval(
  { store, shared }: Pick<PluginRouteContext, "store" | "shared">,
  ref: string,
  agentId: string,
  sent: unknown,
): Promise<
  { appId: string; approval: SharedUseApproval | null } | "unreadable"
> {
  if (!shared) return { appId: "", approval: null };
  const [serverId] = ref.split("/");
  const appId = await shared.use.appIdOf(serverId ?? "");
  if ((await store.serverAddress(appId))?.accountMode !== "shared")
    return { appId, approval: null };
  if (sent !== undefined) {
    const approval = asSharedUseApproval(sent);
    return approval ? { appId, approval } : "unreadable";
  }
  /*
   * An audience an owner's grant set is not an administrator's decision, so an administrator
   * granting over it approves the Bot's exposure now, which makes the audience theirs.
   */
  if ((await shared.use.approvalSource(agentId, appId)) === "admin")
    return { appId, approval: null };
  return {
    appId,
    approval: exposureOf(await shared.use.botFacts(agentId)),
  };
}

/**
 * Granting and revoking a server, skill or Bot, and what a Bot holds.
 *
 * Aucune route n'appelle ici un outil au nom d'un collègue IA. `POST /api/plugins/call`, que le
 * navigateur appelait quand la boucle d'outils tournait chez lui, est retirée (#330) : rien ne
 * l'appelait plus, et elle ouvrait à toute personne qui peut utiliser un collègue IA les outils
 * qu'on lui a accordés, hors d'une conversation. Un outil s'appelle par la boucle du serveur
 * (`grantedTools`), par `/api/agent-tools/call` pour un collègue IA à framework, ou après une
 * validation (`approvals/execute.ts`).
 */
export function mountGrantRoutes({
  routes,
  store,
  requireUser,
  canUseBot,
  shared,
  composio,
  actorEmail,
  skillActor,
  apprises: competencesApprises,
}: PluginRouteContext) {
  /**
   * Grant and revoke, for both kinds, through one pair of endpoints.
   *
   * The store keeps one grant table because the question is the same either way; the API says the
   * same thing, so a reader is never left wondering whether skills are governed differently.
   */

  /**
   * Escouade (#561) : après le don d'une action d'application à ce collègue IA, depuis la page de
   * l'application ou par son propriétaire, les demandes d'accès en attente qu'il rend sans objet
   * passent `satisfied` (`settleAppAccessRequests`). Le don d'une compétence ou d'un collègue IA n'en
   * satisfait aucune : elles ne portent que sur des applications. Après le don et à part (#597) :
   * voir {@link settleAfterGrant}.
   */
  const settleRequests = (
    agentId: string,
    context: { var: AppVariables },
    after: Omit<SettleCause, "by">,
  ) =>
    settleAfterGrant(store, {
      agentId,
      after: { ...after, by: context.var.actor.id },
      composioConfigured: Boolean(composio),
    });

  /**
   * The kinds of grant this API will act on.
   *
   * CHECKED AT RUNTIME, not only in the types. `kind` arrives in a JSON body, so a type annotation
   * on it is a comment: before this, anything at all could be written into the grant table through
   * the ordinary endpoint, and one kind that was never meant to be settable this way already could.
   */
  const GRANT_KINDS = new Set<PluginKind>(["mcp", "skill", "bot"]);
  const asGrantKind = (value: unknown): PluginKind | null =>
    typeof value === "string" && GRANT_KINDS.has(value as PluginKind)
      ? (value as PluginKind)
      : null;

  /**
   * May this Bot's owner, who is not an administrator, give it this one action of an app?
   *
   * The Bot is asked about first, so somebody who does not own it learns nothing about the app from
   * the answer. The ref has to name a row that is the app, not merely a word an app answers to.
   */
  async function ownerMcpRefusal(
    context: { var: AppVariables },
    ref: string,
    agentId: string,
  ): Promise<string | null> {
    const actorId = context.var.actor.id;
    if (
      !(await store.agentIsRegistered(agentId)) ||
      (await store.agentOwner(agentId)) !== actorId
    )
      return "Only an admin can choose which Bots use a tool.";
    const [serverId] = ref.split("/");
    const inspected = serverId
      ? await store.inspectApp({
          app: serverId,
          agentId,
          userId: actorId,
          composioConfigured: Boolean(composio),
        })
      : null;
    if (!inspected?.rowIds.includes(serverId ?? ""))
      return `${serverId} hasn't been added yet. Only an admin can add it.`;
    const refusal = await ownerGrantRefusal(store, actorId, agentId, inspected);
    if (refusal) return refusal;
    /*
     * AN ACTION THE APP ADVERTISES NOW, NOT ANY WORD AFTER THE SLASH. An administrator may grant a
     * tool a server has stopped listing, to restore it (see `enablementRefusal`). An owner may not:
     * a ref naming nothing would sit there until the vendor shipped an action by that name, and the
     * Bot would then hold it with nobody having chosen it — and a bare server ref would mark the app
     * given without giving it a single action.
     */
    if (
      !(await store.appTools(serverId ?? "")).some((tool) => tool.ref === ref)
    )
      return `${inspected.access.displayName} doesn't have that action.`;
    return null;
  }

  /**
   * May this person put this on that Bot?
   *
   * MCP is an administrator's, except one of the owner's own apps on their own Bot (see
   * {@link ownerMcpRefusal}): it reaches another company's system with a stored credential.
   * A skill is an instruction, so somebody may put their own skill on a Bot they own, and neither
   * half alone is enough. Both are checked here rather than in the store, because this is the only
   * place that knows who is asking.
   */
  async function enablementRefusal(
    context: { var: AppVariables },
    kind: PluginKind,
    ref: string,
    agentId: string,
    /**
     * Which way this is going, because they are not symmetric.
     *
     * TAKING SOMETHING AWAY IS ALWAYS ALLOWED. The checks below decide whether a grant should exist,
     * and applying them to a revoke turns every one of them into a trap: a `bot` grant made before
     * the grantee moved to its own endpoint — or before this check existed — could never be removed,
     * because the reason it is wrong is the same reason the revoke was refused. An administrator
     * looking at a dead row in the UI would have had no way to delete it.
     */
    intent: "grant" | "revoke",
  ): Promise<string | null> {
    const actor = skillActor(context);

    if (kind === "mcp") {
      if (!actor.isAdmin) {
        /*
         * A BOT'S OWNER MAY GIVE IT ONE OF THEIR OWN APPS, and nothing else changes for anybody who
         * is not an administrator. The owner rule — their Bot, an app an administrator switched on
         * and opened to owners, the `ownerApps` capability — is {@link ownerGrantRefusal}'s, the
         * same one the card's one press asks. The grant this allows is written `granted_as = owner`
         * by the route below, which is what keeps it on the asker's own account.
         *
         * TAKING AWAY IS NOT RELAXED HERE. An owner takes back what they gave through
         * `DELETE /for/:agentId/apps/:app/give`, which removes only the owner's own grants; this
         * route's revoke would remove an administrator's as readily, so it stays theirs.
         */
        if (intent === "revoke")
          return "Only an admin can choose which Bots use a tool.";
        return ownerMcpRefusal(context, ref, agentId);
      }
      // Taking something away is always allowed: see the note on `intent`. It matters more here
      // than anywhere else, because the rows this check exists to prevent are the same shape as the
      // rows #572's migration had to delete, and an administrator has to be able to remove one by
      // hand rather than wait for a migration.
      if (intent === "revoke") return null;

      /*
       * A grant that could never do anything is refused rather than stored, which is the rule the
       * `bot` branch below already states and this one did not follow.
       *
       * Nothing checked that the app existed. `store.grant` is a bare upsert, so a ref naming an
       * app this deployment has not added was stored and then invisible: the surface that reports a
       * grant nothing advertises is built per server row, and there was no row. #572 fixed the way
       * these rows were MADE — a removal used to leave its grants behind — and added the migration
       * that deleted the ones already there. This is the other door into the same room. Add the app
       * afterwards and the id is the same, the action names are the same, and every one of those
       * grants resolves, with nobody having granted anything and no row in the trail saying so.
       *
       * THE SERVER HALF ONLY. A grant naming a tool the server has stopped advertising is a
       * supported state, held and not offered, because what a vendor lists today is not what
       * somebody decided yesterday — checking the tool here would refuse a re-grant of exactly the
       * tool an administrator is trying to restore. A grant naming no app at all is not that state.
       */
      const [serverId] = ref.split("/");
      if (!(await store.serverExists(serverId ?? ""))) {
        return `${serverId} hasn't been added yet. Add it first, then give its tools to a Bot.`;
      }
      /*
       * The Bot has to exist as well, which the `bot` branch below already says in the same words.
       * `plugin_grants.agent_id` is a foreign key, so a grant naming a Bot nobody has reached the
       * insert and failed there, and a person's mistyped Bot id answered 500 with no body where
       * every other refusal on this route is a 403 with a sentence.
       */
      if (!(await store.agentIsRegistered(agentId)))
        return "There is no such Bot.";
      return null;
    }

    if (kind === "bot") {
      /*
       * THE ROLE IS CHECKED BEFORE ANYTHING IS LOOKED UP, and that ordering is the point.
       *
       * One Bot reaching another lets it spend that Bot's model calls, wake its computer and reach
       * whatever it may reach, so it is an administrator's decision rather than something somebody
       * attaches to a coworker they own. But this route only requires a signed-in user, so every
       * refusal below is readable by anybody: checking whether the Bot exists, and whether it runs
       * here, before this line handed out three distinguishable answers and turned a 403 into an
       * oracle for other people's private Bots. `handoff.ts` in this same feature collapses exactly
       * this, deliberately, and this had it backwards.
       */
      if (!actor.isAdmin) {
        return "Only an admin can choose which Bots hand work to another Bot.";
      }
      // Taking something away is always allowed: see the note on `intent`.
      if (intent === "revoke") return null;

      /*
       * A grant that could never do anything is refused rather than stored, from both ends.
       *
       * The GRANTEE must exist. Remote Bots execute through the same signed callback and handoff
       * desk as built-in Bots, so where their model loop runs does not change the grant.
       *
       * The TARGET only has to exist. Being handed work is not the same as being able to hand it on,
       * so a target at its own endpoint is perfectly ordinary — but `ref` is bare text with no
       * foreign key, so a typo stored happily and every hop then refused as not-granted.
       */
      /*
       * A Bot cannot be granted itself. The desk refuses a self-hop outright — "a Bot cannot hand
       * work to itself" — so the row is dead the moment it is written, and reads as configured.
       */
      if (ref === agentId) {
        return "A Bot cannot be granted itself to hand work to.";
      }
      if (!(await store.agentIsRegistered(agentId)))
        return "There is no such Bot.";
      if (!(await store.agentIsRegistered(ref))) {
        return `There is no Bot called ${ref} to hand work to.`;
      }
      return null;
    }

    /*
     * Une compétence apprise et pas encore partagée ne se pose sur AUCUN Bot : ni par un admin, ni
     * par sa propriétaire (`docs/souverainete/apprentissage.md`, sections 8 et 9).
     *
     * Elle ne sert qu'à sa propriétaire, par la livraison par personne, dans ses propres runs. Posée
     * sur un Bot, même le sien, elle serait lue par `GET /for/:agentId`, ouvert à tout admin et à
     * quiconque peut lancer ce Bot (`canAccessAgent`), et servie dans leurs runs : un admin lirait
     * ainsi ce qu'il ne voit pas dans la liste des compétences. Elle ne devient commune que par la
     * demande de la personne, la relecture et le texte figé que l'admin valide.
     *
     * Demandé à l'admin ici, et aux autres après la question « à qui est-elle ? » plus bas : quelqu'un
     * d'autre que la propriétaire reçoit « somebody else's skill », comme pour toute compétence
     * personnelle, et n'apprend pas que cette commande est une compétence apprise.
     */
    const apprise = async () =>
      intent === "grant" && (await store.learnedSkillOwner(ref)) !== null
        ? "Une compétence apprise ne se pose sur aucun collègue IA tant qu'elle n'est pas partagée : elle ne sert qu'à sa propriétaire. Le partage se demande depuis ses compétences, et l'administrateur le valide."
        : null;

    if (actor.isAdmin) {
      // Taking something away is always allowed: see the note on `intent`.
      if (intent === "revoke") return null;
      const refusApprise = await apprise();
      if (refusApprise) return refusApprise;
      /*
       * A grant naming no skill is refused for an administrator too, as the `mcp` branch refuses a
       * grant naming no app. `store.grant` is a bare upsert and a Bot's skills are read by slug
       * alone, so the row sat there granting nothing until somebody wrote a skill under that name,
       * and then that skill was on this Bot with nobody having put it there. On a Bot the
       * deployment shares, that is one person's instructions answering everybody:
       * `skill-uninstall-grants.integration.test.ts` guards the same room from the uninstall side.
       */
      if ((await store.skillOwner(ref)) === undefined) {
        return `There is no skill called ${ref}.`;
      }
      /*
       * Escouade (#631) : sur une instance à services, l'administrateur ne lit pas les consignes
       * d'une compétence qu'une autre personne a écrite (`consignesRetenues`). Il ne la pose donc
       * sur aucun collègue IA, comme la compétence apprise plus haut : posée sur un collègue IA
       * qu'il lance, elle lui rendrait ces consignes par le tour. Sa propriétaire la pose sur les
       * siens ; l'administrateur peut toujours la retirer (`intent === "revoke"`, plus haut).
       */
      if ((await store.skillsWithheldFrom(actor.id, [ref])).has(ref)) {
        return CONSIGNES_RETENUES.error;
      }
      // And the Bot, for the reason the `mcp` branch gives: an administrator's grant naming one
      // nobody has failed on the foreign key. Everybody else is asked below, through `agentOwner`.
      if (!(await store.agentIsRegistered(agentId)))
        return "There is no such Bot.";
      return null;
    }

    const owner = await store.skillOwner(ref);
    if (owner === undefined) return `There is no skill called ${ref}.`;
    if (owner !== actor.id) {
      return owner === null
        ? `${ref} belongs to everyone. Only an admin can choose which Bots use it.`
        : `${ref} is somebody else's skill.`;
    }
    const refusApprise = await apprise();
    if (refusApprise) return refusApprise;

    const botOwner = await store.agentOwner(agentId);
    if (botOwner === undefined) return "There is no such Bot.";
    if (botOwner !== actor.id) {
      // Including the shared Bots this deployment publishes, which have no owner at all: a skill
      // one person wrote would otherwise change how a Bot answers everybody.
      return "You can only put your own skills on Bots you own.";
    }
    return null;
  }

  routes.post("/grants", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      kind?: unknown;
      ref?: string;
      agentId?: string;
      approval?: unknown;
    } | null;
    const kind = asGrantKind(body?.kind);
    /*
     * The body is JSON, so the annotation is a wish: `{"ref":123,"agentId":[]}` passes a
     * truthiness check and then reaches the store, where Drizzle compares a text column against
     * a number and the request answers 500. A ref and a Bot id are non-empty strings here.
     */
    if (
      !kind ||
      typeof body?.ref !== "string" ||
      !body.ref.trim() ||
      typeof body.agentId !== "string" ||
      !body.agentId.trim()
    ) {
      return context.json(
        { error: "A kind, a ref and a Bot are required." },
        400,
      );
    }
    /*
     * Trimmed before it is checked and before it is stored, the way the DELETE twin below already
     * does. Without this a padded ref refuses with the padding quoted back (`" app" is not an app`),
     * and a grant that did pass would be stored under a ref no revoke could match.
     */
    const grantRef = body.ref.trim();
    const grantAgentId = body.agentId.trim();
    const refusal = await enablementRefusal(
      context,
      kind,
      grantRef,
      grantAgentId,
      "grant",
    );
    if (refusal)
      return context.json(
        refusal === CONSIGNES_RETENUES.error
          ? CONSIGNES_RETENUES
          : { error: refusal },
        403,
      );
    /*
     * Escouade (#630) : une compétence partagée à un service ne s'accorde qu'à un collègue IA qu'une
     * personne de ce service peut utiliser (`colleguesQuiServent`). Le tour la retient déjà hors de
     * ce service ; l'accord ne la pose pas là où personne du service ne la lirait. Seul un
     * administrateur arrive ici avec une compétence partagée : `enablementRefusal` refuse les autres.
     */
    if (kind === "skill") {
      const horsService = await store.sharedSkillNotServedBy(
        grantRef,
        grantAgentId,
      );
      if (horsService)
        return context.json(
          personError("skill.service_not_served", horsService),
          403,
        );
    }

    /*
     * A SHARED APP'S ACTION IS GRANTED WITH WHO MAY USE IT, in the one request. See
     * {@link sharedGrantApproval} for what is recorded when none is sent.
     */
    /*
     * An owner's grant sends no approval of its own. Where the app is Shared and an administrator
     * lets owners decide, the grant sets the audience itself, below; see `approveOwnersSharedUse`.
     */
    const asOwner = kind === "mcp" && !skillActor(context).isAdmin;
    const decided =
      kind === "mcp" && !asOwner
        ? await sharedGrantApproval(
            { store, shared },
            grantRef,
            grantAgentId,
            body?.approval,
          )
        : null;
    if (decided === "unreadable") {
      return context.json(
        { error: "That approval is not one this deployment can read." },
        400,
      );
    }
    await store.grant(
      kind,
      grantRef,
      grantAgentId,
      actorEmail(context),
      asOwner ? "owner" : "admin",
    );
    if (decided?.approval && shared) {
      await shared.use.setApproval({
        botId: grantAgentId,
        serverId: decided.appId,
        approval: decided.approval,
        by: context.var.actor.id,
      });
    }
    if (asOwner && shared)
      await approveOwnersSharedUse(store, shared.use, {
        botId: grantAgentId,
        serverId: grantRef.split("/")[0] ?? "",
        ownerId: context.var.actor.id,
      });
    if (kind === "mcp")
      await settleRequests(grantAgentId, context, {
        via: "grant",
        app: grantRef.split("/")[0] ?? "",
        refs: [grantRef],
      });
    return context.json({ ok: true });
  });

  routes.delete("/grants", requireUser, async (context) => {
    const kind = asGrantKind(context.req.query("kind"));
    const ref = context.req.query("ref");
    const agentId = context.req.query("agentId");
    /*
     * Query params are always strings, so truthiness is not enough: `"   "` is truthy and used
     * to pass this check, delete zero rows by exact match, still write a `plugin_revoked` audit
     * row naming whitespace, and answer `ok:true`. The POST twin already requires non-empty
     * strings; this requires the same and acts on the trimmed values.
     */
    if (
      !kind ||
      typeof ref !== "string" ||
      !ref.trim() ||
      typeof agentId !== "string" ||
      !agentId.trim()
    ) {
      return context.json(
        { error: "A kind, a ref and a Bot are required." },
        400,
      );
    }
    const trimmedRef = ref.trim();
    const trimmedAgentId = agentId.trim();
    const refusal = await revokeRefusal(
      context,
      kind,
      trimmedRef,
      trimmedAgentId,
    );
    if (refusal) return context.json({ error: refusal }, 403);

    await store.revoke(kind, trimmedRef, trimmedAgentId, actorEmail(context));
    return context.json({ ok: true });
  });

  /**
   * May this person take this from that Bot? The DELETE route's whole answer, and the one a change
   * saved together asks of each action it turns off.
   */
  async function revokeRefusal(
    context: { var: AppVariables },
    kind: PluginKind,
    ref: string,
    agentId: string,
  ): Promise<string | null> {
    if (kind === "mcp" && isAlwaysOn(ref)) return ALWAYS_ON_REFUSAL;
    // One person: every Bot has every connected app. See personal-defaults.ts.
    if (kind === "mcp" && currentEdition() === "personal")
      return EVERY_BOT_REFUSAL;
    // One person: every Bot can ask every other. A removed row would change nothing.
    if (kind === "bot" && currentEdition() === "personal")
      return EVERY_BOT_ASKS_REFUSAL;
    return enablementRefusal(context, kind, ref, agentId, "revoke");
  }

  const refList = z.array(z.string().trim().min(1).max(300)).max(2_000);
  const changeInput = z.strictObject({
    add: refList,
    remove: refList,
    authoring: z
      .strictObject({
        source: z.literal("english"),
        text: z.string().trim().min(1).max(2_000),
      })
      .optional(),
    approval: z.unknown().optional(),
  });

  /**
   * Turn several of one app's actions on and off for one Bot as one change: what the Bot's app page
   * saves once an admin has read a set chosen from their description.
   *
   * EXACTLY THE CHECKS THE TWO ROUTES ABOVE MAKE, asked of every action before any is written. Each
   * action turned on goes through {@link enablementRefusal} as `POST /grants` sends it, and each one
   * turned off through {@link revokeRefusal} as `DELETE /grants` does. One refusal refuses the whole
   * change, with every action's reason, so nobody is left with half of what they approved. Then each
   * is written by the store as the routes write it, with its own row on the trail, and one more row
   * says they were one change, with the sentence it came from.
   *
   * A SHARED APP'S AUDIENCE IS DECIDED ONCE, as `POST /grants` decides it for each grant: every action
   * here is the same app's, and {@link sharedGrantApproval} depends on the app and the Bot alone.
   */
  routes.post(
    "/for/:agentId/apps/:app/grants",
    requireUser,
    async (context) => {
      const agentId = context.req.param("agentId");
      const app = context.req.param("app");
      const parsed = changeInput.safeParse(
        await context.req.json().catch(() => null),
      );
      if (!parsed.success)
        return context.json(
          {
            error:
              "Send the actions to turn on and off as add and remove, each a list of refs.",
          },
          400,
        );
      const add = [...new Set(parsed.data.add)];
      const remove = [...new Set(parsed.data.remove)];
      if (add.length + remove.length === 0)
        return context.json({ error: "There's nothing to change." }, 400);
      const foreign = [...add, ...remove].find(
        (ref) => !ref.startsWith(`${app}/`),
      );
      if (foreign)
        return context.json(
          { error: `${foreign} isn't one of ${app}'s actions.` },
          400,
        );
      if (add.some((ref) => remove.includes(ref)))
        return context.json(
          { error: "An action can't be turned on and off in one change." },
          400,
        );

      const problems: { ref: string; error: string }[] = [];
      for (const ref of add) {
        const refusal = await enablementRefusal(
          context,
          "mcp",
          ref,
          agentId,
          "grant",
        );
        if (refusal) problems.push({ ref, error: refusal });
      }
      for (const ref of remove) {
        const refusal = await revokeRefusal(context, "mcp", ref, agentId);
        if (refusal) problems.push({ ref, error: refusal });
      }
      if (problems.length > 0)
        return context.json({ error: problems[0]?.error ?? "", problems }, 403);
      /*
       * And the check a set chosen from a description was held to, asked again at the save, as a team
       * rule's is: every action turned on is one the app advertises now. Asked after the permission
       * checks, so somebody who may not change this Bot learns nothing about the app from the answer.
       * Turning off is not held to it: taking away is always allowed.
       */
      if (add.length > 0) {
        const offered = new Set(
          (await store.appTools(app)).map((tool) => tool.ref),
        );
        const unknown = add.filter((ref) => !offered.has(ref));
        if (unknown.length > 0)
          return context.json(
            {
              error: `${unknown.join(", ")} ${unknown.length === 1 ? "isn't an action" : "aren't actions"} this app offers now.`,
              problems: unknown.map((ref) => ({
                ref,
                error: `${ref} isn't an action this app offers now.`,
              })),
            },
            400,
          );
      }

      const asOwner = !skillActor(context).isAdmin;
      const first = add[0];
      const decided =
        first && !asOwner
          ? await sharedGrantApproval(
              { store, shared },
              first,
              agentId,
              parsed.data.approval,
            )
          : null;
      if (decided === "unreadable")
        return context.json(
          { error: "That approval is not one this deployment can read." },
          400,
        );

      const by = actorEmail(context);
      for (const ref of add)
        await store.grant("mcp", ref, agentId, by, asOwner ? "owner" : "admin");
      if (decided?.approval && shared)
        await shared.use.setApproval({
          botId: agentId,
          serverId: decided.appId,
          approval: decided.approval,
          by: context.var.actor.id,
        });
      if (asOwner && shared && first)
        await approveOwnersSharedUse(store, shared.use, {
          botId: agentId,
          serverId: app,
          ownerId: context.var.actor.id,
        });
      for (const ref of remove) await store.revoke("mcp", ref, agentId, by);
      await store.recordGrantsChanged({
        app,
        agentId,
        by,
        actorUserId: context.var.actor.id,
        added: add,
        removed: remove,
        ...(parsed.data.authoring ? { authoring: parsed.data.authoring } : {}),
      });
      /*
       * Escouade (#597) : après la ligne `plugin.grants_changed`, jamais avant. La clôture qui échoue
       * ne l'empêche plus d'être écrite, et la réponse reste celle des actions enregistrées.
       */
      if (add.length > 0)
        await settleRequests(agentId, context, {
          via: "grants_changed",
          app,
          refs: add,
        });
      return context.json({ ok: true, added: add, removed: remove });
    },
  );

  /** What one Bot holds. The runtime reads this to decide what to offer a model. */
  routes.get("/for/:agentId", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    // A grant list is a fact about the Bot it belongs to. Left open it says which tools somebody
    // else's private coworker has been given.
    if (!(await canUseBot(context.var.actor, agentId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    const listed = await store.listForAgent(agentId, context.var.actor.id);
    /*
     * Escouade (#631) : sur une instance à services, sans les consignes d'une compétence d'une autre
     * personne, que ce collègue IA tient. Le navigateur ne s'en sert pas : le serveur donne au tour
     * celles de la compétence choisie (`picked-skill.ts`).
     */
    const withheld = await store.skillsWithheldFrom(
      context.var.actor.id,
      listed.skills.map((skill) => skill.slug),
    );
    const held =
      withheld.size === 0
        ? listed
        : {
            ...listed,
            skills: listed.skills.map((skill) =>
              withheld.has(skill.slug)
                ? {
                    ...skill,
                    instructions: "",
                    instructionsWithheld: true as const,
                  }
                : skill,
            ),
          };
    /*
     * Escouade : les compétences apprises de la personne qui lit, pour son menu `/` (#61). À part de
     * `skills`, qui dit ce que le collègue IA tient et que lisent aussi sa page, ses réglages et un
     * admin : elles ne sont qu'à elle, et lui servent avec ce collègue dans ses propres runs. Lues
     * pour l'identité de la session, jamais pour le propriétaire du collègue.
     *
     * Une lecture qui casse ne prive pas la personne de ce que le collègue tient (#143) : la liste
     * part sans les compétences apprises, et le journal n'en garde que le nom de l'erreur, jamais son
     * message, qui peut porter des lignes de la base.
     */
    let apprises: { slug: string; title: string; summary: string }[] = [];
    try {
      apprises =
        (await competencesApprises?.(context.var.actor.id, agentId)) ?? [];
    } catch (error) {
      console.warn(
        JSON.stringify({
          type: "apprentissage-menu-illisible",
          erreur: error instanceof Error ? error.name : typeof error,
        }),
      );
    }
    return context.json(apprises.length > 0 ? { ...held, apprises } : held);
  });
}
