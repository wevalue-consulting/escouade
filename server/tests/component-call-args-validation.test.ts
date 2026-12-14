import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";

// L'appel d'un composant refuse des arguments qui ne sont pas un objet. Ce fichier s'appelait
// `plugin-call-args-validation.test.ts` : `POST /api/plugins/call` et ses tests sont retirés (#330),
// il ne reste que l'appel d'un composant, d'où son nom (#340).

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: "user-1",
    email: "user@openbot.test",
    role: "admin",
  });
  await next();
};

describe("POST /api/components/:name/call args", () => {
  test("refuses non-object args with 400 before any grant check", async () => {
    // Import the route module lazily so this test stays decoupled from the component store.
    const { createComponentRoutes } = await import("../src/components/routes");
    const store = {
      decide: async () => {
        throw new Error("must not reach the store");
      },
      mayCall: async () => true,
      callFunction: async () => ({}),
    };
    const app = new Hono<{ Variables: AppVariables }>();
    app.use(requireUser);
    app.route(
      "/",
      createComponentRoutes(
        store as never,
        requireUser,
        undefined,
        async () => true,
      ),
    );

    for (const args of ["oops", 42, [1]]) {
      const response = await app.request("http://openbot.test/widget/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ function: "f", agentId: "bot-1", args }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Function arguments must be an object.",
      });
    }
  });
});
