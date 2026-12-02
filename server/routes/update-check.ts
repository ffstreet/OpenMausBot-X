// GET /api/updates/check: whether a newer version exists, and how this install is updated. Read-only, so client sessions may ask.
// ?fresh=1 is a press of Check for updates, which skips the hour-long cache (server/update-check.ts).
// GET and POST /api/updates/server: the Update server button, for an admin's session only (server/server-update.ts).
import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";

import type { AdminActor } from "../admin-activity.ts";
import { serverVersion } from "../environment.ts";
import { SERVER_ROOT } from "../proxy-paths.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createServerUpdater, holdSystemdUpdateDrain, SERVER_UPDATE_DIR, SERVER_UPDATE_DIR_ENV, systemdUpdateDrainMarker, systemdUpdateRunner, type ServerUpdater } from "../server-update.ts";
import { createUpdateChecker, forkIncludePrerelease, forkUpdateRepo, installKind, updateChannel, updateSources, type UpdateCheck } from "../update-check.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface UpdateCheckRouteDeps {
  check(options?: { fresh?: boolean; includeDesktop?: boolean }): Promise<UpdateCheck>;
  server?: ServerUpdater;
  actor?(auth: RequestAuth, req: IncomingMessage): AdminActor;
}

/** SECURITY: a person's admin session, never loopback: on a server, loopback is a bot's shell or a process beside it. This
 * guards the button only. The request file it leaves is in a folder of the server's user, so until the bots' sandbox is
 * on for self-hosted servers anything running as that user, a bot included, can leave it too; what that can cause is
 * only the standard update (server/server-update.ts). */
export function mayUpdateServer(auth: RequestAuth): boolean {
  return auth.kind === "session" && auth.scopes.includes("admin");
}

export function createUpdateCheckRoutes(deps: UpdateCheckRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, json, auth }) => {
    if (path === "/api/updates/server" && deps.server && (method === "GET" || method === "POST")) {
      if (!mayUpdateServer(auth)) return json(res, 403, { error: "Only an admin of this server, signed in, can update it.", code: "admin_only" });
      if (method === "GET") return json(res, 200, await deps.server.status());
      const done = await deps.server.request(deps.actor?.(auth, req) ?? { kind: "loopback" });
      return json(res, done.status, done.body);
    }
    if (path !== "/api/updates/check" || method !== "GET") return PASS;
    try {
      const fresh = url.searchParams.get("fresh") === "1";
      const includeDesktop = url.searchParams.get("channels") === "1";
      return json(res, 200, await deps.check(includeDesktop ? { fresh, includeDesktop: true } : { fresh }));
    } catch (error) {
      return json(res, 502, { error: `Could not check for updates: ${error instanceof Error ? error.message : String(error)}` });
    }
  };
}

function updateCheckerFor(install: ReturnType<typeof installKind>) {
  const runner = systemdUpdateRunner(install);
  const channel = updateChannel();
  const sources = runner ? ["fork" as const] : updateSources();
  const check = createUpdateChecker({
    current: serverVersion(),
    install,
    channel,
    sources,
    forkRepo: runner?.repo ?? forkUpdateRepo(),
    includeForkPrerelease: !runner && forkIncludePrerelease(),
    forkLinuxOnly: Boolean(runner),
  });
  return { check, systemdEnabled: Boolean(runner), followsStable: channel === "stable" && sources.length === 1 && sources[0] === "official" };
}

export function serverUpdateChecker(where: { desktopManaged: boolean; managed: boolean }): (options?: { fresh?: boolean; includeDesktop?: boolean }) => Promise<UpdateCheck> {
  return updateCheckerFor(installKind({ ...where, serverRoot: SERVER_ROOT })).check;
}

/** Both routes' parts for this server: one shared check, and the button where the install has one. */
export function updateRouteDeps(where: {
  desktopManaged: boolean;
  managed: boolean;
  dataDir: string;
  activeTurns(): number;
  actor(auth: RequestAuth, req: IncomingMessage): AdminActor;
}): UpdateCheckRouteDeps {
  const install = installKind({ ...where, serverRoot: SERVER_ROOT });
  const { check, followsStable, systemdEnabled } = updateCheckerFor(install);
  const dir = process.env[SERVER_UPDATE_DIR_ENV]?.trim() || (install === "docker" ? SERVER_UPDATE_DIR : undefined);
  const server = createServerUpdater({ dir, dataDir: where.dataDir, install, version: serverVersion(), check, activeTurns: where.activeTurns, followsStable, systemdEnabled });
  return { check, server, actor: where.actor };
}

export function createSystemdUpdateGate(where: { desktopManaged: boolean; managed: boolean }, exclusive: (work: () => Promise<void>) => Promise<void>) {
  const marker = systemdUpdateDrainMarker(installKind({ ...where, serverRoot: SERVER_ROOT }));
  const draining = () => Boolean(marker && existsSync(marker));
  const drainRequest = (method: string, path: string) => method === "POST" && path === "/api/updates/server/drain";
  const route: RouteHandler = async ({ res, path, method, json, auth }) => {
    if (!marker || !draining() || !drainRequest(method, path)) return PASS;
    if (auth.kind !== "loopback") return json(res, 403, { error: "The host updater must prepare the restart." });
    return exclusive(async () => {
      if (!draining()) return json(res, 409, { error: "The update request expired." });
      json(res, 200, { ready: true });
      await holdSystemdUpdateDrain(marker);
    });
  };
  const startup = marker && draining() ? holdSystemdUpdateDrain(marker) : null;
  return {
    route,
    refusal(method: string, path: string) {
      return draining() && method !== "GET" && method !== "HEAD" && !drainRequest(method, path);
    },
    exempt(method: string, path: string) {
      return draining() && (drainRequest(method, path) || (method === "GET" && path === "/api/updates/server"));
    },
    startup,
    whenReady(start: () => void) {
      if (startup) void startup.then(start);
      else start();
    },
  };
}
