#!/usr/bin/env node
// Applies the room-skills v3 P0+P1 changes by exact-match edits, run from the repository root.
// Every edit must match exactly once; a miss or a double hit fails the run before anything is written.
import { readFileSync, writeFileSync } from "node:fs";

const files = new Map();
const read = (path) => { if (!files.has(path)) files.set(path, readFileSync(path, "utf8")); return files.get(path); };
const edits = [];
const edit = (label, path, from, to) => edits.push({ label, path, from, to });

edit("store-grouprecord", "server/store.ts",
  'export type GroupRecord = Omit<WireGroup, "working" | "usage"> & { installedPackage?: GroupPackageStamp };',
  'export type GroupRecord = Omit<WireGroup, "working" | "usage"> & { installedPackage?: GroupPackageStamp; /** The room folder\'s project configuration an admin confirmed (room-trust.ts): the set hash it was confirmed under, and when. */ projectTrust?: { hash: string; at: number } };');
edit("store-patchpick", "server/store.ts",
  '"holds" | "heldMessages">>): GroupRecord | null {',
  '"holds" | "heldMessages" | "projectTrust">>): GroupRecord | null {');
edit("store-privatekeys", "server/store.ts",
  'export type GroupWirePrivateKeys = "installedPackage";',
  'export type GroupWirePrivateKeys = "installedPackage" | "projectTrust";');
edit("contracts-turninput", "server/contracts.ts",
  '  botSettingsFile?: string;\n  /** Per-call ceiling (ms) for this turn\'s MCP tools; absent is the driver\'s default (10 min). */',
  '  botSettingsFile?: string;\n  /** The turn\'s folder is a room folder whose project configuration no admin has confirmed (room-trust.ts): the\n   * driver loads none of the folder\'s harness files itself — no `.mcp.json` servers, and hooks stay off. */\n  projectConfigUntrusted?: boolean;\n  /** Per-call ceiling (ms) for this turn\'s MCP tools; absent is the driver\'s default (10 min). */');
edit("claude-mcpgate", "server/drivers/claude.ts",
  'if (isolated && turn.cwd && !shellOff(turn)) {',
  'if (isolated && turn.cwd && !shellOff(turn) && turn.projectConfigUntrusted !== true) {');
edit("claude-hooksoff", "server/drivers/claude.ts",
  'if (hooks) own.hooks = claudeHookSettings(HOOK_HELPER_PATH);',
  'if (hooks) own.hooks = claudeHookSettings(HOOK_HELPER_PATH);\n      if (turn.projectConfigUntrusted) own.disableAllHooks = true;');
edit("sl-readsignature", "server/host/skills-library.ts",
  'const readBotSkillFile = (bot: BotRecord, name: string): string | null => {',
  'const readBotSkillFile = (bot: BotRecord, name: string, roomDir?: string | null): string | null => {');
edit("sl-readroomfirst", "server/host/skills-library.ts",
  'const own = readSkillFile(bot.id, name);',
  '// The room folder\'s skills win: its copy of a name reads before the bot\'s own, this computer\'s or the engine\'s.\n    if (roomDir) {\n      const room = projectFor(bot, "", roomDir, deps.instanceOf?.(bot.modelSelection.instanceId)).find((skill) => skill.name === name);\n      if (room) return readNativeSkillFile(room);\n    }\n    const own = readSkillFile(bot.id, name);');
edit("sl-importsfor", "server/host/skills-library.ts",
  'const importsFor = (bot: BotRecord, assigned: readonly string[] | undefined, instance: TurnInstance | undefined): ImportedSkillView[] =>\n    importedSkillsFor(bot.id, new Set(resolveBotSkills(bot.id, assigned).map((skill) => skill.name)),\n      nativeSkillFolders(engineOf(instance), { claudeUserSkills: claudeUserSkillsEnabled(cfg) }));',
  'const importsFor = (bot: BotRecord, assigned: readonly string[] | undefined, instance: TurnInstance | undefined,\n    shadowedExtra?: ReadonlySet<string>): ImportedSkillView[] =>\n    importedSkillsFor(bot.id, new Set([...resolveBotSkills(bot.id, assigned).map((skill) => skill.name), ...(shadowedExtra ?? [])]),\n      nativeSkillFolders(engineOf(instance), { claudeUserSkills: claudeUserSkillsEnabled(cfg) }));');
