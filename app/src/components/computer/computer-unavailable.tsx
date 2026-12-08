// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconDeviceDesktop } from "@tabler/icons-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/** Le texte reste visible, y compris au clavier, et décrit le bouton pour le lecteur d'écran. */
export function ComputerUnavailable() {
  const reasonId = useId();
  return (
    <div className="flex items-center gap-1">
      <Button
        aria-describedby={reasonId}
        aria-label={t("Ordinateur indisponible", "Computer unavailable")}
        className="pointer-events-none opacity-50 focus-visible:opacity-100 focus-visible:[&_svg]:opacity-50"
        disabled
        focusableWhenDisabled
        size="icon"
        variant="ghost"
      >
        <IconDeviceDesktop aria-hidden className="size-4.5" />
      </Button>
      <span
        className="max-w-36 text-xs leading-tight text-muted-foreground"
        id={reasonId}
      >
        {t(
          "Vous n'avez pas accès au poste de ce collègue IA.",
          "You don't have access to this Bot's computer.",
        )}
      </span>
    </div>
  );
}
