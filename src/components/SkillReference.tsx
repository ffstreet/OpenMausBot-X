import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { LinkHoverCard, type AnchorProps } from "./LinkHoverCard";

type SkillCopy = { path?: string; text?: string; bots?: string[] };

function useSkillCopies(href: string) {
  const [copies, setCopies] = useState<SkillCopy[] | null>(null);
  useEffect(() => {
    const request = new AbortController();
    api<{ copies: SkillCopy[] }>(href, { signal: request.signal })
      .then((body) => { if (!request.signal.aborted) setCopies(body.copies); })
      .catch(() => { if (!request.signal.aborted) setCopies([]); });
    return () => request.abort();
  }, [href]);
  return copies;
}

function CopyLocation({ copy, multiple }: { copy: SkillCopy; multiple: boolean }) {
  return <>
    {multiple && <div className="text-sm font-semibold">{copy.bots?.join(", ")}</div>}
    {copy.path && <div dir="ltr" className="break-all font-mono text-xs leading-relaxed text-ink-secondary">{copy.path}</div>}
  </>;
}

function SkillPaths({ href }: { href: string }) {
  const copies = useSkillCopies(href);
  return <div className="max-h-[50vh] w-[min(24rem,calc(100vw-1rem))] space-y-2 overflow-auto rounded-xl bg-composer p-3 text-sm text-ink shadow-lg ring-1 ring-hairline/40">
    {copies === null ? t("skills.loading") : copies.length === 0 ? t("skills.error.load")
      : copies.map((copy) => <CopyLocation key={copy.path} copy={copy} multiple={copies.length > 1} />)}
  </div>;
}

function SkillPreview({ name, href, onClose }: { name: string; href: string; onClose(): void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const copies = useSkillCopies(href);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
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
            {copies.map((copy) => <section key={copy.path ?? name}>
              <CopyLocation copy={copy} multiple={copies.length > 1} />
              <pre className="mt-1 rounded-xl bg-inset p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{copy.text}</pre>
            </section>)}
          </div>}
      </div>
    </dialog>,
    document.body,
  );
}

export function SkillReference({ name, href, className, children }: {
  name: string; href: string; className: string; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const room = href.startsWith("/api/groups/");
  const link = (hover?: AnchorProps) => (
    <a {...hover} data-skill-reference={name} href={href} title={room ? undefined : t("skills.fullSkill", { name })}
      draggable={false} className={className}
      onClick={(event) => {
        hover?.onClick(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        setOpen(true);
      }}>{children}</a>
  );
  return <>
    {room ? <LinkHoverCard href={href} preview={<SkillPaths href={href + "&paths=1"} />}>{link}</LinkHoverCard> : link()}
    {open && <SkillPreview name={name} href={href} onClose={() => setOpen(false)} />}
  </>;
}