edit("sl-projectinuse", "server/host/skills-library.ts",
  'const projectInUse = (bot: BotRecord, threadId: string, cwd: string | null | undefined, instance: TurnInstance | undefined, assigned: readonly string[] | undefined): NativeSkill[] => {\n    const folder = cwd === undefined ? threadFolder(bot, threadId) : cwd;\n    const names = new Set([',
  'const projectInUse = (bot: BotRecord, threadId: string, cwd: string | null | undefined, instance: TurnInstance | undefined, assigned: readonly string[] | undefined, roomDir?: string | null): NativeSkill[] => {\n    const folder = cwd === undefined ? threadFolder(bot, threadId) : cwd;\n    // The room folder\'s skills win every same-name: none of its names gives way to the bot\'s own, this computer\'s or the engine\'s.\n    if (roomDir) return projectFor(bot, threadId, folder, instance);\n    const names = new Set([');
edit("sl-skillsindex", "server/host/skills-library.ts",
  'skillsIndex(bot: BotRecord, threadId: string | undefined, instance?: TurnInstance, cwd?: string | null): string {\n      const assigned = threadId === undefined ? (skillsLibraryEnabled(cfg) ? bot.assignedSkills ?? [] : undefined) : conversationSkills(bot, threadId);\n      const available = importsFor(bot, assigned, instance);\n      const listed = listedImports(bot, available);\n      const thread = threadId ?? bot.threadId;\n      const project = thread ? projectInUse(bot, thread, cwd, instance, assigned) : [];',
  'skillsIndex(bot: BotRecord, threadId: string | undefined, instance?: TurnInstance, cwd?: string | null, roomDir?: string | null): string {\n      const assigned = threadId === undefined ? (skillsLibraryEnabled(cfg) ? bot.assignedSkills ?? [] : undefined) : conversationSkills(bot, threadId);\n      const thread = threadId ?? bot.threadId;\n      const project = thread ? projectInUse(bot, thread, cwd, instance, assigned, roomDir) : [];\n      const available = importsFor(bot, assigned, instance, roomDir ? new Set(project.map((skill) => skill.name)) : undefined);\n      const listed = listedImports(bot, available);');
edit("sl-expand-signature", "server/host/skills-library.ts",
  'lines: ReadonlyArray<{ sendId?: string; text?: string }> = [], ownStart = false, privateOnly = false): string {',
  'lines: ReadonlyArray<{ sendId?: string; text?: string }> = [], ownStart = false, privateOnly = false, roomDir?: string | null): string {');
edit("sl-expand-roomseed", "server/host/skills-library.ts",
  'const files = enabledSkillFiles(bot.id, mentioned, assigned);\n      const add = (skills: readonly ImportedSkillView[]) => {',
  'const files = enabledSkillFiles(bot.id, mentioned, assigned);\n      // The room folder\'s skills win: its copy of a name links in before the bot\'s own, this computer\'s or the engine\'s.\n      const roomProject = roomDir ? projectInUse(bot, threadId, roomDir, instance ?? deps.instanceOf?.(bot.modelSelection.instanceId), assigned, roomDir) : [];\n      if (roomProject.length) {\n        for (const skill of roomProject) if (mentioned.includes(skill.name) && !skill.modelOnly && !files.has(skill.name)) files.set(skill.name, skill.file);\n      }\n      const roomNames = roomProject.length ? new Set(roomProject.map((skill) => skill.name)) : undefined;\n      const add = (skills: readonly ImportedSkillView[]) => {');
edit("sl-expand-imports", "server/host/skills-library.ts",
  'if (files.size < mentioned.length) add(importsFor(bot, assigned, instance));',
  'if (files.size < mentioned.length) add(importsFor(bot, assigned, instance, roomNames));');
