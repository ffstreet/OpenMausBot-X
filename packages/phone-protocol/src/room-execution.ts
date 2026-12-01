import type { ModelSelection, Surface } from "./wire.ts";

/** A room topic's picks. Absent fields independently follow the bot answering the current message. */
export interface RoomExecutionSettings {
  modelSelection?: ModelSelection;
  surface?: Surface;
  remoteDesktopId?: string;
}

/** Null clears an individual pick. Omitted fields leave the saved choice in place. */
export type RoomExecutionPatch = { [K in keyof RoomExecutionSettings]?: RoomExecutionSettings[K] | null } & {
  followRoomRules?: boolean;
  sharePrivateHistory?: boolean;
};
