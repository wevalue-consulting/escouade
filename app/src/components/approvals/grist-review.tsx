// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { GRIST_ADD, validAddedIds } from "@openbot/shared/grist-update";
import { ToolLine } from "@/components/channels/tool-line";
import type { ApprovalInboxData } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import {
  gristAddDetails,
  unavailableGristAddition,
} from "@/lib/i18n/grist-add";
import { approvalPhrase } from "@/lib/i18n/tool-words";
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

// #1181 : le reçu atteste uniquement les identifiants retournés. Les
// valeurs de la proposition ne sont pas une relecture des lignes ajoutées.
function addition(request: Request) {
  const { decision, result, status } = request;
  if (decision === "deny")
    return {
      label: t(
        "Vous avez refusé l'ajout dans Grist",
        "You declined the addition in Grist",
      ),
      detail: t("Aucune ligne n'a été envoyée.", "No rows were sent."),
    };
  if (decision === "handled")
    return {
      label: t(
        "Vous avez pris en charge l'ajout dans Grist",
        "You took over the addition in Grist",
      ),
      detail: t("Vous l'avez fait vous-même.", "You did this yourself."),
    };
  if (decision === "allow_once") {
    if (!result && (status === "approved" || status === "consumed"))
      return {
        label: t(
          "Ajout autorisé dans Grist, en attente du résultat",
          "Addition approved in Grist, waiting for the result",
        ),
        detail: t("Ne relancez pas l'ajout.", "Do not repeat the addition."),
      };
    if (result?.gristAdd === "blocked")
      return {
        label: t("Ajout bloqué dans Grist", "Addition blocked in Grist"),
        detail: t("Aucune ligne n'a été envoyée.", "No rows were sent."),
      };
    const rows = (request.action.args as { rows: unknown[] }).rows;
    if (
      result?.gristAdd === "confirmed" &&
      (status === "consumed" || status === "completed") &&
      validAddedIds(result.gristAddedIds, rows.length)
    ) {
      const ids = result.gristAddedIds.join(", ");
      return {
        label: t("Ajout confirmé dans Grist", "Addition confirmed in Grist"),
        detail: t(
          `Identifiants des lignes ajoutées dans Grist · ${ids}`,
          `Row IDs added in Grist · ${ids}`,
        ),
      };
    }
  }
  return {
    label: t(
      "Résultat de l'ajout à vérifier dans Grist",
      "Check the addition in Grist",
    ),
    detail: t(
      "Des lignes ont pu être ajoutées. Vérifiez le tableau avant toute nouvelle demande.",
      "Rows may have been added. Check the table before making another request.",
    ),
  };
}

export function GristReview({ request }: { request?: Request }) {
  const adding = request?.action.toolRef === GRIST_ADD;
  if (adding && !gristAddDetails(request.action.args))
    return <ToolLine label={unavailableGristAddition()} />;
  const { label, detail } = adding ? addition(request) : words(request);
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
            subject={approvalPhrase(request.action)}
            toolRef={request.action.toolRef}
            className="mt-1"
          />
        </>
      ) : null}
    </ToolLine>
  );
}
