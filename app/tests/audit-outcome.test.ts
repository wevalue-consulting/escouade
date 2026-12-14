import { describe, expect, test } from "bun:test";
import { type AuditEvent, decisionText } from "@/components/audit/audit-cells";
import { chipText, withFilters } from "@/components/audit/audit-filters";
import {
  DID_NOT_HAPPEN_EVENT_TYPES,
  DID_NOT_HAPPEN_VIEW,
  eventTypeFilter,
  outcomeOf,
  REFUSED_EVENT_TYPES,
} from "../src/lib/audit/outcome";

/**
 * What the audit page says about a row, which for a refusal has exactly one wrong answer.
 *
 * The page falls back to "Allowed" for anything it does not recognise, which is right for the many
 * rows that are neither a refusal nor a failure. For a refusal it is the opposite of what happened,
 * on the screen somebody opens to find out what happened.
 */

describe("what the trail says a row was", () => {
  test("names a hop a boundary refused as a refusal", () => {
    expect(outcomeOf("agent.handoff_refused")).toBe("refused");
  });

  test("names a sign-in turned away as a refusal", () => {
    expect(outcomeOf("session.refused")).toBe("refused");
  });

  test("names a rotation the vault refused as a refusal", () => {
    expect(outcomeOf("credential.rotation_refused")).toBe("refused");
  });

  test("names a computer of its own refused to a Bot as a refusal", () => {
    expect(outcomeOf("bot.isolation_refused")).toBe("refused");
  });

  test("names an endpoint this deployment would not dial as a refusal", () => {
    expect(outcomeOf("agent.dial_refused")).toBe("refused");
  });

  test("un consentement au compte d'une autre personne est un refus, et la vue des refus le montre (#74)", () => {
    // Le registre le promet au RSSI : rien n'a été rangé, la connexion a été refusée. « Autorisé »
    // dirait le contraire.
    expect(outcomeOf("mcp.account_refused")).toBe("refused");
    expect(outcomeOf({ eventType: "mcp.account_refused" })).toBe("refused");
    expect(eventTypeFilter(REFUSED_EVENT_TYPES)).toContain(
      "mcp.account_refused",
    );
  });

  test("un jeton refusé laissé valable chez le fournisseur n'a pas été révoqué, et la vue le montre (#313)", () => {
    // La révocation a échoué ou n'était pas possible : « Autorisé » dirait que le jeton n'est plus
    // valable. Révoqué, il l'est.
    expect(outcomeOf("mcp.refused_grant_left_live")).toBe("did-not-happen");
    expect(eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)).toContain(
      "mcp.refused_grant_left_live",
    );
    expect(outcomeOf("mcp.refused_grant_revoked")).toBe("allowed");
  });

  test("une déconnexion dont la révocation a échoué n'a pas abouti, les autres si (#341)", () => {
    // Escouade ne détient plus le jeton, mais le fournisseur le renouvellerait encore : « Autorisé »
    // dirait le contraire.
    expect(
      outcomeOf({
        eventType: "mcp.account_disconnected",
        payload: {
          reason: "person_removed",
          vendorRevocationRequested: false,
          revocationFailure: "status_503",
        },
      }),
    ).toBe("did-not-happen");
    // Révoquée chez le fournisseur : la déconnexion a eu lieu.
    expect(
      outcomeOf({
        eventType: "mcp.account_disconnected",
        payload: { reason: "person_removed", vendorRevocationRequested: true },
      }),
    ).toBe("allowed");
    // Aucune révocation demandée (aucun point de révocation, ou rien à retirer chez le courtier) :
    // ce n'est pas un échec.
    expect(
      outcomeOf({
        eventType: "mcp.account_disconnected",
        payload: { reason: "self", vendorRevocationRequested: false },
      }),
    ).toBe("allowed");
    expect(outcomeOf("mcp.account_disconnected")).toBe("allowed");
  });

  test("un consentement annulé resté valable chez le fournisseur n'a pas abouti, et la vue le montre (#341)", () => {
    expect(outcomeOf("mcp.cancelled_grant_left_live")).toBe("did-not-happen");
    expect(eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)).toContain(
      "mcp.cancelled_grant_left_live",
    );
  });

  test("un consentement que le coffre n'a pas confirmé rangé n'a pas abouti, et la vue le montre (#341)", () => {
    expect(outcomeOf("mcp.unrecorded_grant_left_live")).toBe("did-not-happen");
    expect(eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)).toContain(
      "mcp.unrecorded_grant_left_live",
    );
  });

  test("à une reconnexion, l'ancien jeton resté valable chez le fournisseur n'a pas abouti, et la vue le montre (#354)", () => {
    expect(outcomeOf("mcp.replaced_grant_left_live")).toBe("did-not-happen");
    expect(eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)).toContain(
      "mcp.replaced_grant_left_live",
    );
    // L'ancien jeton révoqué, lui, a abouti.
    expect(outcomeOf("mcp.replaced_grant_revoked")).toBe("allowed");
  });

  /*
   * Arbitrage du pilote (#354) : la vue « Sans suite » ne montre que ce qu'un administrateur peut
   * traiter. Un ancien jeton laissé en place par construction (`session_unknown`, ce que ProConnect
   * donnerait à chaque reconnexion de Docs) n'y est pas, et n'est pas dit « Non abouti » : un mot
   * neutre, comme les autres lignes où rien n'a été décidé.
   */
  test("à une reconnexion, l'ancien jeton laissé en place par construction n'est ni « Non abouti » ni dans « Sans suite » (#354)", () => {
    const row: AuditEvent = {
      id: "audit-kept",
      actorUserId: null,
      initiatorKind: "person",
      initiatorId: null,
      eventType: "mcp.replaced_grant_kept",
      targetType: "mcp_server",
      targetId: "lasuite-docs",
      createdAt: "2026-12-06T18:00:00.000Z",
      payload: {
        actor: "person-1",
        server: "lasuite-docs",
        why: "session_unknown",
      },
    };
    expect(outcomeOf(row)).not.toBe("did-not-happen");
    expect(
      DID_NOT_HAPPEN_VIEW.replace("?eventType=", "").split(","),
    ).not.toContain("mcp.replaced_grant_kept");
    expect(decisionText(row)).toBe("Left in place on purpose");
    // Une révocation tentée qui a échoué, elle, est à traiter.
    expect(
      outcomeOf({
        eventType: "mcp.replaced_grant_left_live",
        payload: { why: "status_503" },
      }),
    ).toBe("did-not-happen");
  });

  test("keeps the refusals that were already named", () => {
    for (const eventType of [
      "computer.action_refused",
      "component.refused",
      "component.function_refused",
      "mcp.call_rejected",
      "mcp.callback_refused",
      "routines.dispatch_refused",
    ]) {
      expect(outcomeOf(eventType)).toBe("refused");
    }
  });

  test("tells a hop that never landed from one that was refused", () => {
    // Nothing was refused: the hop was accepted, tried, and ran out of attempts.
    expect(outcomeOf("agent.handoff_failed")).toBe("did-not-happen");
    // And a question that reached nobody, which nothing else anywhere records.
    expect(outcomeOf("agent.escalation_failed")).toBe("did-not-happen");
    // Escouade (#152) : une consultation lancée dont le collègue consulté n'a rien rendu.
    expect(outcomeOf("agent.consultation_failed")).toBe("did-not-happen");
    expect(outcomeOf("agent.consulted")).toBe("allowed");
    expect(outcomeOf("computer.action_failed")).toBe("did-not-happen");
    expect(outcomeOf("agent.stream_stalled")).toBe("did-not-happen");
  });

  /*
   * The two acting surfaces have to answer this the same way.
   *
   * A browser action that was permitted and then failed was already drawn as "Did not happen". The
   * same shape on the other two surfaces — a tool call the vendor did not complete, a component read
   * that broke — fell through to "Allowed", which is what the page says about a call that worked.
   */
  test("tells a permitted call that failed from one that went through", () => {
    // Written by `callTool` after the policy allowed the call and the vendor answered `isError` or
    // the attempt threw. A per-person connector fails here on every expired refresh token.
    expect(outcomeOf("mcp.call_failed")).toBe("did-not-happen");
    // Granted, attempted, and the read broke. Not a refusal, and not an allowance either.
    expect(outcomeOf("component.function_failed")).toBe("did-not-happen");
    // The surface that already got this right, kept here so the three cannot drift apart again.
    expect(outcomeOf("computer.action_failed")).toBe("did-not-happen");
  });

  test("a failed call is not filed as something this deployment refused", () => {
    // The other wrong answer. Nothing was forbidden on either row, and filing a broken call as a
    // policy event teaches a reader to distrust the policy events that are real.
    expect(outcomeOf("mcp.call_failed")).not.toBe("refused");
    expect(outcomeOf("component.function_failed")).not.toBe("refused");
  });

  test("still calls something that went through allowed", () => {
    for (const eventType of [
      "computer.action_allowed",
      "mcp.call_succeeded",
      "agent.handoff_delivered",
      "agent.escalated",
      "credential.created",
      "session.signed_in",
    ]) {
      expect(outcomeOf(eventType)).toBe("allowed");
    }
  });

  /*
   * Escouade (#375, revue de la PR 383) : la reprise d'une décision dont la demande a disparu avec
   * sa personne. Rien n'a été fait ni repris, et la décision pouvait être un refus : lue par défaut,
   * la ligne disait « AUTORISÉ » et tombait dans la vue « Autorisé ».
   */
  test("une reprise close faute de demande n'a pas abouti, se dit close, et se filtre avec les validations (#375)", () => {
    const row: AuditEvent = {
      id: "audit-resume-closed",
      actorUserId: "person-1",
      initiatorKind: "deployment",
      initiatorId: null,
      eventType: "approval.resume_closed",
      targetType: "approval",
      targetId: "approval-1",
      createdAt: "2026-12-06T21:00:00.000Z",
      payload: { reason: "request_not_found" },
    };
    expect(outcomeOf(row)).toBe("did-not-happen");
    expect(DID_NOT_HAPPEN_VIEW.replace("?eventType=", "").split(",")).toContain(
      "approval.resume_closed",
    );
    expect(decisionText(row)).toBe("Closed (request not found)");
    // Le groupe « Validations » du filtre la compte avec les autres lignes des validations.
    expect(
      chipText(
        "eventType",
        {
          eventType: [
            "approval.evaluated",
            "approval.person_decided",
            "approval.withdrawn",
            "approval.resume_closed",
          ],
        },
        {
          labels: { bots: {}, people: {}, apps: {}, rules: {} },
          vocabulary: undefined,
          nameFor: () => "",
        },
      ),
    ).toBe("Type: Approvals");
  });

  test("does not call an unknown row a refusal", () => {
    // The fallback has to stay open: a row type this build has never heard of is not a refusal, and
    // claiming otherwise would be the same fault in the other direction.
    expect(outcomeOf("something.nobody.has.written.yet")).toBe("allowed");
  });
});

