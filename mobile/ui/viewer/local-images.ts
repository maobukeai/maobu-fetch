import { call, type PreviewInfo } from "../bridge";
import type { TaskMediaFile } from "../task-media-file";

export interface LocalImage {
  localImageToken: string;
  file_name: string;
  preview: PreviewInfo;
}

export type ViewerItem = TaskMediaFile | LocalImage;

export function isLocalImage(item: ViewerItem): item is LocalImage {
  return "localImageToken" in item;
}

export async function pickLocalImages(): Promise<{ images: LocalImage[]; skipped: number }> {
  const result = await call<{ items: { token: string; name: string; url: string; mime: string; size: number }[]; skipped: number } | null>("pick_local_images");
  return {
    images: (result?.items ?? []).map(({ token, name, url, mime, size }) => ({
      localImageToken: token,
      file_name: name,
      // Picker tokens live for the gallery, independently of the thumbnail cache.
      preview: { token: "", url, mime, size, kind: "image" },
    })),
    skipped: result?.skipped ?? 0,
  };
}

export function releaseLocalImages(images: readonly ViewerItem[]): Promise<unknown> {
  const tokens = images.filter(isLocalImage).map(image => image.localImageToken);
  return tokens.length ? call("release_local_images", { tokens }) : Promise.resolve();
}
