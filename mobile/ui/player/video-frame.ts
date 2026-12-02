import { mediaText as viewText } from "../media-text";
import { call } from "../bridge";

type FrameResult = { saved: boolean; name?: string };

function encodePlayerFrame(media: HTMLMediaElement | null): string {
  if (!(media instanceof HTMLVideoElement) || media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
      || !media.videoWidth || !media.videoHeight) throw new Error(viewText("player.frameNotReady"));
  const scale = Math.min(1, 1920 / Math.max(media.videoWidth, media.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(media.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(media.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error(viewText("player.frameUnavailable"));
  try {
    context.drawImage(media, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png").split(",", 2)[1];
    if (!png) throw new Error();
    return png;
  } catch {
    throw new Error(viewText("player.frameRetry"));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function savePlayerFrame(media: HTMLMediaElement | null, native: boolean) {
  return native ? call<FrameResult>("native_player_save_frame")
    : call<FrameResult>("export_player_frame", { png: encodePlayerFrame(media) });
}

export async function copyPlayerFrame(media: HTMLMediaElement | null, native: boolean) {
  return native ? call<boolean>("native_player_copy_frame")
    : call<boolean>("copy_player_frame", { png: encodePlayerFrame(media) });
}
