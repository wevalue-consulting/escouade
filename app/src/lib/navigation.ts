import {
  type Icon,
  IconBolt,
  IconBox,
  IconClock,
  IconHelpCircle,
  IconPlug,
  IconSettings,
  IconShieldLock,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";

/**
 * Where a person can go in OpenBot, in one list.
 *
 * OpenBot's own sidebar draws it, and so does every skin that replaces the sidebar, so a destination
 * added here reaches every frame at once. One left out of a frame's own copy would simply be
 * missing from that skin, with nothing failing to say so.
 *
 * `section` says where OpenBot's sidebar puts each entry: `primary` destinations sit in its footer,
 * `account` ones in the menu under the person's name. A skin may group them its own way.
 *
 * Bots, Routines, Capabilities and Connections are each somebody's own, which is why they sit beside
 * each other and not inside Admin. Routines are the work your Bots do on a schedule, every Bot's on
 * one page, where somebody who wants a Bot to do something every morning looks first. Capabilities
 * are your skills and what your Bots remember about you; Connections are the apps a Bot reaches as
 * you. Capabilities links to `/capabilities` rather than a tab, so it stays lit on both of its tabs.
 */
export type NavigationItem = {
  id:
    | "bots"
    | "routines"
    | "capabilities"
    | "connections"
    | "admin"
    | "settings"
    | "decouvrir";
  label: string;
  to:
    | "/bots"
    | "/routines"
    | "/capabilities"
    | "/connections"
    | "/admin"
    | "/settings"
    | "/decouvrir";
  icon: Icon;
  section: "primary" | "account";
  /** Admin routes are guarded on the server; the entry is hidden from people who cannot open them. */
  adminOnly?: boolean;
};

export const NAVIGATION: readonly NavigationItem[] = [
  {
    id: "bots",
    label: t("Collègues IA", "Bots"),
    to: "/bots",
    icon: IconBolt,
    section: "primary",
  },
  {
    id: "routines",
    label: t("Tâches programmées", "Routines"),
    to: "/routines",
    icon: IconClock,
    section: "primary",
  },
  {
    id: "capabilities",
    label: t("Capacités", "Capabilities"),
    to: "/capabilities",
    icon: IconBox,
    section: "primary",
  },
  {
    id: "connections",
    label: t("Connexions", "Connections"),
    to: "/connections",
    icon: IconPlug,
    section: "primary",
  },
  {
    id: "admin",
    label: t("Administration", "Admin"),
    to: "/admin",
    icon: IconShieldLock,
    section: "account",
    adminOnly: true,
  },
  {
    id: "settings",
    label: t("Paramètres", "Settings"),
    to: "/settings",
    icon: IconSettings,
    section: "account",
  },
  /*
   * Escouade (#85, spec 03 §5) : revoir l'accueil à la demande. Escouade n'a pas de menu d'aide : le
   * menu du compte en tient lieu, et chaque habillage le reprend d'ici.
   */
  {
    id: "decouvrir",
    label: t("Découvrir", "Discover"),
    to: "/decouvrir",
    icon: IconHelpCircle,
    section: "account",
  },
];

/**
 * The destinations this person may open, in order. The personal edition has no Admin, since nobody
 * there administers anybody else. It has no Capabilities either: a person's skills and what their
 * Bots remember are on the Bots page, so there is one place fewer to go.
 *
 * Escouade (#84, spec 03 §6) : l'entrée « Escouade pour les organisations », que l'édition
 * personnelle mettait à la place d'Administration, est retirée. Elle présentait l'offre commerciale
 * de l'amont, qu'Escouade n'a pas.
 */
export function navigationFor(
  role: string | undefined,
  edition: "team" | "personal" = "team",
): readonly NavigationItem[] {
  if (edition === "personal") {
    return NAVIGATION.filter(
      (item) => item.id !== "capabilities" && item.id !== "admin",
    );
  }
  return NAVIGATION.filter((item) => !item.adminOnly || role === "admin");
}

/** `navigationFor` the signed-in person, on this deployment's edition. */
export function useNavigationItems(): readonly NavigationItem[] {
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  return navigationFor(user?.role, capabilities?.edition ?? "team");
}
