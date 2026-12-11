import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  agentProfiles,
  agents,
  apprentissagePartages,
  mcpServers,
  mcpTools,
  pluginGrants,
  skills,
  skillTools,
  vendorNameOf,
} from "../../db/schema";
import { currentEdition } from "../../edition";
import {
  colleguesQuiServent,
  servicePartageCouvert,
} from "../competence-service";
import type { StoreContext } from "./context";
import {
  PluginRefusedError,
  type SkillActor,
  SkillNotEditableError,
  type SkillRecord,
} from "./model";
import { hiddenAlbertRefs } from "./source-scopes";

/**
 * Escouade : qui peut récrire ou supprimer une compétence, dit en SQL pour que l'écriture elle-même
 * le relise.
 *
 * La route le vérifie avant d'écrire (`skillRefusal`). Mais une demande de partage validée entre
 * cette vérification et l'écriture fait passer la compétence à l'instance. Sans cette condition, la
 * correction de la personne écraserait le texte que l'admin vient de valider, et sa suppression
 * retirerait la compétence partagée. Un admin récrit tout, sauf la compétence apprise d'une autre
 * personne tant qu'elle n'est pas partagée : il ne la voit pas (`listSkills`) et ne la change pas
 * (`docs/souverainete/apprentissage.md`, section 9).
 */
function modifiablePar(editeur: SkillActor) {
  return editeur.isAdmin
    ? or(
        ne(skills.origin, "apprentissage"),
        isNull(skills.ownerUserId),
        eq(skills.ownerUserId, editeur.id),
      )
    : eq(skills.ownerUserId, editeur.id);
}

/**
 * Escouade (#631) : LES CONSIGNES D'UNE COMPÉTENCE D'UNE AUTRE PERSONNE NE SONT PAS RENDUES, sur une
 * instance à services (`declaredSourceServices`). Une compétence qu'une personne écrit est à elle,
 * et ses consignes peuvent porter une donnée de son service : un dossier, un montant. Qui la lit sans
 * en être la propriétaire, l'administrateur compris, en voit le titre, le résumé et les outils
 * déclarés, c'est-à-dire la configuration (spec 17, question 12). Une compétence de l'instance (sans
 * propriétaire) garde ses consignes : elle est à tout le monde. Ailleurs, rien ne change.
 */
function consignesRetenues(
  ownerUserId: string | null,
  readerId: string,
  servicesEnabled: boolean,
): boolean {
  return servicesEnabled && ownerUserId !== null && ownerUserId !== readerId;
}

