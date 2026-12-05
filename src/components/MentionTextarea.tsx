import { BookOpen } from "lucide-react";
import { cn } from "@/lib/cn";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type TextareaHTMLAttributes } from "react";
import { type MentionPeer } from "@/lib/mentions";
import { t } from "@/lib/i18n";
import { skillMentionRanges } from "../../shared/skill-command";
import { MentionText } from "./MentionText";

const TEXT_LAYOUT = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-feature-settings", "font-variation-settings",
  "letter-spacing", "word-spacing", "line-height", "text-indent", "tab-size", "padding-top", "padding-right", "padding-bottom", "padding-left"] as const;

export function MentionTextarea({ inputRef, peers, everyone = false, wrapperClassName, ghost, skillLinks, onOpenSkill, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  wrapperClassName?: string;
  /** Drawn over the empty field in its own text layout, in place of the placeholder. */
  ghost?: ReactNode;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  peers: readonly MentionPeer[];
  everyone?: boolean;
  skillLinks?: ReadonlyMap<string, string>;
  onOpenSkill?(name: string, href: string): void;
}) {
  const [composing, setComposing] = useState(false);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const sync = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const style = getComputedStyle(input);
    for (const layer of [mirrorRef.current, ghostRef.current]) {
      if (!layer) continue;
      for (const property of TEXT_LAYOUT) layer.style.setProperty(property, style.getPropertyValue(property));
      layer.style.width = `${input.clientWidth}px`;
    }
    const mirror = mirrorRef.current;
    if (!mirror) return;
    mirror.scrollTop = input.scrollTop;
    mirror.scrollLeft = input.scrollLeft;
  }, [inputRef]);
  const resize = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const scrollTop = input.scrollTop;
    const line = parseFloat(getComputedStyle(input).lineHeight) || 24;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, line * 6)}px`;
    input.scrollTop = scrollTop;
    sync();
  }, [inputRef, sync]);
  const ghostShown = Boolean(ghost);
  useLayoutEffect(sync, [ghostShown, sync]);
  useLayoutEffect(() => {
    let width = inputRef.current?.clientWidth;
    const observer = new ResizeObserver(() => {
      // Observe width only, so setting the measured height cannot create a resize loop.
      const nextWidth = inputRef.current?.clientWidth;
      if (nextWidth !== width) { width = nextWidth; resize(); }
      else sync();
    });
    if (inputRef.current) observer.observe(inputRef.current);
    return () => observer.disconnect();
  }, [inputRef, resize, sync]);
  const text = String(props.value ?? "");
  const inlineLinks = skillLinks?.size ? skillMentionRanges(text).flatMap(({ name, start, end }) => {
    const href = skillLinks.get(name);
    if (!href) return [];
    return [{ start: start - 1, end, node: <>
      <span aria-hidden="true" className="mention-editor-skill-prefix">/</span>
      <a href={href} title={t("skills.fullSkill", { name })} draggable={false}
        className="mention-editor-skill-link pointer-events-auto relative underline underline-offset-2"
        onClick={(event) => { event.preventDefault(); onOpenSkill?.(name, href); }}>
        <BookOpen aria-hidden="true" className="absolute end-full top-1/2 me-px size-[0.75em] -translate-y-1/2" />{name}
      </a>
    </> }];
  }) : [];
  const hasSkillLinks = inlineLinks.length > 0;
  useLayoutEffect(resize, [hasSkillLinks, props.value, props.className, resize]);
  return <div data-composing={composing || undefined} data-skill-links={hasSkillLinks || undefined} data-ghost={ghostShown ? "" : undefined} className={cn("mention-editor relative min-w-0 flex-1 self-center", wrapperClassName)}>
    {ghostShown ? <div ref={ghostRef} dir={props.dir} className="mention-editor-ghost pointer-events-none absolute inset-0 overflow-hidden">{ghost}</div> : null}
    <textarea {...props} ref={inputRef}
      onCompositionStart={(event) => { setComposing(true); props.onCompositionStart?.(event); }}
      onCompositionEnd={(event) => { setComposing(false); props.onCompositionEnd?.(event); }}
      onBlur={(event) => { setComposing(false); props.onBlur?.(event); }}
      onScroll={(event) => { sync(); props.onScroll?.(event); }} />
    <div ref={mirrorRef} dir={props.dir} aria-hidden={hasSkillLinks ? undefined : true} className={cn("mention-editor-mirror pointer-events-none absolute inset-0 overflow-hidden", hasSkillLinks && "z-[1]")}>
      <MentionText text={text} peers={peers} everyone={everyone} inlineLinks={inlineLinks} />{"\n"}
    </div>
  </div>;
}
