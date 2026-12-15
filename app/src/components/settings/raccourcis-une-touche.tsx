// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { formatHotkey, HOTKEYS, type Hotkey } from "@/lib/hotkeys/hotkeys";
import { t } from "@/lib/i18n";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";

/**
 * Escouade (#1467) : l'interrupteur des raccourcis d'une seule touche (Maj+N). Le critère 12.10 du
 * RGAA demande de pouvoir les couper : un logiciel de dictée, ou une frappe faite hors d'un champ,
 * les déclenche sans qu'on le veuille. Actifs tant que la personne n'a rien choisi. Le choix suit
 * son compte, sur tous ses appareils, comme les points de suivi.
 */
export function CharacterKeyShortcutsRow() {
  const preferences = useUserPreferences();
  const save = useMutation(
    saveUserPreferencesMutationOptions(useQueryClient(), preferences.userId),
  );
  // L'interrupteur suit l'appui pendant l'enregistrement, puis la réponse enregistrée.
  const chosen =
    (save.isPending ? save.variables?.characterKeyShortcuts : undefined) ??
    preferences.data?.characterKeyShortcuts;
  const on = chosen !== "off";
  const keys = (HOTKEYS as readonly Hotkey[])
    .filter((hotkey) => hotkey.characterKey === true)
    .map((hotkey) => formatHotkey(hotkey.combo).join("+"))
    .join(", ");
  return (
    <>
      <Item size="sm">
        <ItemContent>
          <ItemTitle>
            {t("Raccourcis d'une seule touche", "Single-key shortcuts")}
          </ItemTitle>
          <ItemDescription>
            {on
              ? t(
                  `Activés (${keys}). Désactivez-les si un logiciel de dictée, ou une frappe faite hors d'un champ, les déclenche sans que vous le vouliez.`,
                  `On (${keys}). Turn them off if dictation software, or typing outside a field, sets them off when you did not mean to.`,
                )
              : t(
                  `Désactivés : ${keys} ne fait plus rien hors d'un champ.`,
                  `Off: ${keys} does nothing outside a field.`,
                )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={t(
              "Raccourcis d'une seule touche",
              "Single-key shortcuts",
            )}
            checked={on}
            disabled={preferences.isPending || save.isPending}
            onCheckedChange={(next) =>
              save.mutate({ characterKeyShortcuts: next ? "on" : "off" })
            }
          />
        </ItemActions>
      </Item>
      {save.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {save.error.message}
        </p>
      ) : null}
    </>
  );
}
