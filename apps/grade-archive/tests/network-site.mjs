import { createServer } from "node:http";
import { once } from "node:events";
import { site } from "./native-site.mjs";

// The browser consumes real EventSource frames. Only the network responses
// are synthetic, so this test never switches the machine's actual Wi-Fi.
export async function networkSite(initial) {
  const app = await site();
  const streams = new Set();
  let snapshot = initial;
  let reads = 0;
  const events = createServer((req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": app.url,
    });
    streams.add(res);
    res.on("close", () => streams.delete(res));
    res.write("data: " + JSON.stringify(snapshot) + "\n\n");
  });
  events.listen(0, "127.0.0.1");
  await once(events, "listening");
  return {
    get reads() {
      return reads;
    },
    streams,
    push(value) {
      snapshot = { ...snapshot, ...value };
      for (const stream of streams) stream.write("data: " + JSON.stringify(snapshot) + "\n\n");
    },
    async open(page) {
      await page.addInitScript(
        (url) => {
          sessionStorage.setItem("bjut:academic-auto-blocked", "1");
          const Actual = window.EventSource;
          window.EventSource = class extends Actual {
            constructor(path, options) {
              super(path === "/api/network/events" ? url : path, options);
            }
          };
        },
        "http://127.0.0.1:" + events.address().port + "/events",
      );
      await page.route("**/api/settings", (route) =>
        route.fulfill({
          json: {
            username: "demo",
            hasPassword: true,
            localDomain: "bjut.com",
            syncTime: "08:30",
            baseUrl: "https://jwglxt.bjut.edu.cn/",
            weightedOnly: false,
          },
        }),
      );
      await page.route(/\/api\/network(?:\?|$)/, (route) => {
        reads++;
        return route.fulfill({ json: snapshot });
      });
      await page.route("**/api/network/billing", (route) =>
        route.fulfill({ status: 503, json: { message: "账单测试" } }),
      );
      await page.goto(app.url + "/network");
    },
    async close() {
      for (const stream of streams) stream.end();
      await new Promise((resolve) => events.close(resolve));
      await app.close();
    },
  };
}
