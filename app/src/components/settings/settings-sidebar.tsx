import {
  IconArrowLeft,
  IconBell,
  IconBook,
  IconBrowser,
  IconChecks,
  IconDeviceDesktop,
  IconHistory,
  IconKey,
  IconLayoutGrid,
  IconListCheck,
  IconLock,
  IconSettings,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import { SidebarBrand, SidebarPerson } from "@/components/layout/escouade-band";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { plural, t } from "@/lib/i18n";
import { managePaths } from "@/lib/manage-paths";
import { recordingHasDestination } from "@/lib/recorder/destination";
import { mayOpenSetup, setupChecklistQueryOptions } from "@/lib/setup/queries";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

type SettingsSidebarItem = {
  /**
   * Whether this entry lights only on its own route.
   *
   * On for an entry whose path is a prefix of another's, which is the only reason to want it. Off
   * everywhere else, so an entry stays lit on the pages beneath it.
   */
  exact?: boolean;
  /** Shown only inside OpenBot Desktop, which is what the page reads from. */
  desktopOnly?: boolean;
  icon: React.ComponentType<{ className?: string }>;
  linkOptions: LinkOptions;
  title: string;
  setup?: boolean;
};

export const SETTINGS_SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  {
    title: t("Général", "General"),
    icon: IconSettings,
    /* `/settings` prefixes every other route here, and would otherwise light up on all of them. */
    exact: true,
    linkOptions: { to: "/settings" },
  },
  {
    /* Where updates go for every Bot at once; how much each Bot sends is on that Bot's page. */
    title: t("Notifications", "Notifications"),
    icon: IconBell,
    linkOptions: { to: "/settings/notifications" },
  },
  {
    /* Whether Bots ask first, and rules for every Bot. Team settings are an administrator's. */
    title: t("Validations", "Approvals"),
    icon: IconChecks,
    linkOptions: { to: "/settings/approvals" },
  },
  {
    /*
     * The browsers signed in to the Recorder extension as you; each can be disconnected here. Shown
     * only while a recording has somewhere to go (`settingsSidebarItems`, lib/recorder/destination.ts).
     */
    title: t("Navigateurs", "Browsers"),
    icon: IconBrowser,
    linkOptions: { to: "/settings/browsers" },
  },
  {
    /* What the deployment has and still needs: onboarding's checklist, to come back to. */
    title: t("Configuration", "Setup"),
    icon: IconListCheck,
    linkOptions: { to: "/settings/setup" },
    setup: true,
  },
  {
    /* Logins saved from a Bot's private sign-in form. */
    title: t("Mots de passe", "Passwords"),
    icon: IconKey,
    linkOptions: { to: "/settings/passwords" },
  },
  {
    /* What OpenBot runs here and the memory it takes, with Restart and Stop. */
    title: t("Cet ordinateur", "This computer"),
    icon: IconDeviceDesktop,
    desktopOnly: true,
    linkOptions: { to: "/settings/this-computer" },
  },
  {
    /* The same mark Admin gives UI Components. It is the same subject seen from the other side. */
    title: t("Galerie de composants", "Components gallery"),
    icon: IconLayoutGrid,
    linkOptions: { to: "/settings/components-gallery" },
  },
];

/**
 * What the personal edition keeps of Admin. There is no Admin there, and the one person still stores
 * keys, writes skills, resets the computer and reads the trail. Apps are not here:
 * adding one and connecting it are the same step, on Connections, which also links here for keys and
 * saved logins.
 */
const PERSONAL_SETTINGS_SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  {
    title: t("Clés", "Keys"),
    icon: IconLock,
    linkOptions: { to: "/settings/credentials" },
  },
  {
    title: t("Compétences", "Skills"),
    icon: IconBook,
    linkOptions: { to: "/settings/skills" },
  },
  {
    title: t("Ordinateur", "Computer"),
    icon: IconDeviceDesktop,
    linkOptions: { to: "/settings/computer" },
  },
  {
    title: managePaths("personal").auditLabel,
    icon: IconHistory,
    linkOptions: { to: "/settings/activity" },
  },
];

export function settingsSidebarItems(
  edition: "team" | "personal",
): SettingsSidebarItem[] {
  // Escouade : connecter le Recorder sert à enregistrer, et un enregistrement n'a plus de destination.
  const shown = SETTINGS_SIDEBAR_ITEMS.filter(
    (item) =>
      recordingHasDestination() || item.linkOptions.to !== "/settings/browsers",
  );
  // Passwords is called Saved logins there, as on Connections.
  return edition === "personal"
    ? [
        ...shown.map((item) =>
          item.linkOptions.to === "/settings/passwords"
            ? {
                ...item,
                title: t("Identifiants enregistrés", "Saved logins"),
              }
            : item,
        ),
        ...PERSONAL_SETTINGS_SIDEBAR_ITEMS,
      ]
    : shown;
}

export function SettingsSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const canSetUp = mayOpenSetup(user, capabilities);
  /*
   * What an admin can act on, counted beside Setup: rows that need setup and say how. Onboarding
   * leaves the checklist out, so this is where an admin learns something is waiting on them. Never
   * asked for anybody else, who could not fix any of it.
   */
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: canSetUp,
  }).data;
  const toFix =
    checklist?.audience === "admin"
      ? checklist.rows.filter(
          (row) => row.status === "needs_setup" && row.fix !== null,
        ).length
      : 0;
  const items = settingsSidebarItems(capabilities?.edition ?? "team");
  return (
    <Sidebar
      navigationLabel={t("Paramètres", "Settings")}
      variant="inset"
      {...props}
    >
      {/* Matched to the app sidebar's header, as Admin's is. See admin-sidebar.tsx. */}
      <SidebarHeader className="h-12 p-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  <IconArrowLeft
                    aria-hidden="true"
                    className="size-4 shrink-0"
                  />
                  <span className="sr-only">
                    {t("Retour à l'application", "Back to app")} ·{" "}
                  </span>
                  <SidebarBrand />
                </Link>
              )}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {/*
         * Group outside menu, as Admin has it. The other way round nests a list item inside a div
         * inside the `ul`, which is not markup a list is allowed to be made of.
         */}
        <SidebarGroup>
          <SidebarMenu className="gap-px">
            {items
              .filter(
                (option) =>
                  (!option.setup || canSetUp) &&
                  (!option.desktopOnly || desktopShell() !== null),
              )
              .map((option) => (
                <SidebarMenuItem key={option.title}>
                  <SidebarMenuButton
                    render={(props) => (
                      <Link
                        {...option.linkOptions}
                        activeOptions={{ exact: option.exact ?? false }}
                        activeProps={{ className: "bg-foreground/5" }}
                        {...props}
                      >
                        <option.icon className="mr-2 h-4 w-4" />
                        {option.title}
                        {option.setup && toFix > 0 ? (
                          <span className="sr-only">
                            {t(
                              `, ${toFix} ${plural(toFix, "élément à configurer", "éléments à configurer")}`,
                              `, ${toFix} ${toFix === 1 ? "needs" : "need"} setup`,
                            )}
                          </span>
                        ) : null}
                      </Link>
                    )}
                  />
                  {option.setup && toFix > 0 ? (
                    <SidebarMenuBadge aria-hidden="true">
                      {toFix}
                    </SidebarMenuBadge>
                  ) : null}
                </SidebarMenuItem>
              ))}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarPerson />
      <SidebarRail />
    </Sidebar>
  );
}
