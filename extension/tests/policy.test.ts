import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  currentConnection,
  handleExternalConnect,
  installConnection,
} from "../src/background/connection";
import {
  onPolicyChanged,
  type RecorderPolicy,
  readPolicy,
} from "../src/shared/policy";
import { readLocal, writeLocal } from "../src/shared/storage";
import { type ChromeFake, installChromeFake } from "./support/chrome-fake";

let fake: ChromeFake;
beforeEach(() => {
  fake = installChromeFake({ manifestVersion: "0.2.0" });
});
afterEach(() => {
  fake.uninstall();
});

test("with no policy the Recorder is unpinned", async () => {
  expect(await readPolicy()).toEqual({
    openbotUrl: null,
    openbotUrlInvalid: false,
  });
});

// Escouade (#139): the Recorder sends nothing to an Intelligence gateway, so the policy listing the gateways it may send
// to went with the transport. A browser that still has it set reads it as nothing at all.
test("a leftover AllowedIntelligenceUrls policy is read as nothing", async () => {
  fake.storage.setManaged({
    OpenBotUrl: "https://openbot.example.test",
    AllowedIntelligenceUrls: ["wss://gw.example.test"],
  });
  expect(await readPolicy()).toEqual({
    openbotUrl: "https://openbot.example.test",
    openbotUrlInvalid: false,
  });
});

test("a valid OpenBot address is read as its origin", async () => {
  fake.storage.setManaged({ OpenBotUrl: "https://openbot.example.test" });
  expect((await readPolicy()).openbotUrl).toBe("https://openbot.example.test");
});

test("an http address that is not loopback is invalid and the bad string is never returned", async () => {
  fake.storage.setManaged({ OpenBotUrl: "http://openbot.example.test" });
  const policy = await readPolicy();
  expect(policy).toEqual({ openbotUrl: null, openbotUrlInvalid: true });
  expect(JSON.stringify(policy)).not.toContain("openbot.example.test");
});

test("the managed schema keeps to what Chrome loads: an object root, and exactly one type for each policy", async () => {
  // https://developer.chrome.com/docs/extensions/reference/manifest/storage: the root is an object without
  // additionalProperties, and every schema has a $ref or exactly one type (Chrome refuses to load the extension
  // otherwise, and publishes only values of that type).
  const schema = (await Bun.file(
    new URL("../public/managed_schema.json", import.meta.url),
  ).json()) as {
    type: string;
    additionalProperties?: unknown;
    properties: Record<string, { type: unknown; description: string }>;
  };
  expect(schema.type).toBe("object");
  expect(schema.additionalProperties).toBeUndefined();
  expect(Object.keys(schema.properties)).toEqual(["OpenBotUrl"]);
  expect(schema.properties.OpenBotUrl?.type).toBe("string");
  for (const property of Object.values(schema.properties))
    expect(property.description).toContain("chrome://policy");
});

test("an empty or non-string OpenBot address is invalid", async () => {
  for (const value of ["", "   ", 7, "https://x.test/path"]) {
    fake.storage.setManaged({ OpenBotUrl: value });
    expect(await readPolicy()).toMatchObject({
      openbotUrl: null,
      openbotUrlInvalid: true,
    });
  }
});

test("onPolicyChanged reports the new policy on a managed change, ignores other areas, and unsubscribes", async () => {
  const seen: RecorderPolicy[] = [];
  const stop = onPolicyChanged((policy) => seen.push(policy));
  await chrome.storage.local.set({
    OpenBotUrl: "https://ignored.example.test",
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(seen).toEqual([]);

  fake.storage.setManaged({ OpenBotUrl: "https://openbot.example.test" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(seen).toEqual([
    { openbotUrl: "https://openbot.example.test", openbotUrlInvalid: false },
  ]);

  stop();
  fake.storage.setManaged({ OpenBotUrl: "https://other.example.test" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(seen).toHaveLength(1);
});

test("a policy pinning another address refuses a connect from elsewhere through handleExternalConnect", async () => {
  fake.storage.setManaged({ OpenBotUrl: "https://pinned.example.test" });
  const opened: string[] = [];
  const answer = await handleExternalConnect(
    { type: "openbot.connect", code: "obc_a" },
    { origin: "https://elsewhere.example.test" },
    {
      readPolicy,
      openTab: async (url: string) => {
        opened.push(url);
        return 1;
      },
    },
  );
  expect(answer).toEqual({ ok: false, error: "pinned-elsewhere" });
  expect(opened).toEqual([]);
});

test("an invalid policy refuses every connect with policy-invalid", async () => {
  fake.storage.setManaged({ OpenBotUrl: "http://openbot.example.test" });
  expect(
    await handleExternalConnect(
      { type: "openbot.connect", code: "obc_a" },
      { origin: "https://openbot.example.test" },
      { readPolicy, openTab: async () => 1 },
    ),
  ).toEqual({ ok: false, error: "policy-invalid" });
});

async function storeConnection(openbotUrl: string) {
  await writeLocal("connection", {
    openbotUrl,
    token: "obr_fixture",
    connectionId: "c1",
    user: { id: "u1", name: "Ada", email: "ada@example.test" },
    via: "web",
    connectedAt: 1,
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test("a policy change to another origin forgets the stored connection and says the Recorder moved", async () => {
  await storeConnection("https://openbot.example.test");
  installConnection({ readPolicy });
  await settle();
  expect(await currentConnection()).not.toBeNull();

  fake.storage.setManaged({ OpenBotUrl: "https://moved.example.test" });
  await settle();
  expect(await currentConnection()).toBeNull();
  expect(await readLocal("notice")).toMatchObject({
    kind: "policy-moved",
    origin: "https://moved.example.test",
  });
});

test("a policy that pinned another origin while the browser was closed is reconciled at start", async () => {
  await storeConnection("https://openbot.example.test");
  fake.storage.setManaged({ OpenBotUrl: "https://moved.example.test" });
  installConnection({ readPolicy });
  await settle();
  expect(await currentConnection()).toBeNull();
  expect(await readLocal("notice")).toMatchObject({
    kind: "policy-moved",
    origin: "https://moved.example.test",
  });
});

test("an invalid policy forgets the connection with an empty origin, and a matching policy keeps it", async () => {
  await storeConnection("https://openbot.example.test");
  installConnection({ readPolicy });
  fake.storage.setManaged({ OpenBotUrl: "https://openbot.example.test" });
  await settle();
  expect(await currentConnection()).not.toBeNull();
  expect(await readLocal("notice")).toBeUndefined();

  fake.storage.setManaged({ OpenBotUrl: "http://openbot.example.test" });
  await settle();
  expect(await currentConnection()).toBeNull();
  expect(await readLocal("notice")).toMatchObject({
    kind: "policy-moved",
    origin: "",
  });
});
