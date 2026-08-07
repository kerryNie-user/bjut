import type { FastifyInstance } from "fastify";

import type { NetworkService } from "../network/network-service.js";

interface NetworkRouteServices {
  readonly network: NetworkService;
}

export function registerNetworkRoutes(app: FastifyInstance, services: NetworkRouteServices): void {
  app.get("/api/network", async () => services.network.status());

  app.post("/api/network/login", async (request) => {
    return services.network.login();
  });
}
