// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#749) : « Pourquoi ? » ne lit jamais « autorisé » une ligne refusée.
 *
 * Sur une ligne du registre, « Pourquoi ? » dit d'abord ce que la ligne a consigné (`recordedOf`,
 * `server/src/what-if.ts`). Une ligne `mcp.call_rejected` dont le code de refus manquait au
 * catalogue (`REFUSALS`, désormais dans `server/src/refus-consignes.ts`) tombait sur la décision de
 * la politique, qui avait laissé passer, et se lisait « Every control let it through. ». Seize codes
 * écrits par `plugin-store/calls.ts` étaient dans ce cas.
 *
 * La classe de défaut est fermée de trois côtés :
 * - le catalogue fait le type des codes que `calls.ts` peut écrire (`RecordedRefusal`,
 *   `CallAuditRow`) : un code nouveau sans sa phrase ne compile pas (`bun run typecheck:tests`
 *   vérifie aussi les deux `@ts-expect-error` plus bas) ;
 * - seul `calls.ts` écrit une ligne `mcp.call_rejected`, et toujours par l'écrivain typé ; le
 *   `kind` des refus de l'ordinateur (`computer/gateway.ts`) est relu dans sa source ;
 * - un code inconnu, ou une ligne refusée sans code ni décision qui refuse, se lit refusé.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { AuditEvent } from "../src/audit";
import type { CallAuditRow } from "../src/plugins/plugin-store/calls";
import {
  RECORDED_REFUSALS,
  type RecordedRefusal,
  UNNAMED_REFUSAL,
} from "../src/refus-consignes";
import { recordedOf } from "../src/what-if";

const SRC = join(import.meta.dir, "..", "src");
const ALLOWED = "Every control let it through.";
const REFUSED_ROWS = ["mcp.call_rejected", "computer.action_refused"];

function row(eventType: string, payload: Record<string, unknown>) {
  return { eventType, payload } as unknown as AuditEvent;
}

/** Les fichiers `.ts` de `server/src`, chemin relatif et texte. */
function sources(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts"))
        out.push({
          path: relative(SRC, full),
          text: readFileSync(full, "utf8"),
        });
    }
  };
  walk(SRC);
  return out;
}