describe("the saved views ask the same question the rows do", () => {
  /*
   * The drift this exists to stop. Two hand-written lists meant a refusal could be drawn correctly
   * on the row and be absent from the view somebody clicks to ask what this deployment refused —
   * which is the harder failure to notice, because the view is not empty, it is just short.
   */
  test("Blocked filters by every event type drawn as a refusal", () => {
    const filtered = eventTypeFilter(REFUSED_EVENT_TYPES)
      .replace("?eventType=", "")
      .split(",");

    expect(filtered).toEqual([...REFUSED_EVENT_TYPES]);
    for (const eventType of filtered) {
      expect(outcomeOf(eventType)).toBe("refused");
    }
  });

  test("Did not happen filters by every event type drawn that way", () => {
    const filtered = eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)
      .replace("?eventType=", "")
      .split(",");

    expect(filtered).toEqual([...DID_NOT_HAPPEN_EVENT_TYPES]);
    for (const eventType of filtered) {
      expect(outcomeOf(eventType)).toBe("did-not-happen");
    }
  });

  /*
   * The half of the failure that is harder to see. A row drawn in the wrong colour is at least on
   * the page; a row missing from this view is absent from the answer to "what did not happen here",
   * and the view is not empty, it is just short.
   */
  test("Did not happen names the calls that were permitted and failed", () => {
    const filtered = eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)
      .replace("?eventType=", "")
      .split(",");

    expect(filtered).toContain("mcp.call_failed");
    expect(filtered).toContain("component.function_failed");
  });

  /*
   * Escouade (#354) : la vue filtrait par type seulement, et une déconnexion dont la révocation a
   * échoué, dite « Non abouti » sur sa ligne, n'y était pas. Elle y est par une variante, que la vue,
   * le résultat « Non abouti » et le résultat « Autorisé » portent tous trois ; ce que le serveur en
   * fait est tenu par `server/tests/audit-sans-suite.integration.test.ts`.
   */
  test("une déconnexion dont la révocation a échoué est dans la vue « Sans suite » et le résultat « Non abouti », pas dans « Autorisé » (#354)", () => {
    const variante = "mcp.account_disconnected:revocation_failed";
    expect(DID_NOT_HAPPEN_VIEW).toBe(
      eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES),
    );
    expect(DID_NOT_HAPPEN_VIEW.replace("?eventType=", "").split(",")).toContain(
      variante,
    );
    const nonAbouti = new URLSearchParams(
      withFilters("", { outcome: ["did-not-happen"] }),
    );
    expect(nonAbouti.get("eventType")?.split(",")).toContain(variante);
    const autorise = new URLSearchParams(
      withFilters("", { outcome: ["allowed"] }),
    );
    expect(autorise.get("excludeEventType")?.split(",")).toContain(variante);
    // Et la page le dit de la ligne par le même critère.
    expect(
      outcomeOf({
        eventType: "mcp.account_disconnected",
        payload: { revocationFailure: "timeout" },
      }),
    ).toBe("did-not-happen");
  });

  test("no event type is in both families", () => {
    const refused = new Set<string>(REFUSED_EVENT_TYPES);
    for (const eventType of DID_NOT_HAPPEN_EVENT_TYPES) {
      expect(refused.has(eventType)).toBe(false);
    }
  });
});
