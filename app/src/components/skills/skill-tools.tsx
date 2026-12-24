import { RESEARCH_ROLES } from "@openbot/shared/research";
import { IconChevronRight, IconPlugOff, IconWorld } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { PageRows } from "@/components/layout/page-shell";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { plural, t } from "@/lib/i18n";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";
import { toolsUnread, unreadableToolsNotice } from "@/lib/plugins/tools-error";
import { undeclaredElsewhere } from "@/lib/skills/form";

/**
 * Which tools this skill says it needs.
 *
 * WHY IT MATTERS THAT THIS EXISTS AT ALL. Selection is over skills: before a run the deployment asks
 * its own model which skills the message needs, and the Bot is built with those skills' tools plus
 * every granted tool no skill claims. A deployment where no skill declares anything has nothing to
 * select on, so every Bot is offered its whole catalogue, which is the case the narrowing was built
 * to fix.
 *
 * A DECLARATION IS NOT A GRANT, and this is the one thing the screen has to get across. Anybody
 * signed in may write a skill; adding an MCP server is an administrator's decision. Naming a tool
 * here does not make it callable: the offer is intersected with what the Bot was granted. Said in the
 * section's description, because the failure it prevents is somebody ticking boxes expecting access.
 *
 * ONE ROW PER APP, AND A DIALOG FOR ITS TOOLS. The picker used to be a wrap of buttons per app, one
 * per tool, named in snake case with a pencil glyph on writes. At a dozen tools it read as noise,
 * and which ones were on did not survive a glance. A set of choices is a summary, a chevron and a
 * dialog in the layout skill's vocabulary, which is what each app's row is now.
 *
 * PART OF THE FORM, unlike granting. What a skill needs is the author's draft until they press save,
 * so the dialog changes the form's value and nothing else.
 */

/** One group of choices: an app, web research, or refs no app here offers. */
type ToolGroup = {
  key: string;
  title: string;
  media: ReactNode;
  tools: {
    ref: string;
    title: string;
    /** The vendor's own name, which is what its documentation calls it. */
    name?: string;
    description: string;
    writes: boolean;
  }[];
  /** Refs no app here offers: shown so they can be removed, never offered for adding. */
  unavailable?: boolean;
  /**
   * Escouade (#692) : une application dont la liste n'a pas pu être lue, et ce que la personne en
   * lit. Une ligne qui n'ouvre rien quand il n'y a rien à cocher. Escouade (#939) : elle s'ouvre sur les
   * outils que la compétence en a déjà déclarés, pour qu'ils se retirent.
   */
  unreadable?: string;
};

/** `create_routine` → "Create routine". The raw name stays on the row's tooltip. */
function toolTitle(name: string): string {
  const words = name.replace(/[_-]+/g, " ").trim();
  return words ? words[0]?.toUpperCase() + words.slice(1) : name;
}

/**
 * A tool's description is written for the model and often runs to a paragraph. Its first sentence
 * is what a person needs to tell the tools apart.
 */
function firstSentence(text: string): string {
  const trimmed = text.trim();
  const end = trimmed.search(/[.!?](\s|$)/);
  return end === -1 ? trimmed : trimmed.slice(0, end + 1);
}

function summary(held: number, total: number, unavailable?: boolean): string {
  if (unavailable)
    return held === 1
      ? t("1 outil", "1 tool")
      : t(`${held} ${plural(held, "outil", "outils")}`, `${held} tools`);
  if (held === 0) return t("Aucun", "None");
  if (held === total)
    return total === 1
      ? t("1 outil", "1 tool")
      : t(`Les ${total} outils`, `All ${total} tools`);
  return t(
    `${held} ${plural(held, "outil", "outils")} sur ${total}`,
    `${held} of ${total} tools`,
  );
}

