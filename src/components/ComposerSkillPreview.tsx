import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { skillMentions } from "../../shared/skill-command";
import { t } from "@/lib/i18n";
import { roomRouteForComposer } from "@/lib/group-routing";
import { useRoomSlashSkills, useSlashSkills } from "@/lib/use-slash-skills";
import { isPlaceId } from "@/lib/place-chat";
import { api, type Bot, type Group } from "@/state/store";

export function useComposerSkillLinks({ draftId, text, bot, group, members, threadId, menuOpen, picks }: {
  draftId: string;
  text: string;
  bot?: Bot;
  group?: Group;
  members?: Bot[];
  threadId: string;
  menuOpen: boolean;
  picks: { ids(text: string): string[] };
}) {
  const names = useMemo(() => skillMentions(text), [text]);
  const active = names.length > 0 || menuOpen;
  const botId = !group && !isPlaceId(bot?.id) ? bot?.id : undefined;
  const botSkills = useSlashSkills(botId, threadId, active);
  const roomSkills = useRoomSlashSkills(group?.id, threadId, active);
  const skills = group ? roomSkills : botSkills;
  const [preview, setPreview] = useState<{ draftId: string; name: string; href: string } | null>(null);
  useEffect(() => setPreview(null), [draftId]);
  const links = new Map<string, string>();
  const scope = group && !group.dm ? `groups/${group.id}` : botId ? `bots/${botId}` : null;
  if (scope && names.length) {
    const query = new URLSearchParams();
    if (threadId) query.set("threadId", threadId);
    if (group && members) {
      const moved = group.tasks?.find((task) => task.threadId === threadId)?.conversationMove;
      const routing = moved && !moved.followRoomRules ? { defaultResponder: { kind: "member" as const, botId: moved.botId } } : group;
      for (const member of roomRouteForComposer(text, members, routing, picks.ids(text)).responders) query.append("botId", member.id);
    }
    for (const { name } of skills) {
      if (names.includes(name)) links.set(name, `/api/${scope}/skills/${encodeURIComponent(name)}/preview?${query}`);
    }
  }
  return {
    skills,
    links,
    open: (name: string, href: string) => setPreview({ draftId, name, href }),
    preview: preview?.draftId === draftId ? <ComposerSkillPreview {...preview} onClose={() => setPreview(null)} /> : null,
  };
}

function ComposerSkillPreview({ name, href, onClose }: { name: string; href: string; onClose(): void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [copies, setCopies] = useState<Array<{ text: string; bots?: string[] }> | null>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    const request = new AbortController();
    api<{ copies: Array<{ text: string; bots?: string[] }> }>(href, { signal: request.signal })
      .then((body) => { if (!request.signal.aborted) setCopies(body.copies ?? []); })
      .catch(() => { if (!request.signal.aborted) setCopies([]); });
    return () => request.abort();
  }, [href]);
  return (
    <dialog ref={dialogRef} aria-labelledby={heading}
      className="m-auto max-h-[85vh] w-[min(640px,calc(100%-32px))] overflow-hidden rounded-2xl border border-hairline bg-card p-0 text-ink shadow-2xl backdrop:bg-ink/40"
      onCancel={(event) => { event.preventDefault(); onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
      <div className="flex max-h-[85vh] flex-col p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id={heading} className="break-all text-base font-semibold">{name}/SKILL.md</h2>
          <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-sm text-ink-secondary hover:bg-control">{t("common.close")}</button>
        </div>
        {copies === null ? <p className="mt-3 text-sm text-ink-secondary" role="status">{t("skills.loading")}</p>
          : copies.length === 0 ? <p className="mt-3 text-sm text-danger" role="alert">{t("skills.error.load")}</p>
          : <div className="mt-3 min-h-0 space-y-3 overflow-auto" tabIndex={0}>
            {copies.map((copy, index) => <section key={index}>
              {copies.length > 1 && <h3 className="mb-1 text-sm font-semibold">{copy.bots?.join(", ")}</h3>}
              <pre className="rounded-xl bg-inset p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{copy.text}</pre>
            </section>)}
          </div>}
      </div>
    </dialog>
  );
}
