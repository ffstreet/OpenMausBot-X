export type ForkDownloadView =
  | { status: "idle"; version?: undefined; percent?: undefined }
  | { status: "downloading" | "paused" | "failed" | "saved"; version: string; percent: number };
