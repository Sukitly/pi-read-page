import {
  admin,
  bool,
  int,
  method,
  obj,
  opt,
  str,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { identity } from "./plugin.ts";
export const names = ["read"] as const;
export const input = obj({
  url: str({ min: 1, max: 16384 }),
  offset: opt(int({ min: 1 })),
  limit: opt(int({ min: 1, max: 1000 })),
  refresh: opt(bool()),
  preserveQuery: opt(bool()),
});
const base = toolSwitches(names, "Read Page");
export const Reader = identity.thing("tools", {
  ...base,
  make: { for: "people", atLeast: admin },
  seed: { ...base.seed, input: { disabled: ["read", "manage"] } },
  methods: { ...base.methods, readPage: method(input, str()) },
  ticks: {
    ...base.ticks,
    edit: { ...base.ticks.edit, for: "people", atLeast: admin },
    use: { ...base.ticks.use, gives: ["read", "readPage"] },
  },
});
export const Handoff = identity.request("handoff", {
  version: 1,
  input: obj({ machine: str(), site: str(), reason: str() }),
  answer: obj({ ready: bool() }),
  answeredBy: { atLeast: admin },
  raisedBy: "agents",
  lasts: 900000,
  title: "Read Page: browser action required",
  describe: ({ machine, site, reason }) =>
    `Complete ${reason} for ${site} in Chrome on ${machine}. Confirm only when the original tab is ready. Decline if you cannot access that desktop.`,
  waiting: "Waiting for Chrome on the Pi server",
});
