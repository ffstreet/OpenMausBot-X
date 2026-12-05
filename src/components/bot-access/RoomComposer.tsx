import type { ConversationMove } from "../../../shared/wire";
import type { ComponentProps } from "react";

import { useConversationMove } from "../ConversationMove";
import { t } from "@/lib/i18n";
import { Composer } from "../Composer";
import { FollowConversationSide } from "../TeamSideSwitch";
import { NewConversationInstead } from "../NewConversationInstead";

/** A room's composer, or, when this person can only view one of its bots, a line saying so: writing there makes every
 * bot in it answer. */
export function RoomComposer(props: ComponentProps<typeof Composer>) {
  const viewOnly = props.members?.find((bot) => bot.yourAccess === "view");
  const pause = props.group?.tasks?.find((task) => task.threadId === props.group?.threadId)?.conversationMove;
  if (pause?.paused) return <PausedRoomComposer group={props.group!} pause={pause} />;
  if (viewOnly) return <NewConversationInstead bot={viewOnly} room onNew={() => {}} />;
  return <Composer {...props} />;
}

function PausedRoomComposer({ group, pause }: { group: NonNullable<ComponentProps<typeof Composer>["group"]>; pause: ConversationMove }) {
  const move = useConversationMove(pause.paused === "left" ? group : undefined, true);
  return <div className="mx-auto w-full max-w-3xl px-4 py-2">
    {group.historyArchive && <FollowConversationSide group={group} />}
    {move.panel}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-card px-3 py-2 text-[13px] text-ink-secondary">
      <span>{pause.paused === "left" ? t("chat.move.left", { name: pause.botName }) : t("chat.move.deleted")}</span>
      {move.item && <button type="button" className="ui-pill" onClick={() => move.item?.onSelect?.()}>{move.item.label}</button>}
    </div>
  </div>;
}
