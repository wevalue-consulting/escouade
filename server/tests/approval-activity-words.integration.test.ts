import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  INVITATION_REASON,
  MICROSOFT_EVENT,
} from "@openbot/shared/microsoft-event";
import { eq, inArray } from "drizzle-orm";
import { createActivityStore } from "../src/activity/activity";
import { createDatabase } from "../src/db/client";
import { approvalRequests } from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * FOUND IN THE 1.0 RC1 MAC PASS: a Bot's Activity row for a pending click read "Approve
 * computer_click · Approval · needs you · 10 hours ago · write", the tool's id and its effect. It is
 * said in the words its approval card uses, from the element the server resolved, on a real database
 * through the store the Bot's page reads.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const activity = createActivityStore(database);
const suite = randomUUID().slice(0, 8);
const owner = `approval-words-${suite}`;
const bot = `approval-words-bot-${suite}`;

/** A pending computer action, as the gateway's approval gate saves it. */
function pending(
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  element?: { ref: string; role: string; name: string },
) {
  return {
    id: `${suite}-${id}`,
    ownerUserId: owner,
    runId: "run",
    toolCallId: `call-${id}`,
    actionDigest: `digest-${id}`,
    action: {
      actorId: owner,
      botId: bot,
      toolRef,
      effect: "write" as const,
      scope: "en.wikipedia.org",
      args,
      target: {
        pageUrl: "https://en.wikipedia.org/wiki/Main_Page",
        ...(element
          ? { element: { ...element, type: "" }, snapshotId: 4 }
          : {}),
      },
      runId: "run",
      threadId: `thread-${suite}`,
      toolCallId: `call-${id}`,
      actionDigest: `digest-${id}`,
    },
  };
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  await database.insert(approvalRequests).values([
    ...[[], ["invite@example.test"]].map((attendees) => {
      const row = pending(`agenda-${attendees.length}`, MICROSOFT_EVENT, {
        subject: "Objet réservé",
        attendees,
      });
      return {
        ...row,
        action: {
          ...row.action,
          scope: "microsoft-365",
          policy: {
            behaviour: "ask" as const,
            source: "safety" as const,
            reason: `${INVITATION_REASON} Avertissement complémentaire.`,
          },
        },
      };
    }),
    pending(
      "click",
      "computer_click",
      { ref: "f3e43", snapshotId: 4 },
      { ref: "f3e43", role: "link", name: "Python (programming language)" },
    ),
    pending("click-unnamed", "computer_click", { ref: "f9", snapshotId: 4 }),
    pending("open", "computer_navigate", {
      url: "https://en.wikipedia.org/wiki/Monty_Python",
    }),
    pending("type", "computer_type", {
      ref: "f7",
      snapshotId: 4,
      text: "monty python",
    }),
  ]);
});

afterAll(async () => {
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner]));
  await database.$client.end({ timeout: 5 });
});

test("a pending computer approval's Activity row is said in words, with no tool id or effect", async () => {
  const rows = (await activity.forBot(owner, bot)).inProgress.filter(
    (item) => item.kind === "approval",
  );
  const byId = Object.fromEntries(
    rows.map((item) => [item.id.replace(`approval:${suite}-`, ""), item]),
  );
  expect(byId.click).toMatchObject({
    title: "Click the link “Python (programming language)” on en.wikipedia.org",
    detail: null,
    status: "waiting for you",
    needsYou: true,
  });
  expect(byId["click-unnamed"]?.title).toBe("Click on en.wikipedia.org");
  expect(byId.open?.title).toBe("Open a page on en.wikipedia.org");
  expect(byId.type?.title).toBe("Fill in a field on en.wikipedia.org");
  for (const row of rows) {
    expect(row.title).not.toMatch(/computer_|Approve /);
    expect(row.detail).not.toBe("write");
  }
});

test("l'activité indique si l'invitation part, sans exposer l'objet ni les adresses", async () => {
  const rows = (await activity.forBot(owner, bot)).inProgress;
  for (const count of [0, 1]) {
    const row = rows.find(
      (item) => item.id === `approval:${suite}-agenda-${count}`,
    );
    expect(row?.approval?.action).not.toHaveProperty("args");
    expect(JSON.stringify(row)).not.toMatch(
      /Objet réservé|invite@example.test/,
    );
    const reason = row?.approval?.policy?.reason;
    expect(reason).toContain(
      count ? INVITATION_REASON : "Outlook n'enverra aucune invitation.",
    );
    expect(reason).toContain("Avertissement complémentaire.");
    expect(row?.detail).toBe(reason);
  }
});