/** Skills, and what the store answers about Bots and servers for the routes and the desk. */
export function skillMethods(context: StoreContext) {
  const { database, auditStore, grantsFor, toolsDeclaredBy, knownToolRefs } =
    context;
  const servicesEnabled = Boolean(
    context.options.declaredSourceServices?.length,
  );
  return {
    /**
     * The skills this person may see: the deployment's, plus their own.
     *
     * An administrator sees every skill in the deployment, including other people's, because
     * governing what Bots are told is the job of the surface they are looking at.
     */
    async listSkills(actor?: SkillActor): Promise<SkillRecord[]> {
      /*
       * Escouade : sauf les compétences apprises d'une autre personne, tant qu'elles ne sont pas
       * partagées. Tirées de ses conversations, elles peuvent porter des données de mission, et
       * elles ne servent qu'à elle, dans ses propres runs : il n'y a rien à gouverner ici. L'admin
       * ne les voit qu'une fois partagées, après avoir validé leur texte
       * (`docs/souverainete/apprentissage.md`, section 7).
       */
      const visible = !actor
        ? undefined
        : actor.isAdmin
          ? or(
              isNull(skills.ownerUserId),
              eq(skills.ownerUserId, actor.id),
              ne(skills.origin, "apprentissage"),
            )
          : or(isNull(skills.ownerUserId), eq(skills.ownerUserId, actor.id));
      const lues = await database
        .select()
        .from(skills)
        .where(visible)
        .orderBy(asc(skills.title));
      /*
       * Escouade (#630) : une compétence partagée à un service. Hors de ce service, une personne ne
       * la voit pas ; un administrateur en voit la configuration (titre, résumé, outils, à quels
       * collègues IA elle est accordée), pas les consignes, comme pour la compétence d'une autre
       * personne (#631, spec 17, question 12). Les services de qui lit sont relus à chaque appel, et
       * seulement quand une compétence en porte un. Une lecture qui casse ne rend rien.
       */
      const servicesDuLecteur =
        actor && servicesEnabled && lues.some((row) => row.serviceName)
          ? await (
              context.options.sourceServicesOf?.(actor.id) ??
              Promise.resolve([])
            ).catch(() => [])
          : [];
      const horsDuService = (row: { serviceName: string | null }) =>
        actor !== undefined &&
        servicesEnabled &&
        row.serviceName !== null &&
        !servicePartageCouvert(row.serviceName, servicesDuLecteur);
      const rows = actor?.isAdmin
        ? lues
        : lues.filter((row) => !horsDuService(row));
      const grants = await grantsFor(
        "skill",
        rows.map((row) => row.slug),
      );
      const declared = await toolsDeclaredBy(rows.map((row) => row.id));
      const hidden =
        actor && !actor.isAdmin
          ? await hiddenAlbertRefs(
              context,
              actor.id,
              Array.from(declared.values()).flat(),
            )
          : new Set<string>();
      return rows.map((row) => {
        // Escouade (#631) : le titre, le résumé et les outils, sans les consignes d'autrui.
        // Escouade (#630) : ni celles d'une compétence d'un service dont l'administrateur n'est pas.
        const retenues =
          actor !== undefined &&
          (consignesRetenues(row.ownerUserId, actor.id, servicesEnabled) ||
            horsDuService(row));
        return {
          id: row.id,
          slug: row.slug,
          ownerUserId: row.ownerUserId,
          ...(row.serviceName ? { service: row.serviceName } : {}),
          title: row.title,
          summary: row.summary,
          instructions: retenues ? "" : row.instructions,
          ...(retenues ? { instructionsWithheld: true as const } : {}),
          origin: row.origin,
          installedBy: row.installedBy,
          grantedTo: grants.get(row.slug) ?? [],
          tools: (declared.get(row.id) ?? []).filter((ref) => !hidden.has(ref)),
        };
      });
    },

    /**
     * Escouade (#631) : celles de ces compétences dont les consignes ne sont pas rendues à cette
     * personne (`consignesRetenues`), par leur commande. Pour une route qui rend les compétences
     * qu'un collègue IA tient (`GET /api/plugins/for/:agentId`) : le collègue IA d'une personne peut
     * tenir sa compétence, et l'administrateur, ou qui peut lui parler, ouvrir ses réglages. Vide
     * hors d'une instance à services, sans lecture de la base.
     */
    async skillsWithheldFrom(
      readerId: string,
      slugs: readonly string[],
    ): Promise<ReadonlySet<string>> {
      if (!servicesEnabled || slugs.length === 0) return new Set();
      const rows = await database
        .select({ slug: skills.slug, ownerUserId: skills.ownerUserId })
        .from(skills)
        .where(
          and(inArray(skills.slug, [...slugs]), isNotNull(skills.ownerUserId)),
        );
      return new Set(
        rows
          .filter((row) =>
            consignesRetenues(row.ownerUserId, readerId, servicesEnabled),
          )
          .map((row) => row.slug),
      );
    },

    /**
     * Escouade (#630) : le service d'une compétence partagée que ce collègue IA ne sert pas, avec le
     * nom du collègue IA, pour le refus de l'accord ; null quand elle s'accorde. Une compétence
     * commune, celle d'une personne, ou une instance sans services ne demandent rien.
     *
     * Le service retiré de `OPENBOT_SERVICES` n'a plus personne : la compétence ne s'accorde plus.
     */
    async sharedSkillNotServedBy(
      slug: string,
      agentId: string,
    ): Promise<{ service: string; bot: string } | null> {
      if (!servicesEnabled) return null;
      const [row] = await database
        .select({ service: skills.serviceName })
        .from(skills)
        .where(and(eq(skills.slug, slug), isNull(skills.ownerUserId)))
        .limit(1);
      const service = row?.service;
      if (!service) return null;
      if (
        context.options.declaredSourceServices?.includes(service) &&
        (await colleguesQuiServent(database, service, [agentId])).has(agentId)
      )
        return null;
      const [bot] = await database
        .select({ name: agents.name })
        .from(agents)
        .where(eq(agents.id, agentId))
        .limit(1);
      return { service, bot: bot?.name ?? agentId };
    },

    /**
     * La propriétaire d'une compétence apprise qui n'a pas été partagée, ou null. Une telle
     * compétence ne se pose sur aucun Bot, pas même par elle : le partage passe par sa demande,
     * validée par un admin (`docs/souverainete/apprentissage.md`, section 9).
     */
    async learnedSkillOwner(slug: string): Promise<string | null> {
      const [row] = await database
        .select({ ownerUserId: skills.ownerUserId })
        .from(skills)
        .where(and(eq(skills.slug, slug), eq(skills.origin, "apprentissage")))
        .limit(1);
      return row?.ownerUserId ?? null;
    },

    /** Whose a skill is, or `undefined` if there is no such skill. Null owner means the deployment's. */
    async skillOwner(slug: string): Promise<string | null | undefined> {
      const [row] = await database
        .select({ ownerUserId: skills.ownerUserId })
        .from(skills)
        .where(eq(skills.slug, slug))
        .limit(1);
      return row ? row.ownerUserId : undefined;
    },

    /**
     * Whose a Bot is, or `undefined` if there is no such Bot.
     *
     * Read here rather than through the coworker store because the only question this file asks is
     * "may this person put their skill on that Bot", and a whole profile is more than that needs.
     */
    /**
     * Whether this Bot can be granted handing work on, or `undefined` if there is no such Bot.
     *
     * Any Bot that exists can: a built-in Bot runs `message_bot` in this process, and a Bot at its
     * own endpoint calls back for it through the signed tool callback, which reaches the same desk.
     */
    async agentCanHandOn(agentId: string): Promise<boolean | undefined> {
      const [row] = await database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        // A deleted Bot is not one anybody may be given, and answering about it at all would say it
        // had existed.
        .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
        .limit(1);
      return row ? true : undefined;
    },

    /**
     * Whether this Bot is one somebody could be handed work by, at all.
     *
     * The TARGET of a bot grant, unlike the grantee, may perfectly well run at its own endpoint —
     * being handed work is not the same as being able to hand it on. What it may not be is absent:
     * `ref` is bare text with no foreign key, so a typo stored happily, `message_bot` was offered,
     * and every hop refused as not-granted. That is the same row-that-cannot-work this check exists
     * to stop, arriving from the other side.
     */
    async agentIsRegistered(agentId: string): Promise<boolean> {
      const [row] = await database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
        .limit(1);
      return row !== undefined;
    },

    /**
     * Whether this deployment has an app by this id.
     *
     * The narrowest question a caller can ask about a server, and deliberately not `listServers`,
     * which materialises every tool and every grant in the deployment to answer. One row, one
     * column, one limit — this runs on the grant path, which is a person waiting on a switch.
     *
     * Existence only. Whether the app currently ADVERTISES a given tool is a different question and
     * is not asked here: a grant naming a tool a server has stopped offering is a supported state
     * ({@link GrantOnWithdrawnTool}), held and not offered, because what a vendor advertises today
     * is not what somebody decided yesterday. A grant naming no app at all is not that state.
     */
    async serverExists(serverId: string): Promise<boolean> {
      if (!serverId) return false;
      const [row] = await database
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId))
        .limit(1);
      return row !== undefined;
    },

    /**
     * Whether this server publishes an action named EXACTLY this.
     *
     * One indexed read on `mcp_tools`, and deliberately not `listServers`, which materialises every
     * tool and every grant in the deployment to answer. The comparison is `=` on the stored text and
     * so CASE-SENSITIVE: Arcade names are dotted and case-sensitive and are never normalized, and
     * `Gmail.SendEmail` is not `gmail.sendemail`.
     *
     * ASKED OF `vendor_name`, WHICH IS THE NAME THE QUESTION IS ABOUT. Every caller of this reaches
     * it holding an action out of the per-action authorization flow, and that flow speaks the
     * vendor's spelling from end to end: `grantsFor` lists what Arcade reports, the Authorize button
     * sends that back, the attempt row stores it, `?action=` carries it home and `authorize({
     * action })` is refused by the vendor under any other spelling. Asking `name` — this
     * deployment's own identifier, which for Arcade is the qualified name with its toolkit removed —
     * would make this gate answer false for every action that exists, and `/servers/:id/authorize`
     * would refuse the whole flow with "does not publish an action by that name".
     *
     * The two columns hold the same string for every other transport, so no other provider's gate
     * moves. See {@link mcpTools.vendorName}.
     */
    async serverPublishesAction(
      serverId: string,
      action: string,
    ): Promise<boolean> {
      if (!serverId || !action) return false;
      const [row] = await database
        .select({ name: vendorNameOf() })
        .from(mcpTools)
        .where(and(eq(mcpTools.serverId, serverId), eq(vendorNameOf(), action)))
        .limit(1);
      return row !== undefined;
    },

    async agentOwner(agentId: string): Promise<string | null | undefined> {
      const [row] = await database
        .select({ ownerUserId: agentProfiles.ownerUserId })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, agentId))
        .limit(1);
      return row ? row.ownerUserId : undefined;
    },

    async installSkill(input: {
      slug: string;
      title: string;
      summary: string;
      instructions: string;
      origin?: string;
      /** Whose it is. Null writes a skill for the whole deployment, which is an admin's to make. */
      ownerUserId: string | null;
      /**
       * The tools this skill needs, as `<serverId>/<toolName>` refs. Absent leaves whatever was
       * declared before; an empty array clears it, which is how a skill stops asking for anything.
       */
      tools?: string[];
      by: string;
      /**
       * Escouade : la personne qui écrit, depuis une route (voir `modifiablePar`). Absent pour les
       * écritures du serveur lui-même, comme le paquet au démarrage, qui ne passent pas par cette
       * règle.
       */
      editableBy?: SkillActor;
    }): Promise<void> {
      /*
       * Checked before anything is written, so a save is all-or-nothing from the caller's side: a
       * skill is never left saved with half its declarations because the fourth ref was a typo.
       */
      const declared =
        input.tools === undefined
          ? undefined
          : [...new Set(input.tools.map((ref) => ref.trim()).filter(Boolean))];
      if (declared !== undefined && declared.length > 0) {
        const known = await knownToolRefs(declared);
        const unknown = declared.filter((ref) => !known.has(ref));
        if (unknown.length > 0) {
          throw new PluginRefusedError(
            `No tool by that name has been seen here: ${unknown.join(", ")}. A skill names tools as serverId/toolName, and the server has to have been refreshed at least once.`,
            // No policy rule refused this; the name simply matches nothing. `rule` is what an audit
            // reader is shown as the reason, and inventing one here would put a rule in the trail
            // that nobody wrote.
            null,
          );
        }
      }

      const written = await database
        .insert(skills)
        .values({
          id: input.slug,
          slug: input.slug,
          ownerUserId: input.ownerUserId,
          title: input.title,
          summary: input.summary,
          instructions: input.instructions,
          origin: input.origin ?? "yours",
          installedBy: input.by,
        })
        // Editing keeps the owner it already had. Whose a skill is, is not something a re-save
        // should quietly change, and the route has already checked this person may edit it.
        // `installed_by` is left alone too: it records who first installed it, not who last saved.
        .onConflictDoUpdate({
          target: skills.slug,
          set: {
            title: input.title,
            summary: input.summary,
            instructions: input.instructions,
            /*
             * WHERE THE TEXT NOW COMES FROM, WRITTEN BESIDE THE TEXT.
             *
             * CRITERION. A save through here leaves `origin` saying what it says on an insert.
             *
             * REASON. `origin = 'catalogue'` is the condition the package seed (`tenant-package.ts`,
             * `setWhere`) overwrites a skill on at every boot. Leaving it standing after somebody
             * edited a shipped skill here kept the row eligible, so the next boot silently replaced
             * their edit with the package's text — the exact outcome that seed's own comment says
             * it exists to prevent ("rather than the package silently replacing something somebody
             * wrote").
             */
            /*
             * Sauf une compétence apprise (`docs/souverainete/apprentissage.md`) : la corriger ne
             * change ni sa propriétaire ni sa nature. Sans cela, une correction depuis la page
             * Compétences la sortirait de la livraison par personne et la montrerait aux admins.
             */
            origin: sql`CASE WHEN ${skills.origin} = 'apprentissage' THEN 'apprentissage' ELSE ${input.origin ?? "yours"} END`,
            updatedAt: new Date(),
          },
          ...(input.editableBy
            ? { setWhere: modifiablePar(input.editableBy) }
            : {}),
        })
        .returning({ slug: skills.slug });
      // Une ligne qui existe et que la condition ci-dessus a gardée : rien n'est écrit, ni les
      // déclarations d'outils ni le registre d'audit.
      if (written.length === 0) throw new SkillNotEditableError(input.slug);

      /*
       * Replaced wholesale rather than merged. What a skill needs is a set the author is editing, so
       * a save says what it is now; merging would make removing one a thing with no gesture for it.
       */
      if (declared !== undefined) {
        await database
          .delete(skillTools)
          .where(eq(skillTools.skillId, input.slug));
        if (declared.length > 0) {
          await database.insert(skillTools).values(
            declared.map((ref) => ({
              skillId: input.slug,
              ref,
              declaredBy: input.by,
            })),
          );
        }
      }

      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "skill",
        targetId: input.slug,
        payload: {
          actor: input.by,
          change: "skill_installed",
          skill: input.slug,
          // Recorded because it is what the skill will pull into a model's context once selection is
          // built. It changes nothing about what may be called; the grant still decides that.
          ...(declared === undefined ? {} : { declares: declared }),
        },
      });
    },

    async uninstallSkill(
      slug: string,
      by: string,
      /** Escouade : la personne qui supprime, depuis une route (voir `modifiablePar`). */
      editableBy?: SkillActor,
    ): Promise<void> {
      await database.transaction(async (transaction) => {
        const removed = await transaction
          .delete(skills)
          .where(
            and(
              eq(skills.slug, slug),
              editableBy ? modifiablePar(editableBy) : undefined,
            ),
          )
          .returning({ slug: skills.slug, ownerUserId: skills.ownerUserId });
        if (removed.length === 0 && editableBy) {
          const [kept] = await transaction
            .select({ slug: skills.slug })
            .from(skills)
            .where(eq(skills.slug, slug))
            .limit(1);
          // Elle existe, et n'est pas à cette personne : ses accords restent avec elle.
          if (kept) throw new SkillNotEditableError(slug);
        }
        /*
         * Escouade : la demande de partage encore ouverte sur cette compétence part avec elle
         * (statut `retiree`). Sans cela, l'admin lirait toujours le texte figé d'une compétence que
         * sa propriétaire a supprimée, et pourrait la valider sur la commande, reprise entre-temps
         * par une autre personne (`docs/souverainete/apprentissage.md`, section 6).
         */
        const proprietaire = removed[0]?.ownerUserId;
        if (proprietaire)
          await transaction
            .update(apprentissagePartages)
            .set({ statut: "retiree", decidedAt: sql`now()` })
            .where(
              and(
                eq(apprentissagePartages.skillSlug, slug),
                eq(apprentissagePartages.demandeurId, proprietaire),
                eq(apprentissagePartages.statut, "demandee"),
              ),
            );
        await transaction
          .delete(pluginGrants)
          .where(
            and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)),
          );
      });
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "skill",
        targetId: slug,
        payload: { actor: by, change: "skill_uninstalled", skill: slug },
      });
    },

    /**
     * The Bots one Bot has been granted, read fresh.
     *
     * NEVER CACHED. Whether one Bot may address another is a decision an administrator can change,
     * and a grant revoked a minute ago has to apply to the next hop rather than after a restart. It
     * is a single indexed read, which is the right price for that.
     */
    /**
     * The Bots this one may hand work to.
     *
     * Whatever the grantee's type. A Bot at its own endpoint is offered `message_bot` as a tool it
     * calls back for, and the call reaches the same handoff desk, grant check and caps as a built-in
     * Bot's (see `createCoordinationTools`). This used to keep only built-in grantees, from before
     * remote Bots could call back for coordination, which left every remote Bot's grant reading as
     * configured while no hop ever happened.
     *
     * The join keeps a grant held by a Bot that no longer exists from counting.
     *
     * In the personal edition, every other Bot, granted or not. There is one person and every Bot
     * is theirs, so there is nobody to keep one Bot from another, as there is nobody to keep an app
     * from a Bot (see `personal-defaults.ts`), and nobody else to grant it either: Personal
     * Assistant told the person it had no way to ask the Bot they had just picked.
     */
    async botsReachableFrom(agentId: string): Promise<string[]> {
      if (currentEdition() === "personal") {
        const rows = await database
          .select({ id: agents.id })
          .from(agents)
          .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
          .where(and(ne(agents.id, agentId), isNull(agentProfiles.deletedAt)));
        return rows.map((row) => row.id);
      }
      const rows = await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
        .where(
          and(eq(pluginGrants.kind, "bot"), eq(pluginGrants.agentId, agentId)),
        );
      return rows.map((row) => row.ref);
    },
  };
}