edit("sl-expand-natives", "server/host/skills-library.ts",
  'add(nativesFor(bot, threadId, instance, cwd).filter((skill) => !switched.has(skill.name) && isNativeSkillEnabled(bot.id, skill.name)));',
  'add(nativesFor(bot, threadId, instance, cwd).filter((skill) => !switched.has(skill.name) && !roomNames?.has(skill.name) && isNativeSkillEnabled(bot.id, skill.name)));');
edit("sl-expand-project", "server/host/skills-library.ts",
  'if (files.size < mentioned.length) add(projectInUse(bot, threadId, cwd, instance, assigned).filter((skill) => !skill.modelOnly));',
  'if (files.size < mentioned.length) add(projectInUse(bot, threadId, cwd, instance, assigned, roomDir).filter((skill) => !skill.modelOnly));');
edit("sl-roommemberskills", "server/host/skills-library.ts",
  '  return {\n    listBotSkills,\n    readBotSkillFile,\n    readBotSkillFiles,\n',
  '  /** A room member\'s skills against the room\'s folder, with the room folder winning same-name collisions: the\n   * room\'s copies first, then the bot\'s own and library skills, then this computer\'s, then its engine\'s own\n   * folders. Each listing keeps its origin; the bot\'s own and library ones are marked here. */\n  const roomMemberSkills = (bot: BotRecord, roomDir: string | null, threadId?: string): Array<SkillListing & { origin?: string; modelOnly?: true }> => {\n    const instance = deps.instanceOf?.(bot.modelSelection.instanceId);\n    const project = roomDir ? projectFor(bot, "", roomDir, instance) : [];\n    const projectNames = new Set(project.map((skill) => skill.name));\n    const privateNames = new Set(listSkills(bot.id).map((skill) => skill.name));\n    const own = ownSkills(bot);\n    const listed = [...own, ...importedSkillListings(bot.id, new Set([...own.map((skill) => skill.name), ...projectNames]), aboutBot(bot))];\n    const names = new Set([...listed.map((skill) => skill.name), ...projectNames]);\n    const natives = nativesFor(bot, threadId ?? bot.threadId, instance).filter((skill) => !names.has(skill.name));\n    return [\n      ...listed.map((skill) => ({ ...skill, origin: (skill as { origin?: string }).origin ?? (privateNames.has(skill.name) ? "private" : "library") })),\n      ...natives.map((skill) => ({ ...nativeSkillListing(skill, isNativeSkillEnabled(bot.id, skill.name)), ...(skill.modelOnly ? { modelOnly: true as const } : {}) })),\n      ...project.map((skill) => ({ ...projectSkillListing(skill), ...(skill.modelOnly ? { modelOnly: true as const } : {}) })),\n    ];\n  };\n\n  return {\n    listBotSkills,\n    readBotSkillFile,\n    readBotSkillFiles,\n    roomMemberSkills,\n');
edit("idx-import1", "server/index.ts",
  'import { groupTurnCwd } from "./room-cwd.ts";',
  'import { groupTurnCwd } from "./room-cwd.ts"; import { roomTrustHash, roomTrustState } from "./room-trust.ts";');
edit("idx-import2", "server/index.ts",
  'import { folderToFollow, inMyFolderCwd, validateBotCwd } from "./bot-cwd.ts";',
  'import { folderToFollow, inMyFolderCwd, validateBotCwd } from "./bot-cwd.ts";\nimport { createRoomSkillsRoutes } from "./routes/room-skills.ts";');
edit("idx-update-sig", "server/index.ts",
  'function updateChannel(groupId: string, value: unknown): GroupRecord {',
  'function updateChannel(groupId: string, value: unknown, options: { admin?: boolean } = {}): GroupRecord {\n  const admin = options.admin !== false;');
edit("idx-cwd-gate", "server/index.ts",
  '  if (body.cwd !== undefined) {\n    if (existing.dm) throw Object.assign(new Error("direct-message channels cannot have a working folder"), { status: 400 });',
  '  // The room\'s folder and its confirmed project configuration are admin-only, like resetAudience: a bot\'s or\n  // a Chief\'s PATCH never carries them (channels.ts gates sessions; the internal room tools pass admin: false).\n  if ((body.cwd !== undefined || body.projectTrust !== undefined) && !admin) {\n    throw Object.assign(new Error("changing a room\'s working folder or its project-configuration confirmation requires an admin"), { status: 403 });\n  }\n  if (body.cwd !== undefined) {\n    if (existing.dm) throw Object.assign(new Error("direct-message channels cannot have a working folder"), { status: 400 });');
