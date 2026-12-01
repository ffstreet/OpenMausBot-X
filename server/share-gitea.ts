import { decodeBase64, PackageFormatError } from "../shared/package-format.ts";
import { MANIFEST_NAMES, type ShareFolder } from "../shared/share-folder.ts";
import { addressClass, ownAddresses } from "./browser/egress/policy.ts";
import { encodeRepositoryPath, readRepositoryTemplate, repositoryLinkParts, repositoryName, repositoryRef, repositorySegment, ROOT_TEMPLATE_MANIFESTS, TEMPLATE_MANIFESTS } from "./share-repository.ts";
import { fetchPublicPage } from "./wait-probes.ts";

const REF_TYPES = { branch: "branches", tag: "tags", commit: "commit" } as const;
type RefType = keyof typeof REF_TYPES;
const COMMIT = /^[a-f\d]{7,64}$/i;

export class GiteaTemplateError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const giteaTokenIsValid = (value: string) => /^[a-zA-Z0-9_-]{1,200}$/.test(value);

export function giteaTemplateSource(input: string) {
  const invalid = () => new GiteaTemplateError("Paste a Gitea repository or template folder link.");
  let url: URL;
  try { url = new URL(input); } catch { throw invalid(); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search) throw invalid();
  const parts = repositoryLinkParts(url);
  if (!parts || parts.length < 2) throw invalid();
  const marker = parts.findIndex((part, index) => index >= 2 && (part === "src" || part === "raw") && Object.hasOwn(REF_TYPES, parts[index + 1] ?? ""));
  const repoEnd = marker === -1 ? parts.length : marker;
  const at = parts.slice(0, repoEnd);
  const owner = at.at(-2)!;
  const repo = at.at(-1)!.replace(/\.git$/i, "");
  const prefix = at.slice(0, -2);
  if (!repositoryName(owner) || !repositoryName(repo) || !prefix.every(repositorySegment)) throw invalid();
  const api = new URL(`/${encodeRepositoryPath([...prefix, "api", "v1", "repos", owner, repo])}/`, url.origin);
  if (marker === -1) return { api, repo };
  const refType = parts[marker + 1] as RefType;
  const rest = parts.slice(marker + 2);
  const [ref, ...path] = rest;
  // A browser link may write a slash in the ref literally, or encode it into its first segment.
  if (!ref || !repositoryRef(ref) || !path.every(repositorySegment) || (parts[marker] === "raw" && !TEMPLATE_MANIFESTS.some((name) => name === path.at(-1)))) throw invalid();
  return { api, repo, refType, ref, path };
}