export function SkillTools({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (refs: string[]) => void;
}) {
  const plugins = useQuery(pluginsPageQueryOptions());
  const [open, setOpen] = useState<string | null>(null);
  const held = new Set(selected);

  const toggle = (ref: string, on: boolean) => {
    /*
     * Rebuilt rather than mutated, so the array handed to the form is a new one. React Form compares
     * by reference; mutating in place leaves the field looking unchanged and Save disabled.
     */
    onChange(
      on
        ? [...selected.filter((each) => each !== ref), ref]
        : selected.filter((each) => each !== ref),
    );
  };

  if (plugins.isPending) return null;
  if (!plugins.data) {
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {t(
          "Les outils n'ont pas pu être chargés. Rechargez la page.",
          "Couldn't load the tools. Reload the page.",
        )}
      </p>
    );
  }

  /* Only apps that offer something: a heading with nothing under it reads as a failed draw. */
  const servers = plugins.data.servers.filter(
    (server) => server.tools.length > 0,
  );
  /*
   * Declared, and offered by nothing connected here. Shown rather than dropped: a package ships
   * skills declaring tools for apps nobody has added yet, and leaving them out would state part of
   * the declaration as if it were all of it.
   */
  const notOffered = undeclaredElsewhere(
    selected,
    servers.flatMap((server) => server.tools.map((tool) => tool.ref)),
  );

  /*
   * Escouade (#692) : une application sans outils dont la dernière lecture a échoué n'est pas une
   * application qui ne propose rien. Gardée, sur une ligne qui le dit, seulement quand le serveur a
   * écrit cette phrase pour la personne (`unreadableToolsNotice`).
   *
   * Escouade (#939) : ou quand la compétence a déjà déclaré des outils de cette application. Ils ne vont
   * pas sous « Non disponible ici », qui dit que l'application manque. Un administrateur, qui reçoit le
   * diagnostic brut et non la phrase, lit alors une phrase d'ici, jamais le diagnostic.
   */
  const unreadable = plugins.data.servers.flatMap((server) => {
    if (!toolsUnread(server)) return [];
    const declared = notOffered.filter((ref) =>
      ref.startsWith(`${server.id}/`),
    );
    const notice =
      unreadableToolsNotice(server) ??
      (declared.length > 0
        ? t(
            "La liste des outils de cette application n'a pas pu être lue.",
            "This app's list of tools couldn't be read.",
          )
        : null);
    return notice ? [{ server, notice, declared }] : [];
  });
  const unread = new Set(unreadable.flatMap(({ declared }) => declared));
  const elsewhere = notOffered.filter((ref) => !unread.has(ref));

  const groups: ToolGroup[] = [
    ...servers.map((server) => ({
      key: server.id,
      title: server.title,
      media: <PluginLogo logo={server.logo} name={server.title} />,
      tools: server.tools.map((tool) => ({
        ref: tool.ref,
        title: toolTitle(tool.name),
        name: tool.name,
        description: firstSentence(tool.description) || tool.name,
        writes: tool.effect === "write",
      })),
    })),
    ...unreadable.map(({ server, notice, declared }) => ({
      key: server.id,
      title: server.title,
      media: <PluginLogo logo={server.logo} name={server.title} />,
      tools: declared.map((ref) => ({
        ref,
        title: ref,
        description: t(
          "Déjà demandé par cette compétence.",
          "Already asked for by this skill.",
        ),
        writes: false,
      })),
      unreadable: notice,
    })),
    {
      key: "research",
      title: t("Recherche sur le web", "Web research"),
      media: <IconWorld />,
      tools: RESEARCH_ROLES.map((role) => ({
        ref: role.ref,
        title: role.label,
        description: t(
          "Utilise l'application de recherche dont dispose le collègue IA.",
          "Uses whichever research app the Bot has.",
        ),
        writes: false,
      })),
    },
    ...(elsewhere.length > 0
      ? [
          {
            key: "elsewhere",
            title: t("Non disponible ici", "Not available here"),
            media: <IconPlugOff />,
            unavailable: true,
            tools: elsewhere.map((ref) => ({
              ref,
              title: ref,
              description: t(
                "Aucune application ici ne le propose.",
                "No app here offers this.",
              ),
              writes: false,
            })),
          },
        ]
      : []),
  ];
  // Le dernier outil retiré d'une liste non lue ne laisse rien à montrer : la fenêtre se ferme.
  const current = groups.find(
    (group) => group.key === open && group.tools.length > 0,
  );

  return (
    <>
      <PageRows>
        {groups.map((group, index) => {
          const count = group.tools.filter((tool) => held.has(tool.ref)).length;
          /* Read-only: the state as a value, no chevron, nothing to open. */
          if (group.unreadable !== undefined && group.tools.length === 0) {
            return (
              <div data-testid={`unreadable-${group.key}`} key={group.key}>
                <Item size="sm">
                  <ItemMedia variant="icon">{group.media}</ItemMedia>
                  <ItemContent>
                    <ItemTitle>{group.title}</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {group.unreadable}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-xs">
                      {t("Indisponible", "Unavailable")}
                    </span>
                  </ItemActions>
                </Item>
                {index !== groups.length - 1 && <Separator />}
              </div>
            );
          }
          return (
            <div key={group.key}>
              {/* A real button with no children: children passed to `render` replace the row's own. */}
              <Item
                render={
                  <button onClick={() => setOpen(group.key)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">{group.media}</ItemMedia>
                <ItemContent>
                  <ItemTitle>{group.title}</ItemTitle>
                  <ItemDescription
                    className={
                      group.unreadable === undefined
                        ? undefined
                        : "line-clamp-none"
                    }
                  >
                    {group.unreadable !== undefined
                      ? group.unreadable
                      : group.unavailable
                        ? t(
                            "Cette compétence les demande, mais aucune application ici ne les propose.",
                            "This skill asks for these, but no app here offers them.",
                          )
                        : count > 0
                          ? group.tools
                              .filter((tool) => held.has(tool.ref))
                              .map((tool) => tool.title)
                              .join(", ")
                          : group.tools.length === 1
                            ? t("1 outil", "1 tool")
                            : t(
                                `${group.tools.length} outils`,
                                `${group.tools.length} tools`,
                              )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {summary(
                      count,
                      group.tools.length,
                      group.unavailable || group.unreadable !== undefined,
                    )}
                  </span>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              {index !== groups.length - 1 && <Separator />}
            </div>
          );
        })}
      </PageRows>

      <Dialog
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        open={current !== undefined}
      >
        {current ? (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{current.title}</DialogTitle>
              <DialogDescription>
                {current.unreadable !== undefined
                  ? t(
                      `${current.unreadable} Cette compétence garde les outils qu'elle demandait. Décochez-en un pour le retirer.`,
                      `${current.unreadable} This skill keeps the tools it asked for. Untick one to remove it.`,
                    )
                  : current.unavailable
                    ? t(
                        "Ils ne font rien tant qu'un administrateur n'a pas ajouté l'application. Décochez-en un pour le retirer de la compétence.",
                        "These do nothing until an admin adds the app. Untick one to remove it from the skill.",
                      )
                    : t(
                        "Utiliser cette compétence charge les outils cochés pour la réponse.",
                        "Using this skill loads the tools you tick for that reply.",
                      )}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="mt-4 overflow-y-auto">
              <div className="flex flex-col gap-px">
                {current.tools.map((tool) => (
                  <Item
                    key={tool.ref}
                    size="sm"
                    title={tool.name}
                    variant="muted"
                  >
                    <ItemContent>
                      <ItemTitle>{tool.title}</ItemTitle>
                      <ItemDescription>{tool.description}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Writes are marked: "this one changes something at the vendor" is the part
                       * worth seeing before ticking it.
                       */}
                      {tool.writes ? (
                        <span className="text-warning text-xs">
                          {t("modifie des données", "changes things")}
                        </span>
                      ) : null}
                      <Checkbox
                        aria-label={t(
                          `Utiliser ${tool.title}`,
                          `Use ${tool.title}`,
                        )}
                        checked={held.has(tool.ref)}
                        onCheckedChange={(checked) =>
                          toggle(tool.ref, checked === true)
                        }
                      />
                    </ItemActions>
                  </Item>
                ))}
              </div>
            </DialogBody>
            <DialogFooter className="mt-4 justify-between">
              {current.unavailable || current.unreadable !== undefined ? (
                <span />
              ) : (
                <Button
                  onClick={() => {
                    const refs = current.tools.map((tool) => tool.ref);
                    const all = refs.every((ref) => held.has(ref));
                    onChange(
                      all
                        ? selected.filter((ref) => !refs.includes(ref))
                        : [
                            ...selected,
                            ...refs.filter((ref) => !held.has(ref)),
                          ],
                    );
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {current.tools.every((tool) => held.has(tool.ref))
                    ? t("Tout décocher", "Clear all")
                    : t("Tout cocher", "Select all")}
                </Button>
              )}
              <Button onClick={() => setOpen(null)} size="sm" type="button">
                {t("Terminé", "Done")}
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