edit("idx-trust-patch", "server/index.ts",
  '    patch.cwd = checked.cwd ?? undefined;\n  }',
  '    patch.cwd = checked.cwd ?? undefined;\n    if (!checked.cwd) patch.projectTrust = undefined;\n  }\n  if (body.projectTrust !== undefined) {\n    if (body.projectTrust === null) patch.projectTrust = undefined;\n    else if (typeof body.projectTrust === "object" && (body.projectTrust as { confirmed?: unknown }).confirmed === true) {\n      const dir = (patch.cwd as string | undefined) ?? existing.cwd;\n      if (!dir) throw Object.assign(new Error("set the room\'s working folder before confirming its project configuration"), { status: 400 });\n      const hash = roomTrustHash(dir);\n      const asked = (body.projectTrust as { hash?: unknown }).hash;\n      if (typeof asked === "string" && asked !== hash) {\n        throw Object.assign(new Error("the folder\'s project configuration changed; confirm the current set again"), { status: 409 });\n      }\n      patch.projectTrust = { hash, at: Date.now() };\n    } else throw Object.assign(new Error("projectTrust must be { confirmed: true } or null"), { status: 400 });\n  }');
edit("idx-routes", "server/index.ts",
  'createBotSkillsRoutes({ store, cfg, listBotSkills, readBotSkillFile, stagedSkillListing, team: Boolean(CLOUD_TEAM) });',
  'createBotSkillsRoutes({ store, cfg, listBotSkills, readBotSkillFile, stagedSkillListing, team: Boolean(CLOUD_TEAM) }); ROUTES.push(createRoomSkillsRoutes({ store, roomMemberSkills: skillsHost.roomMemberSkills, instanceOf: (instanceId) => { const instance = registry.get(instanceId); return instance ? { instanceId, driverKind: instance.driverKind } : undefined; } }));');
edit("idx-roomturn", "server/index.ts",
  'assertRoomFolder(cwd); if (workspace && bot.memoryEnabled !== false) beginMemoryTurn(teamHost.layer(bot.id, threadId), threadId); if (workspace) { botBox.lend(bot.id, threadId, teamHost.layerDirs(bot.id, threadId)); teamFilesHost.beginTurn(bot.id, threadId); }',
  'assertRoomFolder(cwd); if (workspace && bot.memoryEnabled !== false) beginMemoryTurn(teamHost.layer(bot.id, threadId), threadId); if (workspace) { botBox.lend(bot.id, threadId, teamHost.layerDirs(bot.id, threadId)); teamFilesHost.beginTurn(bot.id, threadId); }\n  const roomDirForSkills = readyGroup.cwd && cwd === readyGroup.cwd ? readyGroup.cwd : null;\n  const roomHarness = roomDirForSkills ? roomTrustState(roomDirForSkills, readyGroup.projectTrust) : undefined;\n  const roomProjectUntrusted = roomHarness?.state === "unconfirmed" || roomHarness?.state === "changed";\n  const roomSkillCommandNote = worksInWorkspace && roomDirForSkills\n    ? skillsHost.expandSkillCommand(bot, threadId, latestUser?.text ?? "", instance, [], false, false, roomDirForSkills)\n    : "";\n  const roomSkillTail = roomSkillCommandNote && roomSkillCommandNote !== (latestUser?.text ?? "") ? `\\n\\n${roomSkillCommandNote}` : "";');
edit("idx-skillsindex-call", "server/index.ts",
  'skillsHost.skillsIndex(bot, threadId, instance, cwd ?? null)',
  'skillsHost.skillsIndex(bot, threadId, instance, cwd ?? null, roomDirForSkills)');
edit("idx-tail", "server/index.ts",
  'window: roomWindow, tail: roomTail, wrap:',
  'window: roomWindow, tail: roomTail + roomSkillTail, wrap:');
