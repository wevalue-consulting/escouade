import {
  IconBooks,
  IconBrain,
  IconBuildingBank,
  IconChecks,
  IconChevronRight,
  IconCode,
  IconDeviceDesktop,
  IconFileText,
  IconKey,
  IconLayoutGrid,
  IconListDetails,
  IconLockAccess,
  IconPuzzle,
  IconRadar,
  IconShieldCheck,
  IconUsers,
  IconZoomQuestion,
} from "@tabler/icons-react";
import {
  createFileRoute,
  Link,
  type LinkOptions,
} from "@tanstack/react-router";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { t } from "@/lib/i18n";
import { deProduit, PRODUCT } from "@/lib/product-name";

export const Route = createFileRoute("/_authed/admin/")({
  staticData: { titre: { ecran: () => t("Administration", "Admin") } },
  component: RouteComponent,
});

/**
 * Grouped by what the decision is about rather than by how the code is organised.
 *
 * "What Bots can reach" is the group an administrator arrives worrying about, so it goes first.
 * Everything in it either grants a capability or fences one in.
 */
const SECTIONS: {
  title: string;
  description: string;
  items: {
    description: string;
    icon: React.ComponentType<{ className?: string }>;
    linkOptions: LinkOptions;
    title: string;
  }[];
}[] = [
  {
    title: t(
      "Ce que les collègues IA peuvent atteindre",
      "What Bots can reach",
    ),
    description: t(
      `Contrôlez ce à quoi les collègues IA accèdent en dehors ${deProduit()}.`,
      `Control what Bots can access outside ${PRODUCT}.`,
    ),
    items: [
      {
        title: t("Identifiants", "Credentials"),
        description: t(
          "Gérez les clés et les jetons de ce déploiement.",
          "Manage this deployment’s keys and tokens.",
        ),
        icon: IconKey,
        linkOptions: { to: "/admin/credentials" },
      },
      {
        title: t("Règles d'action", "Boundaries"),
        description: t(
          "Définissez les actions qu'aucun collègue IA ne peut faire.",
          "Define actions that no Bot may take.",
        ),
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/boundaries" },
      },
      {
        title: t("Validations", "Approvals"),
        description: t(
          "Choisissez les actions qui demandent une validation pour les collègues IA des membres.",
          "Choose which actions require approval for members’ Bots.",
        ),
        icon: IconChecks,
        linkOptions: { to: "/admin/approvals" },
      },
      {
        title: t("Ordinateurs", "Computers"),
        description: t(
          "Gérez les ordinateurs qui exécutent les outils des collègues IA, quand ceux qui sont inactifs s'arrêtent, et où ils peuvent se connecter.",
          "Manage the computers that run Bot tools, when idle ones stop, and where they can connect.",
        ),
        icon: IconDeviceDesktop,
        linkOptions: { to: "/admin/computers" },
      },
    ],
  },
  {
    title: t("Ce que les collègues IA peuvent faire", "What Bots can do"),
    description: t(
      "Configurez les modèles, applications, compétences et composants d'interface proposés aux collègues IA.",
      "Configure the models, apps, skills, and UI components available to Bots.",
    ),
    items: [
      // Escouade (#97) : le catalogue de collègues IA (spec 02 §2).
      {
        title: t("Catalogue", "Catalogue"),
        description: t(
          "Installez des collègues IA préparés pour l'administration, avec les droits et les règles d'action de leur fiche.",
          "Install Bots prepared for public administration, with the grants and approval rules of their entry.",
        ),
        icon: IconBooks,
        linkOptions: { to: "/admin/catalogue" },
      },
      {
        title: t("Applications", "Plugins"),
        description: t(
          "Connectez des services, choisissez les collègues IA qui peuvent les utiliser, et validez les serveurs MCP.",
          "Connect services, choose which Bots can use them, and approve MCP servers.",
        ),
        icon: IconPuzzle,
        linkOptions: { to: "/admin/plugins" },
      },
      {
        title: t("Fournisseurs", "Providers"),
        description: t(
          "Voyez quel fournisseur sert les modèles de vos collègues IA, et choisissez les modèles qu'ils peuvent utiliser.",
          "See which provider serves your Bots' models, and choose which models they may use.",
        ),
        icon: IconBrain,
        linkOptions: { to: "/admin/providers" },
      },
      {
        title: t("Compétences", "Skills"),
        description: t(
          "Créez des consignes réutilisables que les agents lancent avec /.",
          "Create reusable instructions people can run with /.",
        ),
        icon: IconFileText,
        linkOptions: { to: "/admin/skills" },
      },
      {
        title: t("Points de suivi", "Check-ins"),
        description: t(
          "Activez ou désactivez les points de suivi, limitez-les, et voyez à quelle fréquence les agents donnent suite à ce que les collègues IA proposent.",
          "Turn check-ins on or off, limit them, and see how often people start what Bots raise.",
        ),
        icon: IconRadar,
        linkOptions: { to: "/admin/proactive" },
      },
      {
        title: t("Composants d'interface", "UI components"),
        description: t(
          "Gérez les composants personnalisés que les collègues IA peuvent afficher dans les conversations.",
          "Manage custom components that Bots can display in conversations.",
        ),
        icon: IconLayoutGrid,
        linkOptions: { to: "/admin/components" },
      },
      {
        title: t("Banc d'essai", "Playground"),
        description: t(
          "Écrivez un composant et voyez-le s'afficher pendant la saisie.",
          "Write a component and watch it render as you type.",
        ),
        icon: IconCode,
        linkOptions: { to: "/admin/playground" },
      },
    ],
  },
  {
    title: t("Qui peut entrer", "Who can get in"),
    description: "",
    items: [
      {
        title: t("Personnes", "People"),
        description: t(
          "Consultez les membres, gérez les rôles d'administrateur et retirez des accès.",
          "Review members, manage admin roles, and remove access.",
        ),
        icon: IconUsers,
        linkOptions: { to: "/admin/people" },
      },
      {
        title: t("Permissions", "Permissions"),
        description: t(
          "Choisissez ce que les agents peuvent faire avec les collègues IA, pour tout le monde et par rôle ou groupe.",
          "Choose what people may do with Bots, for everybody and per role or group.",
        ),
        icon: IconLockAccess,
        linkOptions: { to: "/admin/permissions" },
      },
      {
        title: t("Fournisseurs d'identité", "Identity providers"),
        description: t(
          "Configurez le fournisseur de connexion de votre organisation pour chaque domaine de messagerie, et imposez le SSO.",
          "Configure your company’s sign-in provider for each email domain, and require SSO.",
        ),
        icon: IconBuildingBank,
        linkOptions: { to: "/admin/identity-providers" },
      },
    ],
  },
  {
    title: t("Ce qui s'est passé", "What happened"),
    description: "",
    items: [
      {
        title: t("Registre", "Audit"),
        description: t(
          `Consultez les actions faites dans ${PRODUCT} et qui les a faites, et enregistrez les commandes des collègues IA.`,
          `Review actions taken in ${PRODUCT} and who took them, and record Bots' commands.`,
        ),
        icon: IconListDetails,
        linkOptions: { to: "/admin/audit" },
      },
      {
        title: t("Ce qui se passerait", "What would happen"),
        description: t(
          `Demandez ce que ferait ${PRODUCT} si un collègue IA faisait une action, et voyez quel contrôle décide.`,
          `Ask what ${PRODUCT} would do if a Bot took an action, and see which control decides.`,
        ),
        icon: IconZoomQuestion,
        linkOptions: { to: "/admin/what-if" },
      },
    ],
  },
];

function RouteComponent() {
  return (
    <PageShell
      description={t(
        "Gérez les paramètres qui s'appliquent à tous les agents et à tous les collègues IA de ce déploiement.",
        "Manage settings that apply to everyone and every Bot in this deployment.",
      )}
      title={t("Administration", "Admin")}
    >
      {SECTIONS.map((section) => (
        <PageSection
          description={section.description || undefined}
          key={section.title}
          title={section.title}
        >
          <PageRows>
            {section.items.map((item, index) => (
              <StaggerItem index={index} key={item.title}>
                {/*
                 * The whole row is the link, not a chevron somebody has to aim at: every row here
                 * goes exactly one place, so there is nothing else the row could mean.
                 */}
                <Item
                  render={(props) => <Link {...item.linkOptions} {...props} />}
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <item.icon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{item.title}</ItemTitle>
                    <ItemDescription>{item.description}</ItemDescription>
                  </ItemContent>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Item>
                {index !== section.items.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        </PageSection>
      ))}
    </PageShell>
  );
}
