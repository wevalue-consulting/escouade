// OpenBot's own origin, as a caller on this machine reached it (request-trust.ts `ownOriginOnThisMachine`).
//
// Escouade : ce fichier éprouvait aussi la passe de capture du Recorder sur un OpenBot joint par un
// `kubectl port-forward`, à travers le relais de la passerelle CopilotKit Intelligence. Ce relais et
// la passe sont retirés avec le mode Intelligence ; il ne reste que la règle d'origine, qui existe
// toujours dans request-trust.ts.
import { describe, expect, test } from "bun:test";
import { ownOriginOnThisMachine } from "../src/request-trust";

describe("OpenBot's own origin, as a caller on this machine reached it", () => {
  const singleUser = {
    singleUser: true,
    singleUserAccess: { thisMachineOnly: false, hosts: [] },
  };
  const request = (host: string) =>
    new Request(`http://${host}/api/copilotkit/trajectory/x/connect`, {
      headers: { host },
    });

  test("is the Host a loopback caller named, when it is one of this machine's own names", () => {
    for (const [address, host, origin] of [
      // A port-forward's connection, as the pod sees it.
      ["127.0.0.1", "127.0.0.1:3101", "http://127.0.0.1:3101"],
      ["::1", "[::1]:3101", "http://[::1]:3101"],
      // A dual-stack socket's report of an IPv4 loopback peer.
      ["::ffff:127.0.0.1", "127.0.0.1:3001", "http://127.0.0.1:3001"],
      ["127.0.0.1", "localhost:3001", "http://localhost:3001"],
    ] as const) {
      expect(
        ownOriginOnThisMachine(request(host), { address }, singleUser),
      ).toBe(origin);
    }
  });

  test("is nothing for a caller on another machine, whatever Host it sends", () => {
    for (const address of ["10.0.12.7", "192.168.1.20", "2001:db8::7"]) {
      for (const host of ["127.0.0.1:3101", "10.0.0.5:3001", "openbot.test"])
        expect(
          ownOriginOnThisMachine(request(host), { address }, singleUser),
        ).toBeNull();
    }
  });

  test("is nothing for a name this machine does not answer to, or a caller nobody can name", () => {
    for (const host of [
      "openbot.attacker.example",
      "127.0.0.1.attacker.example",
      "10.0.0.5:3001",
    ])
      expect(
        ownOriginOnThisMachine(
          request(host),
          { address: "127.0.0.1" },
          singleUser,
        ),
      ).toBeNull();
    expect(
      ownOriginOnThisMachine(
        request("127.0.0.1:3101"),
        { address: null },
        singleUser,
      ),
    ).toBeNull();
    expect(
      ownOriginOnThisMachine(request("127.0.0.1:3101"), undefined, singleUser),
    ).toBeNull();
  });
});
