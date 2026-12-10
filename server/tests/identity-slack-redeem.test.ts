import { describe, expect, test } from "bun:test";
import type { AuditEventInput, AuditStore } from "../src/audit";
import { slackCodeRedeemer } from "../src/identity/slack-redeem";
import type { IdentityStore } from "../src/identity/store";
import {
  IdentityConflictError,
  IdentityInputError,
  type IdentityLink,
  IdentityLinkError,
} from "../src/identity/types";
import { type Inscription, TraceRefuseeError } from "../src/trace-obligatoire";

const sender = { teamId: "T1", userId: "U1" };

function setup(
  behavior: () => Promise<IdentityLink>,
  discarded: () => Promise<boolean> = async () => true,
) {
  const calls: unknown[][] = [];
  const discards: unknown[][] = [];
  const events: AuditEventInput[] = [];
  const store = {
    // Escouade (#549) : comme le vrai magasin, la trace s'inscrit dans la transaction du lien.
    redeemChallenge: async (...args: unknown[]) => {
      calls.push(args);
      const linked = await behavior();
      await (args[3] as Inscription<IdentityLink> | undefined)?.(
        {} as never,
        linked,
      );
      return linked;
    },
    discardChallenge: async (...args: unknown[]) => {
      discards.push(args);
      return discarded();
    },
  } as unknown as Pick<IdentityStore, "redeemChallenge" | "discardChallenge">;
  const auditStore: AuditStore = {
    insert: async (event) => {
      events.push(event);
    },
  };
  return { calls, discards, events, store, auditStore };
}

const link = {
  id: "link-1",
  userId: "user-1",
  provider: "slack",
  realm: "opentag:opentag:T1",
  subject: "U1",
} as unknown as IdentityLink;

describe("slackCodeRedeemer", () => {
  test("links, audits without realm or subject", async () => {
    const { calls, events, store, auditStore } = setup(async () => link);
    const result = await slackCodeRedeemer(store, auditStore).redeem(
      "CODE",
      sender,
    );
    expect(result).toBe("linked");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 3)).toEqual([
      "CODE",
      { provider: "slack", realm: "opentag:opentag:T1", subject: "U1" },
      undefined,
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      eventType: "identity.linked",
      targetType: "identity_link",
      targetId: "link-1",
      actorUserId: "user-1",
      payload: { actor: "user-1", provider: "slack" },
    });
    const json = JSON.stringify(events[0]);
    expect(json).not.toContain("opentag:opentag");
    expect(json).not.toContain("U1");
  });

  test("an invalid code is invalid and not audited", async () => {
    const { events, store, auditStore } = setup(async () => {
      throw new IdentityLinkError();
    });
    expect(await slackCodeRedeemer(store, auditStore).redeem("X", sender)).toBe(
      "invalid",
    );
    expect(events).toHaveLength(0);
  });

  test("an input error is invalid", async () => {
    const { store, auditStore } = setup(async () => {
      throw new IdentityInputError();
    });
    expect(await slackCodeRedeemer(store, auditStore).redeem("X", sender)).toBe(
      "invalid",
    );
  });

  test("an incomplete sender is invalid", async () => {
    const { calls, store, auditStore } = setup(async () => link);
    expect(
      await slackCodeRedeemer(store, auditStore).redeem("X", {
        teamId: " ",
        userId: "U1",
      }),
    ).toBe("invalid");
    expect(calls).toHaveLength(0);
  });

  test("a conflict is reported and not audited", async () => {
    const { events, store, auditStore } = setup(async () => {
      throw new IdentityConflictError();
    });
    expect(await slackCodeRedeemer(store, auditStore).redeem("X", sender)).toBe(
      "conflict",
    );
    expect(events).toHaveLength(0);
  });

  test("other errors rethrow", async () => {
    const { store, auditStore } = setup(async () => {
      throw new Error("db down");
    });
    await expect(
      slackCodeRedeemer(store, auditStore).redeem("X", sender),
    ).rejects.toThrow("db down");
  });

  /*
   * Escouade (#549, décision du 10 décembre 2026) : relier un compte est un changement. Sa trace
   * s'écrit dans la transaction du lien ; un registre qui la refuse défait le lien, le code reste
   * utilisable, et l'erreur remonte à l'appelant, qui répond sans dire « relié ».
   */
  test("a trail that refuses the link rejects with TraceRefuseeError, and nothing says linked", async () => {
    const { store } = setup(async () => link);
    const failing: AuditStore = {
      insert: async () => {
        throw new Error("the trail is unavailable");
      },
    };
    await expect(
      slackCodeRedeemer(store, failing).redeem("CODE-1", sender),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
  });

  test("works without an audit store", async () => {
    const { store } = setup(async () => link);
    expect(await slackCodeRedeemer(store).redeem("X", sender)).toBe("linked");
  });

  test("discard cancels a Slack code and reports whether one existed", async () => {
    for (const existed of [true, false]) {
      const { calls, discards, events, store, auditStore } = setup(
        async () => link,
        async () => existed,
      );
      expect(await slackCodeRedeemer(store, auditStore).discard("CODE")).toBe(
        existed,
      );
      expect(discards).toEqual([["CODE", "slack"]]);
      expect(calls).toHaveLength(0);
      expect(events).toHaveLength(0);
    }
  });

  test("discard propagates a store failure", async () => {
    const { store } = setup(
      async () => link,
      async () => {
        throw new Error("db down");
      },
    );
    await expect(slackCodeRedeemer(store).discard("CODE")).rejects.toThrow(
      "db down",
    );
  });
});
