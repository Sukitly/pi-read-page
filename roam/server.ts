import { hostname } from "node:os";
import { join } from "node:path";
import {
  callerKeyOf,
  defineFacet,
  forbidden,
  PI_WORKSPACE,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import {
  Gives,
  RequestOutcomeOf,
  RolePersons,
  raiseAsServer,
  ServerRuntime,
  serveRequestTypes,
  Things,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
  configuredMaxConcurrency,
  createBrowserManager,
} from "../src/browser/browser-manager.ts";
import { sha256 } from "../src/cache/cache.ts";
import { AbortableSemaphore } from "../src/concurrency/abortable-semaphore.ts";
import { browserRuntime, HandoffError, readPage } from "../src/core/reader.ts";
import {
  normalizeHttpUrl,
  UrlPolicyError,
} from "../src/security/url-policy.ts";
import { Handoff, names, Reader } from "./contract.ts";
import { identity } from "./plugin.ts";

const Switches = identity.thingValue(Reader, "switches", switchesValue(names));
export default defineFacet((host, facet) => {
  serveRequestTypes(facet, [Handoff]);
  const browsers = new Map<string, ReturnType<typeof createBrowserManager>>();
  const pages = new AbortableSemaphore(configuredMaxConcurrency);
  const handoffs = new AbortableSemaphore(1);
  thingServer(host, Reader, {
    values: [Switches],
    making: async ({ thing, input }, ctx) => {
      await Switches.start(
        thing,
        [...new Set([...input.disabled, "manage"])],
        ctx,
      );
    },
    implement: ({ thing, self, caller }) => {
      const switches = Switches.at(self, thing);
      const runtime = self.registry(ServerRuntime);
      const things = self.get(Things, {});
      return {
        disabled: () =>
          self.derive([switches.value], ([off]) =>
            (["read", "manage"] as const).filter((name) => off.includes(name)),
          ),
        switchTool: async ({ tool, on }, ctx) => {
          if (caller.kind !== "person" || tool !== "read")
            throw forbidden("Only a person can enable Read Page");
          const off: ("read" | "manage")[] = on
            ? ["manage"]
            : ["read", "manage"];
          await switches.update(() => off, ctx);
          return off;
        },
        readPage: async (args, ctx) => {
          if (caller.kind !== "agent") throw forbidden("Session required");
          const { session } = caller;
          const roles = (
            await ctx.get(RolePersons, { workspace: PI_WORKSPACE })
          ).persons;
          const people = roles.value;
          const access = await Promise.all(
            people.map(async (person) => ({
              person,
              answers: (
                await ctx.get(Gives, {
                  workspace: session,
                  callerKey: callerKeyOf({ kind: "person", person }),
                })
              ).answers,
            })),
          );
          const members = () =>
            access.filter((entry) => entry.answers.value[session]);
          const owner = members()[0]?.person;
          const grants = (
            await ctx.get(Gives, {
              workspace: session,
              callerKey: callerKeyOf(caller),
            })
          ).answers;
          const live = () =>
            owner !== undefined &&
            roles.value.length === people.length &&
            roles.value.every((id, i) => people[i] === id) &&
            members().length === 1 &&
            members()[0]?.person === owner &&
            grants.value[thing]?.ticks.includes("use") &&
            !switches.value.value.includes("read") &&
            runtime.value.currentWorker(session) === ctx.incarnation;
          try {
            normalizeHttpUrl(args.url, {
              preserveQuery: args.preserveQuery === true,
            });
          } catch {
            throw forbidden("URL refused by Read Page network policy");
          }
          if (!owner || !live())
            throw forbidden(
              "Read Page requires a private session with one authorized person and a live worker",
            );
          const key = sha256(JSON.stringify([session, owner, thing]));
          const root = join(
            runtime.value.dataDir,
            "sukitly.read-page",
            "sessions",
            key,
          );
          const controller = new AbortController();
          const signal = AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(18 * 60000),
            ...(ctx.abortSignal ? [ctx.abortSignal] : []),
          ]);
          const monitor = setInterval(() => {
            try {
              if (!live()) controller.abort();
            } catch {
              controller.abort();
            }
          }, 250);
          try {
            const result = await readPage(
              args,
              null,
              {
                ...browserRuntime,
                extractMarkdown: (page) =>
                  browserRuntime.extractMarkdown(page, true),
                openPage: async (url, signal) => {
                  const permit = await pages.acquire(
                    signal,
                    "Read Page cancelled",
                  );
                  try {
                    let browser = browsers.get(key);
                    if (!browser) {
                      browser = createBrowserManager(
                        join(root, "browser-profile"),
                        () => browsers.delete(key),
                      );
                      browsers.set(key, browser);
                    }
                    const lease = await browser.openPage(url, signal);
                    return {
                      ...lease,
                      close: async () => {
                        try {
                          await lease.close();
                        } finally {
                          permit.release();
                        }
                      },
                    };
                  } catch (error) {
                    permit.release();
                    throw error;
                  }
                },
                waitForUserAction: async (_, page, url, reason) => {
                  const permit = await handoffs.acquire(
                    signal,
                    "Handoff cancelled",
                  );
                  const closed = () => controller.abort();
                  try {
                    if (!live() || page.isClosed()) return false;
                    page.once("close", closed);
                    await page.bringToFront();
                    const receipt = await raiseAsServer(
                      things,
                      Handoff,
                      {
                        workspace: session,
                        by: caller,
                        to: [owner],
                        why: "Complete the browser action on the server desktop.",
                        input: {
                          site: new URL(url).origin,
                          machine: hostname(),
                          reason,
                        },
                      },
                      ctx,
                    );
                    const state = await ctx.get(RequestOutcomeOf, {
                      request: receipt.request,
                    });
                    const answer = await until(
                      state.outcome,
                      (value) => value.kind !== "open",
                      withAbortSignal(signal, ctx),
                    );
                    return (
                      live() &&
                      !page.isClosed() &&
                      answer.kind === "resolved" &&
                      answer.answers.some((a) => a.person === owner) &&
                      typeof answer.result === "object" &&
                      answer.result !== null &&
                      "ready" in answer.result &&
                      answer.result.ready === true
                    );
                  } finally {
                    page.off("close", closed);
                    permit.release();
                  }
                },
              },
              signal,
              undefined,
              join(root, "cache"),
            );
            if (!live() || signal.aborted)
              throw forbidden("Read Page access changed");
            return result.content[0].text;
          } catch (error) {
            if (error instanceof UrlPolicyError)
              throw forbidden("URL refused by Read Page network policy");
            if (error instanceof HandoffError)
              throw new Error(
                `Chrome handoff cancelled, expired, interrupted or still blocked on ${hostname()}`,
              );
            throw new Error(
              `Read Page failed or access changed. Check Chrome and the graphical desktop on ${hostname()}`,
            );
          } finally {
            clearInterval(monitor);
          }
        },
      };
    },
  });
});
