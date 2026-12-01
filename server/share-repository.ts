import { PackageFormatError } from "../shared/package-format.ts";
import { MANIFEST_NAMES, namedFolderFiles, readShareFolder, SHARE_FOLDER_MAX_BYTES, SHARE_FOLDER_MAX_FILES, type ShareFolder, type ShareFolderFiles } from "../shared/share-folder.ts";

export const TEMPLATE_MANIFESTS = [MANIFEST_NAMES.bot, MANIFEST_NAMES.department] as const;
export const ROOT_TEMPLATE_MANIFESTS = [...TEMPLATE_MANIFESTS, "botmrr.md", "team.mausteam.json"] as const;

export const encodeRepositoryPath = (parts: readonly string[]) => parts.map(encodeURIComponent).join("/");
export const repositorySegment = (part: string) => Boolean(part && part !== "." && part !== ".." && !/[/\\\p{Cc}]/u.test(part));
export const repositoryRef = (ref: string) => ref.split("/").every(repositorySegment);
export const repositoryName = (name: string) => /^[\w.-]+$/.test(name) && name !== "." && name !== "..";

export function repositoryLinkParts(url: URL): string[] | null {
  try {
    return url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
}

export type TemplateFileReader = (path: string, maxBytes: number) => Promise<Uint8Array | null>;

export async function readRepositoryTemplate(
  read: TemplateFileReader,
  names: readonly string[],
  folderName?: string,
  batchSize = 1,
): Promise<ShareFolder | null> {
  for (const name of names) {
    const manifest = await read(name, 1_000_000);
    if (!manifest) continue;
    const files: ShareFolderFiles = { [name]: manifest };
    if (name === MANIFEST_NAMES.bot || name === MANIFEST_NAMES.department) {
      const named = namedFolderFiles(new TextDecoder().decode(manifest));
      if (named.length + 1 > SHARE_FOLDER_MAX_FILES) throw new PackageFormatError("invalid", "This folder has too many files to be a template.");
      let bytesLeft = SHARE_FOLDER_MAX_BYTES - manifest.byteLength;
      for (let start = 0; start < named.length; start += batchSize) {
        const batch = await Promise.all(named.slice(start, start + batchSize).map(async (path) => ({ path, body: await read(path, bytesLeft) })));
        for (const { path, body } of batch) {
          if (!body) continue;
          bytesLeft -= body.byteLength;
          if (bytesLeft < 0) throw new PackageFormatError("too_large", "This template is larger than 4 MB.");
          files[path] = body;
        }
      }
    }
    return readShareFolder(files, folderName);
  }
  return null;
}