edit("idx-turnflag", "server/index.ts",
  'botSettingsFile: botSettingsFile(readyBot),',
  'botSettingsFile: botSettingsFile(readyBot),\n        ...(roomProjectUntrusted ? { projectConfigUntrusted: true } : {}),');
edit("idx-internaladmin", "server/index.ts",
  'const updated = updateChannel(room.id, patch);',
  'const updated = updateChannel(room.id, patch, { admin: false });');
edit("ch-import", "server/routes/channels.ts",
  'import { validateConversationCwd } from "../bot-cwd.ts";',
  'import { validateConversationCwd } from "../bot-cwd.ts";\nimport { roomHarnessFiles, roomTrustState } from "../room-trust.ts";');
edit("ch-roomadmin", "server/routes/channels.ts",
  '        if (field) return json(res, 403, { error: `forbidden: this session may rename or mark a room, not change "${field}" (needs the admin scope)` });\n      }',
  '        if (field) return json(res, 403, { error: `forbidden: this session may rename or mark a room, not change "${field}" (needs the admin scope)` });\n      }\n      const roomAdmin = auth.kind === "loopback" || auth.scopes.includes("admin");');
edit("ch-call1", "server/routes/channels.ts",
  'const group = Object.keys(shared).length ? updateChannel(m[1], shared) : renamed;',
  'const group = Object.keys(shared).length ? updateChannel(m[1], shared, { admin: roomAdmin }) : renamed;');
edit("ch-call2a", "server/routes/channels.ts",
  'const group = updateChannel(m[1], body);',
  'const group = updateChannel(m[1], body, { admin: roomAdmin });\n      const harness = body.cwd !== undefined && group.cwd\n        ? { files: roomHarnessFiles(group.cwd), state: roomTrustState(group.cwd, group.projectTrust).state }\n        : undefined;');
edit("ch-call2b", "server/routes/channels.ts",
  'return json(res, 200, { group: own(publicGroupState(group)) } satisfies RoomUpdateResponse);',
  'return json(res, 200, { group: own(publicGroupState(group)), ...(harness ? { harness } : {}) });');
edit("uss-append", "src/lib/use-slash-skills.ts",
  '  return active && skills && skills.botId === botId ? skills.list : [];\n}',
  '  return active && skills && skills.botId === botId ? skills.list : [];\n}\n\ninterface RoomSkillsResponse {\n  skills?: Array<{ name?: unknown; description?: unknown; origin?: unknown; source?: unknown; roomWins?: unknown; unavailableReason?: unknown }>;\n}\n\nconst ORIGIN_TAG: Record<string, string> = {\n  room: "room folder",\n  private: "bot\'s own",\n  library: "library",\n  imported: "this computer",\n  native: "this computer",\n};\n\n/** One `/` entry per room skill; its description names where the winning copy comes from, or why no engine can run it. */\nexport function roomSlashSkills(body: RoomSkillsResponse | null | undefined): SlashSkill[] {\n  return (body?.skills ?? []).flatMap((skill) => {\n    if (typeof skill.name !== "string") return [];\n    const tag = typeof skill.unavailableReason === "string" && skill.unavailableReason\n      ? `unavailable — ${skill.unavailableReason}`\n      : typeof skill.origin === "string" ? ORIGIN_TAG[skill.origin] ?? "" : "";\n    return [{ name: skill.name, description: [typeof skill.description === "string" ? skill.description : "", tag].filter(Boolean).join(" — ") }];\n  });\n}\n\nexport function useRoomSlashSkills(groupId: string | undefined, threadId: string, active: boolean): SlashSkill[] {\n  const [skills, setSkills] = useState<{ groupId: string; list: SlashSkill[] } | null>(null);\n  useEffect(() => {\n    if (!groupId || !active) return;\n    let cancelled = false;\n    api(`/api/rooms/${groupId}/skills?threadId=${encodeURIComponent(threadId)}`)\n      .then((body) => { if (!cancelled) setSkills({ groupId, list: roomSlashSkills(body as RoomSkillsResponse) }); })\n      .catch(() => { if (!cancelled) setSkills({ groupId, list: [] }); });\n    return () => {\n      cancelled = true;\n      setSkills(null);\n    };\n  }, [groupId, threadId, active]);\n  return active && skills && skills.groupId === groupId ? skills.list : [];\n}');
