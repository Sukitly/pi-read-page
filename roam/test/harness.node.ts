import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BACKGROUND_CONTEXT as context,
  PI_WORKSPACE,
  type RaisedRequest,
  Request,
  ThingsList,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import {
  RequestOutcomeOf,
  raiseAsServer,
  Things,
} from "@earendil-works/pi-roam/v1/server";
import {
  builtInPlugin,
  owner,
  TEST_MODEL_PROVIDER,
  type TestHarness,
  type TestServer,
  testHarness,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { Handoff, Reader } from "../contract.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
test("read-page is unavailable until a person enables it", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "roam-reader-"));
  const builtIn = join(temp, "built-ins");
  let server: TestServer | undefined;
  let harness: TestHarness | undefined;
  t.after(async () => {
    try {
      await harness?.close(context);
    } finally {
      try {
        await server?.close(context);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
  });

  await cp(builtInPlugin("."), builtIn, { recursive: true });
  server = await testServer(
    { builtIn, plugins: [root, TEST_MODEL_PROVIDER] },
    context,
  );
  harness = await testHarness(server, { plugins: [root] }, context);
  const code =
    'return await tools.sukitly__read_page__tools__read({url:"http://127.0.0.1"})';
  const h = harness;
  async function ask(script = code) {
    h.respond([
      fauxAssistantMessage([fauxToolCall("codemode", { code: script })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxText("Done.")]),
    ]);
    assert.equal((await h.ask("Check reader", context)).status, "done");
    const result = h.results().at(-1);

    assert.ok(result);
    return result.text;
  }
  assert.match(await ask(), /does not exist/);
  const client = await server.client(await owner(server, context), context);
  async function enable(on: boolean) {
    await client.root(async (ctx) => {
      const workspace = PI_WORKSPACE;
      const list = await ctx.get(ThingsList, {
        workspace,
        kind: Reader.name,
        from: "",
      });
      const rows = await list.list.watch(ctx);
      const entry = rows.value.rows.at(-1);
      await rows.stop();
      assert.ok(entry);
      const ref = await ctx.get(Reader.contract, {
        workspace,
        thing: entry.thing,
      });
      const editor = withTicks(ref, "edit");
      assert.ok(editor);
      await editor.switchTool({ tool: "read", on }, ctx);
    }, context);
  }
  await enable(true);
  assert.match(await ask(), /network policy/);
  for (const field of ["offset:0", "limit:1001", "limit:0"]) {
    const failure = await ask(code.replace("})", `,${field}})`));
    assert.match(failure, /offset|limit/);
    assert.doesNotMatch(failure, /network policy/);
  }
  // A Harness links its worker directly, not via the server's worker runner.
  // An untracked incarnation must fail before looking at the browser or cache.
  assert.match(
    await ask(code.replace("http://127.0.0.1", "https://example.com")),
    /live worker/,
  );
  const me = await owner(server, context);
  for (const ready of [true, false]) {
    const receipt: RaisedRequest = await server.host.root(
      async (ctx) =>
        raiseAsServer(
          await ctx.get(Things, {}),
          Handoff,
          {
            workspace: h.session,
            by: { kind: "agent", session: h.session },
            to: [me.person],
            input: {
              site: "https://example.com",
              machine: "test",
              reason: "captcha",
            },
            why: "Test handoff",
          },
          ctx,
        ),
      context,
    );
    assert.equal(receipt.status, "open");
    await client.root(async (ctx) => {
      const request = await ctx.get(Request, { request: receipt.request });
      assert.ok(request.answer);
      await request.answer({ answer: { ready } }, ctx);
    }, context);
    await server.host.root(async (ctx) => {
      const state = (
        await ctx.get(RequestOutcomeOf, { request: receipt.request })
      ).outcome.value;
      assert.equal(state.kind, "resolved");
      assert.deepEqual(state.result, { ready });
      assert.equal(state.answers[0]?.person, me.person);
    }, context);
  }
  await enable(false);
  assert.match(await ask(), /does not exist/);
});
