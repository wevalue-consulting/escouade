// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { GRIST_UPDATE } from "@openbot/shared/grist-update";
import { ToolLine } from "@/components/channels/tool-line";
import type { ApprovalInboxData } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { ApprovalDetails } from "./waiting";

type Request = ApprovalInboxData["requests"][number];

// #1095 : le résultat du fil et les arguments du modèle ne participent
// ni au choix du message ni à la relecture des valeurs.
function words(request?: Request) {
  if (request?.decision === "deny")
    return {
      label: t(
        "Vous avez refusé la modification dans Grist",
        "You declined the change in Grist",
      ),
      detail: t("Aucune modification n'a été envoyée.", "No change was sent."),
    };
  if (request?.decision === "handled")
    return {
      label: t(
        "Vous avez modifié la ligne dans Grist",
        "You updated the row in Grist",
      ),
      detail: t("Vous l'avez fait vous-même.", "You did this yourself."),
    };
  if (request?.decision === "allow_once") {
    if (
      !request.result &&
      (request.status === "approved" || request.status === "consumed")
    )
      return {
        label: t(
          "Modification autorisée dans Grist, en attente du résultat",
          "Change approved in Grist, waiting for the result",
        ),
        detail: t(
          "Ne relancez pas la modification.",
          "Do not repeat the change.",
        ),
      };
    switch (request.result?.gristUpdate) {
      case "confirmed":
        return {
          label: t(
            "Modification confirmée dans Grist",
            "Row update confirmed in Grist",
          ),
          detail: t(
            "Grist a confirmé la modification. Les valeurs relues correspondaient à la proposition.",
            "Grist confirmed the change. The values read back matched the proposal.",
          ),
        };
      case "conflict":
        return {
          label: t(
            "Conflit dans Grist, modification non envoyée",
            "Conflict in Grist, change not sent",
          ),
          detail: t(
            "La ligne ou ses conditions de modification ont changé. Relisez la ligne dans Grist avant de demander une nouvelle proposition.",
            "The row or the conditions for updating it changed. Review the row in Grist before requesting a new proposal.",
          ),
        };
      case "unmatched":
        return {
          label: t(
            "Conflit dans Grist, modification non appliquée",
            "Conflict in Grist, change not applied",
          ),
          detail: t(
            "Grist n'a trouvé aucune ligne correspondant aux valeurs attendues. Relisez la ligne avant de demander une nouvelle proposition.",
            "Grist found no row matching the expected values. Review the row before requesting a new proposal.",
          ),
        };
      case "blocked":
        return {
          label: t(
            "Modification bloquée dans Grist",
            "Row update blocked in Grist",
          ),
          detail: t(
            "La modification n'a pas été appliquée. Vérifiez la ligne et vos droits dans Grist.",
            "The change was not applied. Check the row and your permissions in Grist.",
          ),
        };
    }
  }
  return {
    label: t("Résultat à vérifier dans Grist", "Check the result in Grist"),
    detail: t(
      "La modification a pu avoir lieu. Ne la relancez pas. Vérifiez la ligne dans Grist.",
      "The change may have gone through. Do not repeat it. Check the row in Grist.",
    ),
  };
}

export function GristReview({ request }: { request?: Request }) {
  const { label, detail } = words(request);
  return (
    <ToolLine bare label={label}>
      <p>{detail}</p>
      {request ? (
        <>
          <p className="mt-2 font-medium">
            {t("Proposition initiale", "Original proposal")}
          </p>
          <ApprovalDetails
            args={request.action.args}
            toolRef={GRIST_UPDATE}
            className="mt-1"
          />
        </>
      ) : null}
    </ToolLine>
  );
}
