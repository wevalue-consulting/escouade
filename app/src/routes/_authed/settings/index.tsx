import { IconLanguage, IconSunMoon } from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";
import React from "react";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { AiModelSection } from "@/components/settings/ai-connection";
import { MessageListPreference } from "@/components/settings/message-list-preference";
import { NameRow } from "@/components/settings/profile";
import { CharacterKeyShortcutsRow } from "@/components/settings/raccourcis-une-touche";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { UsageDataSection } from "@/components/settings/usage-data";
import { useTheme } from "@/components/theme-provider";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { formatHotkey, HOTKEYS } from "@/lib/hotkeys/hotkeys";
import { chooseLocale, LOCALES, type Locale, locale, t } from "@/lib/i18n";
import { deProduit, PRODUCT } from "@/lib/product-name";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";

export const Route = createFileRoute("/_authed/settings/")({
  staticData: { titre: { ecran: () => t("Paramètres", "Settings") } },
  component: RouteComponent,
});

function RouteComponent() {
  /*
   * The measurements that used to be written out here now live in `PageShell`, which Skills, Admin
   * and this screen all render through. The reason they match is no longer that somebody remembered
   * to copy them.
   *
   * Connected accounts used to be a section below. It is its own screen now: a connector can need
   * more from a person than one switch, and a section cannot grow a page's worth of that.
   */
  return (
    <PageShell
      description={t(
        `Votre nom, l'apparence ${deProduit()} et les consignes que suit chaque collègue IA.`,
        `Set your name, how ${PRODUCT} looks, and the instructions every Bot follows.`,
      )}
      title={t("Général", "General")}
    >
      {/*
       * What OpenBot and every Bot know of the person, first: their name and how they want things done. Both are free
       * text, so both are a summary that opens a dialog.
       */}
      <PageSection title={t("À propos de vous", "About you")}>
        <PageRows>
          <NameRow />
          <Separator />
          <StandingInstructionsRow />
        </PageRows>
      </PageSection>
      {/* Only in OpenBot Desktop, which holds the AI connection and changes it in its own window. */}
      <AiModelSection />
      {/* Only in OpenBot Desktop, which sends usage data and keeps this choice. */}
      <UsageDataSection />
      {/*
       * Escouade (#182, spec 09, question 2) : pas d'habillage à choisir. Ceux d'OpenBot ne sont pas
       * retenus ; ils sont masqués en v1 et retirés ensuite (#200). Voir `parseStoredSkin`.
       */}
      <PageSection title={t("Apparence", "Appearance")}>
        <PageRows>
          <ThemeRow />
          <Separator />
          <LanguageRow />
        </PageRows>
        <MessageListPreference />
      </PageSection>
      {/*
       * Drawn from the same registry the listeners match against, so this list is what the keys
       * actually do rather than what somebody remembered they did. Read-only on purpose: these
       * are not rebindable, and a row with nothing to click says so by having nothing to click.
       * Escouade (#1467) : sauf l'interrupteur des raccourcis d'une seule touche, en dernier.
       */}
      <PageSection title={t("Raccourcis clavier", "Keyboard shortcuts")}>
        <PageRows>
          {HOTKEYS.map((hotkey, index) => (
            <React.Fragment key={hotkey.id}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t(hotkey.label.fr, hotkey.label.en)}</ItemTitle>
                  <ItemDescription>
                    {t(hotkey.description.fr, hotkey.description.en)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="flex gap-1">
                    {formatHotkey(hotkey.combo).map((part) => (
                      <kbd
                        className="rounded-md border bg-muted px-1.5 py-0.5 font-sans text-xs text-muted-foreground"
                        key={part}
                      >
                        {part}
                      </kbd>
                    ))}
                  </span>
                </ItemActions>
              </Item>
              {index !== HOTKEYS.length - 1 && <Separator />}
            </React.Fragment>
          ))}
          <Separator />
          <CharacterKeyShortcutsRow />
        </PageRows>
      </PageSection>
    </PageShell>
  );
}

/**
 * Le thème : celui du système par défaut, ou clair, ou sombre (Modern Web Guidance,
 * « dark-mode-toggle »). Le choix « Système » dit ce que le système demande en ce moment. Gardé dans
 * ce navigateur seulement, comme la langue.
 */
function ThemeRow() {
  const { preference, setPreference, systemDark } = useTheme();
  const names: Record<ThemePreference, string> = {
    system: systemDark
      ? t("Système (actuellement sombre)", "System (currently dark)")
      : t("Système (actuellement clair)", "System (currently light)"),
    light: t("Clair", "Light"),
    dark: t("Sombre", "Dark"),
  };
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconSunMoon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t("Thème", "Theme")}</ItemTitle>
        <ItemDescription>
          {t(
            `L'apparence ${deProduit()} dans ce navigateur : celle du système, claire ou sombre.`,
            `How ${PRODUCT} looks in this browser: the system's, light or dark.`,
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select
          value={preference}
          onValueChange={(value) => {
            const next = THEME_PREFERENCES.find((known) => known === value);
            if (next) setPreference(next);
          }}
        >
          <SelectTrigger aria-label={t("Thème", "Theme")}>
            <SelectValue>{names[preference]}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            {THEME_PREFERENCES.map((id) => (
              <SelectItem key={id} value={id}>
                {names[id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}

/** Each language is named in itself, so a person who cannot read the current one still finds theirs. */
const LANGUAGE_NAMES: Record<Locale, string> = {
  fr: "Français",
  en: "English",
};

/**
 * The interface language. It is kept in this browser only, and choosing one reloads the page so
 * every text is drawn in it from the start.
 */
function LanguageRow() {
  const current = locale();
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconLanguage />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t("Langue", "Language")}</ItemTitle>
        <ItemDescription>
          {t(
            "La langue de l'interface dans ce navigateur. Changer de langue recharge la page.",
            "The interface language in this browser. Changing it reloads the page.",
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select
          value={current}
          onValueChange={(value) => {
            const next = LOCALES.find((known) => known === value);
            if (next && next !== current) chooseLocale(next);
          }}
        >
          <SelectTrigger aria-label={t("Langue", "Language")}>
            <SelectValue>{LANGUAGE_NAMES[current]}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            {LOCALES.map((id) => (
              <SelectItem key={id} lang={id} value={id}>
                {LANGUAGE_NAMES[id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}
