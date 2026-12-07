import { linkPlainPaths } from "../../shared/markdown-plain-paths";
import { windowsPathDestinations } from "../../shared/markdown-windows-paths";

/** Must parse link destinations exactly as the server's message-file parser does. */
export function remarkWindowsPathDestinations(this: { data(): object }) {
  const data = this.data() as { fromMarkdownExtensions?: unknown[] };
  (data.fromMarkdownExtensions ??= []).push(windowsPathDestinations);
}

export function remarkPlainPaths() {
  return (tree: object, file: { value?: unknown }) => {
    if (typeof file.value === "string") linkPlainPaths(tree, file.value);
  };
}
