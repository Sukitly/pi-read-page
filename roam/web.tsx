import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  CheckRow,
  DescriptionIcon,
  requestForm,
} from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { Handoff, names, Reader } from "./contract.ts";
import { identity } from "./plugin.ts";

const labels = identity.messages({
  en: {
    title: "Read Page",
    note: "Uses Chrome on the Pi server. Enable only in a private session; login and cached pages persist for that session.",
    hidden: "Reading is disabled here.",
    read: "Read web pages",
  },
});
export default defineFacet((_host, self) => {
  requestForm(self, Handoff);
  self.contribute(Translations, labels.translations);
  switchesPage(self, Reader, {
    makeRow: CheckRow,
    title: labels.message("title"),
    icon: DescriptionIcon,
    switches: names,
    note: labels.message("note"),
    hiddenLine: labels.message("hidden"),
    labels: { read: { label: labels.message("read") } },
  });
});