edit("composer-import", "src/components/Composer.tsx",
  'import { useSlashSkills } from "@/lib/use-slash-skills";',
  'import { useRoomSlashSkills, useSlashSkills } from "@/lib/use-slash-skills";');
edit("composer-hook", "src/components/Composer.tsx",
  'const slashSkills = useSlashSkills(group || isPlaceId(bot?.id) ? undefined : bot?.id, threadId, Boolean(slash) && slash?.start !== dismissedSlashAt);',
  'const slashSkills = useSlashSkills(group || isPlaceId(bot?.id) ? undefined : bot?.id, threadId, Boolean(slash) && slash?.start !== dismissedSlashAt);\n  const roomSlashSkills = useRoomSlashSkills(group?.id, threadId, Boolean(group) && Boolean(slash) && slash?.start !== dismissedSlashAt);');
edit("composer-push", "src/components/Composer.tsx",
  'available.push(...skillSlashCommands(slashSkills).filter((command) => !available.some((builtIn) => builtIn.id === command.id)));',
  'available.push(...skillSlashCommands(group ? roomSlashSkills : slashSkills).filter((command) => !available.some((builtIn) => builtIn.id === command.id)));');
edit("composer-deps", "src/components/Composer.tsx",
  '}, [slash, dismissedSlashAt, group, bot, threadCommandAvailable, startedThread, canLearn, state.instances, locale, slashSkills, forkOwnerId]);',
  '}, [slash, dismissedSlashAt, group, bot, threadCommandAvailable, startedThread, canLearn, state.instances, locale, slashSkills, roomSlashSkills, forkOwnerId]);');
edit("docs-modelonly", "docs/custom-mcp-servers.md",
  'except one marked `user-invocable: false`, which only the model uses. A',
  'except one marked `user-invocable: false` in its frontmatter — OpenMausBot\'s own lists call such a skill model-only (`modelOnly`). A');
edit("docs-room", "docs/custom-mcp-servers.md",
  'their names, an engine without file tools gets none, and they never travel in a\nbot or team package.',
  'their names, an engine without file tools gets none, and they never travel in a\nbot or team package.\n\nIn a room whose working folder is such a project, the room folder\'s skills win every same-name: a room\nfolder\'s copy runs before the bot\'s own, the person\'s own folders, or the library\'s. The `/` menu of a room\nlists every member bot\'s skills against that folder, each naming where its copy comes from and which engines\ncan run it.\n\nA room folder can also carry harness files an engine reads by itself (`.claude/settings.json`, `.mcp.json`,\n`.codex/config.toml`). Until an admin confirms the folder\'s project configuration, OpenMausBot loads none of\nthem itself — the folder\'s `.mcp.json` servers stay out of Claude turns and its hooks stay off — and setting\nthe folder\'s working folder reports what was found. The confirmation binds to one set: the folder\'s skill\nnames plus each harness file\'s contents, so a commit that touches neither never asks again, and a new skill\nor an edited file asks once more. `PATCH /api/groups/:id` accepts `{ "projectTrust": { "confirmed": true } }`\nfrom an admin; the room\'s working folder and this confirmation are admin-only fields.');

let failed = 0;
for (const { label, path, from, to } of edits) {
  const text = read(path);
  const first = text.indexOf(from);
  if (first < 0) { console.error(`MISS   ${label} in ${path}`); failed++; continue; }
  if (text.indexOf(from, first + from.length) >= 0) { console.error(`DOUBLE ${label} in ${path}`); failed++; continue; }
  files.set(path, text.slice(0, first) + to + text.slice(first + from.length));
  console.log(`ok     ${label} (${path})`);
}
if (failed) { console.error(`${failed} edit(s) failed; nothing written`); process.exit(1); }
for (const [path, content] of files) {
  if (readFileSync(path, "utf8") !== content) { writeFileSync(path, content); console.log(`wrote  ${path}`); }
}
console.log(`applied ${edits.length} edits`);
