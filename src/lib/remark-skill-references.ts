import { skillMentionRanges } from "../../shared/skill-command";

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName: string; hProperties: Record<string, string> };
}

export function remarkSkillReferences() {
  const visit = (node: MarkdownNode) => {
    if (!node.children || ["link", "linkReference", "code"].includes(node.type)) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text" || !child.value) {
        visit(child);
        return [child];
      }
      const text = child.value;
      const ranges = skillMentionRanges(text);
      if (!ranges.length) return [child];
      const parts: MarkdownNode[] = [];
      let last = 0;
      for (const { reference, start, end } of ranges) {
        if (last < start - 1) parts.push({ type: "text", value: text.slice(last, start - 1) });
        parts.push({
          type: "skillReference",
          data: { hName: "span", hProperties: { "data-room-skill": reference } },
          children: [{ type: "text", value: text.slice(start - 1, end) }],
        });
        last = end;
      }
      if (last < text.length) parts.push({ type: "text", value: text.slice(last) });
      return parts;
    });
  };
  return visit;
}
