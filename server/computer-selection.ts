import { parseSurface, type Surface } from "./surface.ts";

export interface ComputerOption {
  surface: Surface;
  available: boolean;
  ready: boolean;
  canStart: boolean;
  canCreate: boolean;
}

export interface ComputerTarget {
  surface: Surface;
  remoteDesktopId?: string;
  vpsAlias?: string;
}

export function sameComputer(a: ComputerTarget | undefined, b: ComputerTarget | undefined): boolean {
  return Boolean(a && b && a.surface === b.surface && a.remoteDesktopId === b.remoteDesktopId && a.vpsAlias === b.vpsAlias);
}

export function computerTarget(surface: Surface | undefined, remoteDesktopId?: string): ComputerTarget | undefined {
  return surface && (surface === "remote" ? { surface, remoteDesktopId } : { surface });
}

export function namedComputers<T extends { name: string }>(computers: readonly T[], name: string): T[] {
  const normalized = name.trim().toLowerCase();
  return computers.filter(computer => computer.name.toLowerCase() === normalized);
}

export function computerNamedInRequest<T extends { name: string }>(computers: readonly T[], text: string): T | undefined {
  const requested = text.match(/^(?:(?:please[ \t]+)?(?:use|work on)[ \t]+|(?:请[ \t]*)?(?:使用|用|在)[ \t]*)/i);
  if (!requested) return undefined;
  const rest = text.slice(requested[0].length).trimStart().toLowerCase();
  const matches = computers.filter(({ name }) => {
    const prefix = name.toLowerCase();
    if (!rest.startsWith(prefix)) return false;
    return !rest[prefix.length] || /[\s.,:!?，。！：？、]|[\p{Script=Han}]/u.test(rest[prefix.length]!);
  });
  const longest = Math.max(0, ...matches.map(computer => computer.name.length));
  const exact = matches.filter(computer => computer.name.length === longest);
  if (exact.length !== 1) return undefined;
  const suffix = rest.slice(longest);
  if (/^\s*(?:,|，|、|和|及|and\b)/iu.test(suffix) &&
      computers.some(({ name }) => suffix.toLowerCase().includes(name.toLowerCase()))) return undefined;
  return exact[0];
}

export async function firstAvailableComputer(
  candidates: readonly (ComputerTarget | undefined)[],
  available: (candidate: ComputerTarget) => Promise<boolean>,
): Promise<{ target?: ComputerTarget; skipped: ComputerTarget[] }> {
  const skipped: ComputerTarget[] = [];
  for (const candidate of candidates) {
    if (!candidate || skipped.some(previous => sameComputer(previous, candidate))) continue;
    if (await available(candidate)) return { target: candidate, skipped };
    skipped.push(candidate);
  }
  return { skipped };
}

/** The place a person chose for this conversation: their own pin in it, else the bot's Works on. A pin a turn made on
 * its own is not a choice, and Auto or Off chooses no place. */
export function chosenPlace(task: { surface?: Surface; surfaceSource?: "user" | "auto" } | undefined, worksOn: string | undefined): Surface | undefined {
  if (task?.surface && task.surfaceSource !== "auto") return task.surface;
  return parseSurface(worksOn);
}

/** `startsOnFirstCall`: the turn's first computer call creates or wakes it, so it is this turn's before it is up, and
 * asking for it (or for Auto) keeps it rather than restarting the request elsewhere.
 * `chosen`: the place the person chose. Auto keeps it whenever it can be had, up or not, so a bot never moves their work
 * to another computer on its own; only a request naming another place moves it. Otherwise a private desktop that is set
 * up (up, stopped, or recreatable on this device) comes before waking or creating a cloud computer. */
export function pickComputer<T extends ComputerOption>(
  options: readonly T[],
  requested: Surface | "auto",
  current: string | undefined,
  startsOnFirstCall: boolean,
  chosen?: Surface,
): { option: T | undefined; current: boolean } {
  const isCurrent = (option: T) => option.surface === current && (option.ready || (startsOnFirstCall && option.available));
  const kept = chosen === undefined ? undefined : options.find((candidate) => candidate.surface === chosen && candidate.available);
  const option = requested !== "auto" ? options.find((candidate) => candidate.surface === requested)
    : kept ?? options.find(isCurrent)
      ?? options.find((candidate) => candidate.ready && candidate.surface === "vm")
      ?? options.find((candidate) => candidate.ready && candidate.surface !== "browser")
      ?? options.find((candidate) => candidate.ready && candidate.surface === "browser")
      ?? options.find((candidate) => candidate.available && candidate.surface === "vm")
      ?? options.find((candidate) => candidate.canStart)
      ?? options.find((candidate) => candidate.canCreate);
  return { option, current: option !== undefined && isCurrent(option) };
}