describe("« Pourquoi ? » lit chaque refus comme un refus (#749)", () => {
  test("les seize codes qui se lisaient « autorisé » se lisent refusés, chacun avec sa phrase", () => {
    // Les huit de l'issue, `after_approval_read` (#1439), puis les sept trouvés au relevé.
    const seize = [
      "before_approval",
      "not_shown_whole",
      "before_approval_read",
      "another_persons_account",
      "other_service",
      "consultation_not_a_read",
      "outside_session",
      "shared_steering",
      "after_approval_read",
      "actor_removed",
      "actor_unverified",
      "connection_removed",
      "connection_unchanged",
      "docs_scope_changed",
      "calendar_access_denied",
      "calendar_timeout",
    ];
    for (const refusal of seize) {
      // Écrite avant la politique (sans décision), ou après elle, qui avait laissé passer.
      for (const decision of [
        undefined,
        { allowed: true, carriedOut: false },
      ]) {
        const recorded = recordedOf(
          row("mcp.call_rejected", {
            refusal,
            ...(decision ? { decision } : {}),
          }),
        );
        expect({ refusal, outcome: recorded.outcome }).toEqual({
          refusal,
          outcome: "refused",
        });
        expect(recorded.layer).toBeNull();
        expect(recorded.summary).not.toBe(UNNAMED_REFUSAL);
        expect(recorded.summary).not.toBe(ALLOWED);
      }
    }
  });

  test("chaque code du catalogue se lit refusé, avec sa propre phrase, sur les deux surfaces", () => {
    expect(RECORDED_REFUSALS.length).toBeGreaterThanOrEqual(33);
    const phrases = new Set<string>();
    for (const refusal of RECORDED_REFUSALS)
      for (const eventType of REFUSED_ROWS) {
        const recorded = recordedOf(
          row(eventType, {
            refusal,
            decision: { allowed: true, carriedOut: false },
          }),
        );
        expect({ refusal, eventType, outcome: recorded.outcome }).toEqual({
          refusal,
          eventType,
          outcome: "refused",
        });
        expect(recorded.summary).not.toBe(UNNAMED_REFUSAL);
        expect(recorded.summary).toMatch(/^[A-Z].*\.$/);
        phrases.add(recorded.summary);
      }
    // Aucune phrase ne sert à deux codes : chacune dit sa raison.
    expect(phrases.size).toBe(RECORDED_REFUSALS.length);
  });

  test("un code inconnu se lit refusé, sans contrôle nommé, quelle que soit la décision écrite avec lui", () => {
    // Les clés d'`Object.prototype` ne sont pas des refus du catalogue.
    for (const refusal of [
      "zz_inconnu",
      "toString",
      "constructor",
      "__proto__",
    ])
      for (const eventType of REFUSED_ROWS)
        for (const decision of [
          undefined,
          { allowed: true, carriedOut: false },
          // Une règle à l'essai qui a laissé passer : ce n'est pas elle qui a arrêté l'appel.
          { allowed: false, carriedOut: true, rule: "r1", ruleName: "Essai" },
        ])
          expect(
            recordedOf(
              row(eventType, { refusal, ...(decision ? { decision } : {}) }),
            ),
          ).toEqual({
            outcome: "refused",
            layer: null,
            summary: UNNAMED_REFUSAL,
          });
  });

  test("une ligne refusée sans code ni décision qui refuse se lit refusée ; les autres lectures ne changent pas", () => {
    for (const eventType of REFUSED_ROWS) {
      for (const payload of [{}, { decision: { allowed: true } }])
        expect(recordedOf(row(eventType, payload))).toEqual({
          outcome: "refused",
          layer: null,
          summary: UNNAMED_REFUSAL,
        });
      // Une règle à l'essai qui a laissé passer reste lue comme telle.
      expect(
        recordedOf(
          row(eventType, {
            decision: {
              allowed: false,
              carriedOut: true,
              rule: "r1",
              ruleName: "Pas de courriel la nuit",
            },
          }),
        ),
      ).toEqual({
        outcome: "allowed",
        layer: null,
        summary:
          'A boundary in trial mode, "Pas de courriel la nuit", would have refused it, and let it through.',
      });
      // Le refus d'une règle reste nommé par elle.
      expect(
        recordedOf(
          row(eventType, {
            decision: { allowed: false, rule: "r1", ruleName: "Nuit" },
          }),
        ),
      ).toEqual({
        outcome: "refused",
        layer: "boundaries",
        summary: 'Refused by the boundary "Nuit".',
      });
    }
    // Un appel réussi n'est pas une ligne refusée : il reste « autorisé ».
    for (const eventType of ["mcp.call_succeeded", "computer.action_allowed"])
      expect(recordedOf(row(eventType, {}))).toEqual({
        outcome: "allowed",
        layer: null,
        summary: ALLOWED,
      });
  });

  test("seul plugin-store/calls.ts écrit une ligne mcp.call_rejected, et toujours par son écrivain typé", () => {
    const writes =
      /eventType:\s*"mcp\.call_rejected"|"mcp\.call_rejected"\s+as\s+const/;
    const writers = sources()
      .filter(({ text }) => writes.test(text))
      .map(({ path }) => path.split("\\").join("/"));
    expect(writers).toEqual(["plugins/plugin-store/calls.ts"]);

    const calls = readFileSync(
      join(SRC, "plugins/plugin-store/calls.ts"),
      "utf8",
    );
    // L'écrivain du registre n'y entre que sous un autre nom, et ce nom ne sert qu'à l'écrivain typé.
    expect(calls).toMatch(
      /recordAuditEvent as recordAnyAuditEvent,?\s*\n?\s*\}\s*from "\.\.\/\.\.\/audit"/,
    );
    expect(calls.match(/recordAnyAuditEvent\(/g)).toHaveLength(1);
    expect(calls).toMatch(
      /function recordAuditEvent\(store: AuditStore, event: CallAuditRow\)/,
    );
    expect(calls).not.toMatch(/\bauditStore\s*\.\s*insert\b/);
  });

  test("les refus de l'ordinateur (computer/gateway.ts) sont tous au catalogue", () => {
    const gateway = readFileSync(join(SRC, "computer/gateway.ts"), "utf8");
    const union = gateway.match(/refusal\?:\s*\{\s*kind:([^;]+);/)?.[1] ?? "";
    const kinds = [...union.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
    // Une lecture cassée ne passe pas en ne trouvant rien.
    expect(kinds).toEqual(
      expect.arrayContaining([
        "person_declined",
        "approval",
        "secret_hidden_on_card",
        "cut_on_card",
      ]),
    );
    for (const kind of kinds)
      expect({
        kind,
        known: (RECORDED_REFUSALS as string[]).includes(kind ?? ""),
      }).toEqual({
        kind,
        known: true,
      });
  });
});

/*
 * Vérifié par `bun run typecheck:tests` : un code que « Pourquoi ? » ne sait pas lire n'est pas un
 * `RecordedRefusal`, et une ligne `mcp.call_rejected` de `calls.ts` ne le porte pas.
 */
const ecrire = (_row: CallAuditRow) => undefined;
ecrire({
  eventType: "mcp.call_rejected",
  targetType: "mcp_tool",
  payload: { refusal: "before_approval_read" },
});
// @ts-expect-error : un code sans phrase au catalogue ne s'écrit pas.
ecrire({
  eventType: "mcp.call_rejected",
  targetType: "mcp_tool",
  payload: { refusal: "zz_inconnu" },
});
// @ts-expect-error : le type des codes n'est pas `string`.
const inconnu: RecordedRefusal = "zz_inconnu";
void inconnu;