export async function fetchGiteaTemplate(input: string, options: { token?: string; allowLocal?: boolean; ownPort?: number } = {}): Promise<ShareFolder> {
  const source = giteaTemplateSource(input);
  if (options.token && (!giteaTokenIsValid(options.token) || source.api.protocol !== "https:")) {
    throw new GiteaTemplateError("Use an HTTPS Gitea link and a valid access token for a private repository.");
  }
  if (source.api.protocol === "http:" && !options.allowLocal) throw new GiteaTemplateError("Use an HTTPS Gitea link.");
  const own = ownAddresses();
  const port = Number(source.api.port || (source.api.protocol === "https:" ? 443 : 80));
  const signal = AbortSignal.timeout(45_000);
  const headers = { accept: "application/json", ...(options.token ? { authorization: `token ${options.token}` } : {}) };
  async function json(path: string, maxBytes = 128 * 1024, ref?: string): Promise<unknown> {
    const url = path ? new URL(path, source.api) : new URL(source.api.href.slice(0, -1));
    if (ref) url.searchParams.set("ref", ref);
    const response = await fetchPublicPage(url.href, {
      headers, signal, maxBytes: maxBytes + 1,
      allow: ({ address }) => {
        const kind = addressClass(address, own);
        return kind === "public" || (options.allowLocal === true && port !== options.ownPort &&
          (kind === "private" || kind === "this-machine" || kind === "loopback"));
      },
    });
    if (!response.ok) {
      if (response.status === 404) return null;
      if (response.status === 401 || response.status === 403) throw new GiteaTemplateError("Gitea denied access. For a private repository, enter a token with repository read access.", 422);
      if (response.refused) throw new GiteaTemplateError("This OpenMausBot server cannot reach a Gitea repository on a private address.", 403);
      throw new GiteaTemplateError("Gitea could not be reached. Check the repository link and try again.", signal.aborted ? 504 : 502);
    }
    if (response.body.byteLength > maxBytes) throw new PackageFormatError("too_large", "This template is larger than 4 MB.");
    try { return JSON.parse(response.body.toString("utf8")); } catch {
      throw new GiteaTemplateError("That address did not return a Gitea repository response.", 502);
    }
  }
  const repository = await json("") as { default_branch?: unknown } | null;
  if (!repository) throw new GiteaTemplateError("Gitea could not find the repository. Check the address or enter a token for a private repository.", 404);

  const suppliedRef = source.ref ?? repository.default_branch;
  if (typeof suppliedRef !== "string" || !repositoryRef(suppliedRef)) throw new GiteaTemplateError("Gitea did not name a branch for this repository.", 404);
  let ref = suppliedRef;
  let path = source.path ?? [];
  if (source.refType === "commit") {
    if (!COMMIT.test(ref)) throw new GiteaTemplateError("That Gitea link has an invalid commit.");
  } else {
    const endpoint = REF_TYPES[source.refType ?? "branch"];
    const maxRefParts = Math.min(path.length, 15);
    let found = false;
    for (let count = ref.includes("/") ? 0 : maxRefParts; count >= 0; count--) {
      const candidate = [ref, ...path.slice(0, count)].join("/");
      const revision = await json(`${endpoint}/${encodeRepositoryPath(candidate.split("/"))}`) as { commit?: { id?: unknown; sha?: unknown } } | null;
      if (!revision) continue;
      const sha = revision.commit?.id ?? revision.commit?.sha;
      if (typeof sha !== "string" || !COMMIT.test(sha)) throw new GiteaTemplateError("Gitea did not return a commit for that branch or tag.", 502);
      ref = sha;
      path = path.slice(count);
      found = true;
      break;
    }
    if (!found) throw new GiteaTemplateError("That Gitea branch or tag was not found.", 404);
  }

  const manifest = path.at(-1);
  const names = manifest === MANIFEST_NAMES.bot || manifest === MANIFEST_NAMES.department ? [manifest] : path.length ? TEMPLATE_MANIFESTS : ROOT_TEMPLATE_MANIFESTS;
  if (manifest === MANIFEST_NAMES.bot || manifest === MANIFEST_NAMES.department) path = path.slice(0, -1);
  const template = await readRepositoryTemplate(async (file, maxBytes) => {
    const filename = [...path, ...file.split("/")];
    const value = await json(`contents/${encodeRepositoryPath(filename)}`, Math.ceil(maxBytes * 1.4) + 32 * 1024, ref) as
      { type?: unknown; encoding?: unknown; content?: unknown } | null;
    if (!value) return null;
    if (value.type !== "file" || value.encoding !== "base64" || typeof value.content !== "string") {
      throw new GiteaTemplateError("A template file could not be read as a regular Gitea file.");
    }
    const bytes = decodeBase64(value.content.replace(/\s/g, ""));
    if (!bytes) throw new GiteaTemplateError("Gitea returned unreadable file content.", 502);
    if (bytes.byteLength > maxBytes) throw new PackageFormatError("too_large", "This template is larger than 4 MB.");
    return bytes;
  }, names, path.at(-1) ?? source.repo);
  if (!template) throw new GiteaTemplateError("No bot.md or team.md was found in that Gitea folder.", 404);
  return template;
}
