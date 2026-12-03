import { approvalModeOptions } from "@/lib/approval-mode-options";
import { t } from "@/lib/i18n";
import type { Group } from "@/state/store";
import { useStoreDispatch } from "@/state/store-select";
import type { ApprovalMode } from "../../../shared/approval-mode";
import { Card, RadioRow } from "../bot-panel/rows";

/** The levels a room may carry: the three every engine can run. */
const ROOM_LEVELS: ReadonlyArray<ApprovalMode> = ["ask", "auto", "full"];

/** What the room shows for its level: the level's own name, or that each member keeps its own. */
export function roomApprovalLabel(mode: ApprovalMode | null | undefined): string {
  if (!mode) return t("room.panel.approval.own");
  return approvalModeOptions().find((option) => option.mode === mode)?.label ?? t("room.panel.approval.own");
}

/** The room's own approval level: every bot that answers in this topic runs at it. */
export function RoomApprovalLevel({ group }: { group: Group }) {
  const dispatch = useStoreDispatch();
  const current = group.approvalMode ?? undefined;
  const options = approvalModeOptions().filter((option) => ROOM_LEVELS.includes(option.mode));
  const choose = (mode: ApprovalMode | null) => {
    dispatch({ type: "patchGroup", groupId: group.id, patch: { approvalMode: mode } });
  };
  return (
    <Card>
      <RadioRow
        title={t("room.panel.approval.own")}
        hint={t("room.panel.approval.ownDesc")}
        checked={current === undefined}
        onClick={() => choose(null)}
        data-panel-choice="approval-own"
      />
      {options.map((option) => (
        <RadioRow
          key={option.mode}
          title={option.label}
          hint={option.description}
          checked={current === option.mode}
          onClick={() => choose(option.mode)}
          data-panel-choice={`approval-${option.mode}`}
        />
      ))}
    </Card>
  );
}
