// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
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
 * son compte, sur tous ses appareils, comme les points de suivi. Tant que ses préférences ne sont
 * pas lues (chargement, erreur), les raccourcis marchent, comme par défaut : la ligne dit l'erreur.
 */
export function CharacterKeyShortcutsRow() {
  const descriptionId = useId();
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
          {/* Escouade (#2191) : jamais coupé à deux lignes, la suite ne se lirait nulle part. */}
          <ItemDescription className="line-clamp-none" id={descriptionId}>
            {preferences.error ? (
              <span className="text-destructive" role="alert">
                {t(
                  "Impossible de charger ce choix. Rechargez la page.",
                  "Couldn't load this choice. Reload the page.",
                )}
              </span>
            ) : on ? (
              t(
                `Activés (${keys}, et le numéro d'une réponse puis Entrée quand un collègue IA vous demande quelque chose). Désactivez-les si un logiciel de dictée, ou une frappe faite hors d'un champ, les déclenche sans que vous le vouliez.`,
                `On (${keys}, and an answer's number then Enter when a Bot asks you something). Turn them off if dictation software, or typing outside a field, sets them off when you did not mean to.`,
              )
            ) : (
              t(
                `Désactivés. Hors d'un champ, appuyer sur ${keys} ne fait plus rien. Pour répondre à un collègue IA au clavier, allez d'abord sur sa carte avec Tab.`,
                `Off. Outside a field, pressing ${keys} does nothing. To answer a Bot from the keyboard, first go to its card with Tab.`,
              )
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-describedby={descriptionId}
            aria-label={t(
              "Raccourcis d'une seule touche",
              "Single-key shortcuts",
            )}
            checked={on}
            disabled={
              preferences.isPending ||
              Boolean(preferences.error) ||
              save.isPending
            }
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
