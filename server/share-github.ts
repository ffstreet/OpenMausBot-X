// Reads a template from a public GitHub link: a repository, a folder (tree/<ref>/<path>), a bot.md or team.md (blob,
// raw), or an older single file (a BotMRR Markdown playbook, a team or package JSON). Security: only https to github.com
// links, fetched from raw.githubusercontent.com with no redirects, no token, a timeout and byte caps, and only the files
// the manifest names (shared/share-folder.ts decides which paths those may be).
import { PackageFormatError } from "../shared/package-format.ts";
import { readShareFolder, type ShareFolder } from "../shared/share-folder.ts";
import { encodeRepositoryPath, readRepositoryTemplate, repositoryLinkParts, repositoryName, repositoryRef, repositorySegment, ROOT_TEMPLATE_MANIFESTS, TEMPLATE_MANIFESTS } from "./share-repository.ts";

type Fetcher = typeof fetch;
const RAW = "https://raw.githubusercontent.com";
const WEB_HOSTS = new Set(["github.com", "www.github.com"]);

export function isGithubTemplateLink(input: string): boolean {
  if (!URL.canParse(input)) return false;
  const host = new URL(input).hostname;
  return WEB_HOSTS.has(host) || host === "raw.githubusercontent.com";
}

export class GithubTemplateError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Where a link's template lives: folders to look in for bot.md or team.md (repository roots also for the older files),
 * or one older single file. */
export type GithubTemplateSource =
  | { kind: "folders"; folders: Array<{ base: string; names: readonly string[] }> }
  | { kind: "file"; url: string; name: string };

const baseOf = (owner: string, repo: string, ref: string, path: string[]) => `${RAW}/${encodeRepositoryPath([owner, repo, ...ref.split("/"), ...path])}`;

export function githubTemplateSource(input: string): GithubTemplateSource {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new GithubTemplateError("Paste a GitHub link to a template folder.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new GithubTemplateError("Only HTTPS GitHub links can be imported.");
  const parts = repositoryLinkParts(url);
  if (!parts) throw new GithubTemplateError("That GitHub link isn't one MausBot can read.");
  const [owner, rawRepo, kind, rawRef, ...webPath] = parts;
  const repo = rawRepo?.replace(/\.git$/i, "");
  const fileSource = (owner: string, repo: string, ref: string, path: string[]): GithubTemplateSource => {
    const name = path.at(-1)!;
    if (name === "bot.md" || name === "team.md") {
      return { kind: "folders", folders: [{ base: baseOf(owner, repo, ref, path.slice(0, -1)), names: [name] }] };
    }
    if (!/\.(?:md|json)$/.test(name)) throw new GithubTemplateError("The link must point to a template folder, a bot.md or a team.md.");
    return { kind: "file", url: baseOf(owner, repo, ref, path), name };
  };
  if (owner && repo && repositoryName(owner) && repositoryName(repo)) {
    if (WEB_HOSTS.has(url.hostname)) {
      if (!kind) return { kind: "folders", folders: ["HEAD", "main", "master"].map((branch) => ({ base: baseOf(owner, repo, branch, []), names: ROOT_TEMPLATE_MANIFESTS })) };
      if (rawRef && repositoryRef(rawRef) && webPath.every(repositorySegment)) {
        if (kind === "tree") return { kind: "folders", folders: [{ base: baseOf(owner, repo, rawRef, webPath), names: webPath.length ? TEMPLATE_MANIFESTS : ROOT_TEMPLATE_MANIFESTS }] };
        if ((kind === "blob" || kind === "raw") && webPath.length) return fileSource(owner, repo, rawRef, webPath);
      }
    }
    if (url.hostname === "raw.githubusercontent.com" && kind && repositoryRef(kind) && parts.length >= 4) {
      const path = parts.slice(3);
      if (path.every(repositorySegment)) return fileSource(owner, repo, kind, path);
    }
  }
  throw new GithubTemplateError("Paste a GitHub link to a repository, a template folder, a bot.md or a team.md.");
}

export async function readGithubBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new GithubTemplateError(`GitHub answered with an error (${response.status}). Try again in a few minutes.`, 502);
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) throw new PackageFormatError("too_large", "This template is larger than 4 MB.");
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > maxBytes) throw new PackageFormatError("too_large", "This template is larger than 4 MB.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function fetchBody(url: string, maxBytes: number, fetcher: Fetcher, binary: boolean): Promise<Uint8Array | null> {
  try {
    return await readGithubBytes(await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { accept: binary ? "image/*" : "text/plain, application/json" } }), maxBytes);
  } catch (error) {
    if (error instanceof GithubTemplateError || error instanceof PackageFormatError) throw error;
    throw new GithubTemplateError("Couldn't reach GitHub. Check that you're online and try again.", 502);
  }
}

function fetchFolder(base: string, names: readonly string[], fetcher: Fetcher): Promise<ShareFolder | null> {
  const name = decodeURIComponent(base.slice(base.lastIndexOf("/") + 1));
  return readRepositoryTemplate((path, limit) =>
    fetchBody(`${base}/${encodeRepositoryPath(path.split("/"))}`, limit, fetcher, path.startsWith("avatars/")), names, name);
}

/** A template folder at a raw.githubusercontent.com address, through the folder reader. */
export async function fetchGithubFolder(base: string, fetcher: Fetcher = fetch): Promise<ShareFolder> {
  const folder = await fetchFolder(base, TEMPLATE_MANIFESTS, fetcher);
  if (!folder) throw new GithubTemplateError("No bot.md or team.md was found in that folder.", 404);
  return folder;
}

/** The template a GitHub link points at, through the folder reader. Throws GithubTemplateError or PackageFormatError. */
export async function fetchGithubTemplate(input: string, fetcher: Fetcher = fetch): Promise<ShareFolder> {
  const source = githubTemplateSource(input);
  if (source.kind === "file") {
    const body = await fetchBody(source.url, 1_000_000, fetcher, false);
    if (body === null) throw new GithubTemplateError("Nothing was found at that GitHub link.", 404);
    const key = source.name.endsWith(".json") ? "team.mausteam.json" : "botmrr.md";
    return readShareFolder({ [key]: body });
  }
  for (const sourceFolder of source.folders) {
    const folder = await fetchFolder(sourceFolder.base, sourceFolder.names, fetcher);
    if (folder) return folder;
  }
  throw new GithubTemplateError("No bot.md or team.md was found at that GitHub link.", 404);
}
