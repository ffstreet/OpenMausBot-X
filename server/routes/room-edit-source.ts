import { splitTranscriptAttachments } from "../../src/lib/composer-attachments.ts";
import { splitTranscriptCitations } from "../../shared/citations.ts";
import type { Message } from "../store.ts";

/** Edits create a new branch and cannot carry forward attachments or citations. */
export function editableSource(source: Message, active: readonly Message[]): boolean {
  const latest = active.findLast((line) => line.role === "user");
  const cited = splitTranscriptCitations(source.text ?? "");
  const attachments = splitTranscriptAttachments(cited.display);
  return latest?.id === source.id && !cited.citations.length && !attachments.images.length && !attachments.files.length;
}
