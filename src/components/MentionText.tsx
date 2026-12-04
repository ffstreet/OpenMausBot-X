import { Fragment, type CSSProperties, type ReactNode } from "react";
import { mentionClassName, mentionRanges, type MentionPeer, type MentionPerson } from "@/lib/mentions";

export function MentionText({ text, peers, everyone = false, person, inlineLinks = [] }: {
  text: string; peers: readonly MentionPeer[]; everyone?: boolean; person?: MentionPerson;
  inlineLinks?: Array<{ start: number; end: number; node: ReactNode }>;
}) {
  const mentions = mentionRanges(text, peers, everyone, person).map((range) => {
    const style = range.color ? { "--mention-color": range.color } as CSSProperties : undefined;
    return { ...range, node: <span aria-hidden={inlineLinks.length > 0 || undefined} className={mentionClassName(range)} style={style}>{text.slice(range.start, range.end)}</span> };
  });
  let end = 0;
  const parts = [...inlineLinks, ...mentions].sort((a, b) => a.start - b.start || b.end - a.end).map((range) => {
    if (range.start < end) return null;
    const prefix = text.slice(end, range.start);
    end = range.end;
    return <Fragment key={range.start}>{inlineLinks.length ? <span aria-hidden="true">{prefix}</span> : prefix}{range.node}</Fragment>;
  });
  const tail = text.slice(end);
  return <>{parts}{inlineLinks.length ? <span aria-hidden="true">{tail}</span> : tail}</>;
}
