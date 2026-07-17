import type { FastifyInstance } from "fastify";

import type { NetworkService } from "../network/network-service.js";
import { assertLocalMutation } from "./mutation-guard.js";

interface NetworkRouteServices {
  readonly network: NetworkService;
  readonly csrfToken: string;
}

export function registerNetworkRoutes(app: FastifyInstance, services: NetworkRouteServices): void {
  app.get("/api/network", async () => services.network.status());

  app.post("/api/network/login", async (request) => {
    assertLocalMutation(request, services.csrfToken);
    return services.network.login();
  });
}
