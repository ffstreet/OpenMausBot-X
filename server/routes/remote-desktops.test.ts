import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createRemoteDesktopProfiles } from "../remote-desktop-profiles.ts";
import { installWindowsVnc } from "../windows-vnc-install.ts";
import { createRemoteDesktopRoutes } from "./remote-desktops.ts";
import type { RouteContext } from "./pass.ts";

vi.mock("../windows-vnc-install.ts", () => ({ installWindowsVnc: vi.fn() }));

it("installs only for an owner's opted-in Windows registration and saves only after verification", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-windows-vnc-route-"));
  try {
    const profiles = createRemoteDesktopProfiles(dir);
    const changed = vi.fn();
    const route = createRemoteDesktopRoutes({
      allowed: auth => auth.kind === "loopback", profiles, changed, list: profiles.list,
      bot: () => null, isRemote: async () => false, desktopId: () => undefined, capture: vi.fn(),
    });
    const input = {
      kind: "windows-vnc-ssh", name: "Windows", host: "windows.example.test", username: "owner",
      password: "ssh-secret", vncPassword: "desktop1",
    } as const;
    async function send(body: unknown, options: { owner?: boolean; id?: string } = {}) {
      const json = vi.fn();
      const path = "/api/remote-desktops" + (options.id ? `/${options.id}` : "");
      await route({
        req: { headers: { "content-type": "application/json" } },
        res: { setHeader: vi.fn() }, path, method: options.id ? "PUT" : "POST",
        auth: { kind: options.owner === false ? "session" : "loopback" },
        json, readBody: async () => body,
      } as unknown as RouteContext);
      return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
    }
    const install = vi.mocked(installWindowsVnc);
    expect((await send({ ...input, installVnc: true }, { owner: false })).status).toBe(403);
    expect((await send({ ...input, vncPassword: "short", installVnc: true })).status).toBe(400);
    const manual = await send({ ...input, name: "Existing Windows" });
    expect(manual.status).toBe(201);
    expect((await send({ ...input, installVnc: true }, { id: manual.body.desktop.id })).status).toBe(400);
    expect(install).not.toHaveBeenCalled();

    install.mockRejectedValueOnce(new Error("VNC verification failed"));
    expect(await send({ ...input, installVnc: true })).toEqual({ status: 502, body: { error: "VNC verification failed" } });
    expect(profiles.list()).toHaveLength(1);

    let verified!: () => void;
    install.mockImplementationOnce(() => new Promise<void>(resolve => { verified = resolve; }));
    const registration = send({ ...input, installVnc: true });
    await Promise.resolve();
    expect(profiles.list()).toHaveLength(1);
    expect((await send({ ...input, installVnc: true })).status).toBe(409);
    verified();
    const saved = await registration;
    expect(saved.status).toBe(201);
    expect(saved.body.desktop).toMatchObject({ kind: "windows-vnc-ssh", vncPort: 5900 });
    expect(JSON.stringify(saved.body)).not.toMatch(/ssh-secret|desktop1|installVnc/);
    expect(profiles.list()).toHaveLength(2);
    expect(changed).toHaveBeenCalledTimes(2);

    install.mockResolvedValueOnce();
    expect((await send({ ...input, installVnc: true })).body.desktop.id).toBe(saved.body.desktop.id);
    expect(profiles.list()).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
