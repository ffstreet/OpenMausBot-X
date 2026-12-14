import { z } from "zod";
import { remoteDesktopInput, type createRemoteDesktopProfiles } from "../remote-desktop-profiles.ts";
import { installWindowsVnc } from "../windows-vnc-install.ts";
import type { BotRecord } from "../store.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

const pathRoot = "/api/remote-desktops";
const profileId = z.string().uuid();

export function createRemoteDesktopRoutes(deps: {
  allowed(auth: RequestAuth): boolean;
  profiles: ReturnType<typeof createRemoteDesktopProfiles>;
  list(): unknown;
  changed(): void;
  bot(id: string, url: URL): BotRecord | null;
  isRemote(bot: BotRecord): Promise<boolean>;
  desktopId(bot: BotRecord): string | undefined;
  capture(bot: BotRecord, id: string | undefined): Promise<{ png: string; format: string }>;
}): RouteHandler {
  const installs = new Set<string>();
  return async ({ req, res, path, method, auth, json, readBody, url }) => {
    const preview = /^\/api\/bots\/([\w-]+)\/remote-desktop\/preview$/.exec(path);
    if (path !== pathRoot && !path.startsWith(pathRoot + "/") && !preview) return PASS;
    res.setHeader("cache-control", "private, no-store");
    if (!deps.allowed(auth)) return json(res, 403, { error: "Only the workspace owner can manage or view remote desktops." });
    if (preview) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const bot = deps.bot(preview[1]!, url);
      if (!bot || !url.searchParams.has("threadId")) return json(res, 404, { error: "Choose a conversation." });
      if (!await deps.isRemote(bot)) return json(res, 409, { error: "This conversation is not using a remote desktop." });
      const id = deps.desktopId(bot);
      const expected = url.searchParams.get("expectedDesktopId");
      if (expected !== null && expected !== (id ?? "")) return json(res, 409, { error: "The remote desktop is being changed." });
      return json(res, 200, await deps.capture(bot, id));
    }
    if (path === pathRoot && method === "GET") return json(res, 200, { desktops: deps.list() });
    const id = path === pathRoot ? undefined : path.slice(pathRoot.length + 1);
    if (id !== undefined && !profileId.safeParse(id).success) return json(res, 404, { error: "Remote desktop not found." });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    if (method === "DELETE" && id) {
      if (!deps.profiles.remove(id)) return json(res, 404, { error: "Remote desktop not found." });
      deps.changed();
      return json(res, 200, { removed: true });
    }
    if ((method !== "POST" || id !== undefined) && (method !== "PUT" || id === undefined)) {
      return json(res, 405, { error: "method not allowed" });
    }
    const parsed = remoteDesktopInput.safeParse(await readBody(req, 100_000));
    if (!parsed.success) return json(res, 400, { error: "Check the connection name, address, port and credentials." });
    const input = parsed.data;
    const install = input.kind === "windows-vnc-ssh" && input.installVnc === true;
    const save = () => {
      const result = deps.profiles.save(input, id);
      if (!result.ok) return json(res, result.status, { error: result.error });
      deps.changed();
      return json(res, id ? 200 : 201, { desktop: result.profile });
    };
    if (install && id) return json(res, 400, { error: "Automatic installation is only available when adding a remote desktop." });
    if (!id && (install || installs.size > 0) && deps.profiles.list().length + installs.size >= 50) {
      return json(res, 409, { error: "A workspace can save up to 50 remote desktops." });
    }
    if (!install) return save();
    const { password, vncPassword } = input;
    if (!password || vncPassword?.length !== 8) {
      return json(res, 400, { error: "Enter the SSH password and an eight-character VNC password." });
    }
    const key = JSON.stringify([input.host.toLowerCase(), input.port ?? 22]);
    if (installs.has(key)) return json(res, 409, { error: "A VNC installation is already running for this address." });
    installs.add(key);
    try {
      await installWindowsVnc({ ...input, password, vncPassword, vncPort: input.vncPort ?? 5900 });
    } catch (error) {
      return json(res, 502, { error: error instanceof Error ? error.message : "Windows VNC installation could not be confirmed." });
    } finally {
      installs.delete(key);
    }
    return save();
  };
}
