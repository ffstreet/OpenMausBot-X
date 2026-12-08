import { useId } from "react";

import type { TemplateImportOverwrite, TemplateImportPreview } from "../../shared/share-card";
import { t } from "@/lib/i18n";

export function overwriteChoice(
  conflict: TemplateImportPreview["conflict"],
  botId: string | undefined,
): TemplateImportOverwrite | undefined {
  const target = conflict?.targets.find((bot) => bot.id === botId);
  return conflict && target ? { botId: target.id, revision: target.revision, templateHash: conflict.templateHash } : undefined;
}

export function TemplateImportConflict({ conflict, botId, onChange, disabled }: {
  conflict: NonNullable<TemplateImportPreview["conflict"]>;
  botId: string | undefined;
  onChange: (botId: string | undefined) => void;
  disabled: boolean;
}) {
  const group = useId();
  const description = useId();
  return (
    <fieldset disabled={disabled} aria-describedby={description} className="mb-4 space-y-2 rounded-lg border border-hairline p-3 text-[13px] text-ink">
      <legend className="px-1 font-medium">{t("templateImport.sameName")}</legend>
      {conflict.targets.map((bot) => (
        <label key={bot.id} className="flex items-start gap-2">
          <input type="radio" name={group} checked={botId === bot.id} onChange={() => onChange(bot.id)} className="mt-0.5 accent-accent" />
          <span dir="auto">{t("templateImport.overwriteBot", { name: bot.name })}{conflict.targets.length > 1 && (
            <span className="text-ink-secondary"> · {bot.title ? `${bot.title} · ` : ""}{bot.id.slice(0, 8)}</span>
          )}</span>
        </label>
      ))}
      <label className="flex items-start gap-2">
        <input type="radio" name={group} checked={botId === undefined} onChange={() => onChange(undefined)} className="mt-0.5 accent-accent" />
        <span>{t("templateImport.createBot")}</span>
      </label>
      <p id={description} className="text-ink-secondary">{t("templateImport.overwriteExplanation")}</p>
    </fieldset>
  );
}
