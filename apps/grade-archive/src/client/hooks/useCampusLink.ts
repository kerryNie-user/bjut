import { useEffect, useState } from "react";
import { z } from "zod";
import { campusRequest } from "../api";

const routes = z.record(z.string(), z.string().regex(/^https:\/\/webvpn\.bjut\.edu\.cn\/https\/[0-9a-f]+\/$/));
type Sites = z.infer<typeof routes>;
export const routeChanged = "bjut:webvpn-changed";

// One lookup for all panels in a tab. A change of account or VPN mode
// invalidates in-flight work without waiting for an old probe to finish.
let active: Promise<Sites> | undefined;
const seen = new WeakSet<Event>();
function loadSites(event?: Event) {
  if (event && event.type !== "focus" && !seen.has(event)) {
    seen.add(event);
    active = undefined;
  }
  if (active) return active;
  const request = campusRequest("/api/webvpn/links", {}, routes).finally(() => {
    if (active === request) active = undefined;
  });
  return active = request;
}

export function useCampusLink() {
  const [sites, setSites] = useState<Sites>({});
  useEffect(() => {
    let revision = 0;
    const load = async (event?: Event) => {
      const id = ++revision;
      if (event && event.type !== "focus") setSites({});
      try {
        const links = await loadSites(event);
        if (id === revision) setSites(links);
      } catch { /* Existing public links still work during a local restart. */ }
    };
    void load();
    const events = [routeChanged, "bjut:account-changed", "focus", "online"];
    events.forEach(name => window.addEventListener(name, load));
    return () => {
      ++revision;
      events.forEach(name => window.removeEventListener(name, load));
    };
  }, []);
  return (href: string) => {
    let url: URL;
    try { url = new URL(href); } catch { return href; }
    if (url.username || url.password) return href;
    const prefix = sites[url.origin];
    return prefix ? prefix + url.pathname.slice(1) + url.search + url.hash : href;
  };
}
