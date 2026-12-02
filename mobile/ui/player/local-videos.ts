import { call } from "../bridge";
import type { TaskMediaFile } from "../task-media-file";

export interface LocalVideo {
  id: string;
  localVideoToken: string;
  file_name: string;
  total_bytes: number;
  downloaded_bytes: number;
  destination?: never;
  fileRelative?: never;
}

export type PlayerItem = TaskMediaFile | LocalVideo;

export function isLocalVideo(item: PlayerItem): item is LocalVideo {
  return "localVideoToken" in item;
}

export async function pickLocalVideos(): Promise<{ videos: LocalVideo[]; skipped: number }> {
  const result = await call<{ items: { token: string; name: string; size: number }[]; skipped: number } | null>("pick_local_videos");
  return {
    videos: (result?.items ?? []).map(({ token, name, size }) => ({
      id: `local:${token}`, localVideoToken: token, file_name: name, total_bytes: size, downloaded_bytes: 0,
    })),
    skipped: result?.skipped ?? 0,
  };
}

export function releaseLocalVideos(tokens: Iterable<string>): Promise<unknown> {
  const selected = [...tokens];
  return selected.length ? call("release_local_videos", { tokens: selected }) : Promise.resolve();
}
