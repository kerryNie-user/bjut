import type { FastifyInstance } from "fastify";

import type { NetworkService, NetworkStatus } from "../network/network-service.js";

interface NetworkRouteServices {
  readonly network: NetworkService;
}

export function registerNetworkRoutes(app: FastifyInstance, services: NetworkRouteServices): void {
  app.get<{ Querystring: { refresh?: string } }>("/api/network", async (request) =>
    services.network.snapshot?.(request.query.refresh === "1") ?? services.network.status());

  const streams = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const close of [...streams]) close();
  });

  app.get("/api/network/events", async (request, reply) => {
    if (!services.network.subscribe) {
      return reply.status(503).send({ code: "NETWORK_EVENTS_UNAVAILABLE", message: "当前网络服务不支持实时状态推送" });
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    reply.raw.flushHeaders();
    let closed = false;
    let unsubscribe: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let revision = 0;
    let previous: string | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe?.();
      streams.delete(close);
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    const send = (status: NetworkStatus) => {
      if (closed) return;
      revision++;
      const serialized = JSON.stringify(status);
      if (serialized === previous) return;
      previous = serialized;
      // Drop a stalled browser rather than buffering an unbounded event history.
      if (!reply.raw.write(`data: ${serialized}\n\n`)) close();
    };
    reply.raw.once("close", close);
    reply.raw.once("error", close);
    streams.add(close);
    heartbeat = setInterval(() => {
      if (!closed && !reply.raw.write(": keepalive\n\n")) close();
    }, 15_000);
    heartbeat.unref();
    try {
      const removeListener = services.network.subscribe(send);
      unsubscribe = removeListener;
      if (closed) { removeListener(); return; }
      const initialRevision = revision;
      if (services.network.snapshot) send(services.network.snapshot());
      else {
        const initial = await services.network.status();
        if (revision === initialRevision) send(initial);
      }
    } catch (error) {
      request.log.warn({ error: error instanceof Error ? error.message : String(error) }, "network event stream failed");
      close();
    }
  });

  app.post("/api/network/wifi-authorization", async (_request, reply) => {
    if (!services.network.authorizeWifi) return reply.status(501).send({ code: "UNSUPPORTED", message: "当前系统不支持 Wi-Fi 名称授权" });
    return services.network.authorizeWifi();
  });

  app.post("/api/network/login", async (request) => {
    const result = await services.network.login();
    request.log.info({ success: result.success, state: result.state, environment: result.environment, code: result.code }, "network login completed");
    return result;
  });
}
