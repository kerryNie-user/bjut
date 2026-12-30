import { useEffect, useState } from "react";
import { z } from "zod";
import { campusRequest } from "../api";

const routes = z.record(z.string(), z.string().regex(/^https:\/\/webvpn\.bjut\.edu\.cn\/https\/[0-9a-f]+\/$/));
export const routeChanged = "bjut:webvpn-changed";

// Only public gateway links cross into the browser. Its login is independent.
export function useCampusLink() {
  const [sites, setSites] = useState<z.infer<typeof routes>>({});
  useEffect(() => {
    let revision = 0;
    const load = async () => {
      const id = ++revision;
      try {
        const links = await campusRequest("/api/webvpn/links", {}, routes);
        if (id === revision) setSites(links);
      } catch { /* Direct links remain usable while the local service is restarting. */ }
    };
    void load();
    window.addEventListener(routeChanged, load);
    window.addEventListener("bjut:account-changed", load);
    window.addEventListener("focus", load);
    return () => {
      ++revision;
      window.removeEventListener(routeChanged, load);
      window.removeEventListener("bjut:account-changed", load);
      window.removeEventListener("focus", load);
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
