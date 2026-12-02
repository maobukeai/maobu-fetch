import { useMediaText } from "../media-text";
import type { PlayerSkipNotice } from "./player-skip-controls";

export function PlayerSkipToast({ notice, onUndo, onSkipNow, onKeepPlaying }: {
  notice: PlayerSkipNotice | null;
  onUndo: () => void;
  onSkipNow: () => void;
  onKeepPlaying: () => void;
}) {
  const viewText = useMediaText();
  const message = notice?.type === "intro" ? viewText("player.introSkipped", { seconds: notice.seconds })
    : notice?.type === "outro" ? viewText("player.playNextSoon") : "";
  return (
    <>
      <span className="mpSkipAnnouncement" role="status">{message}</span>
      {notice && (
        <div className="mpSkipToast">
          {notice.type === "intro" ? (
            <>
              <span>{message}</span>
              <button type="button" onClick={onUndo}>{viewText("player.undoIntro")}</button>
            </>
          ) : (
            <>
              <span className="mpSkipCountdown">
                <span>{viewText("player.upNext")}</span>
                <span role="timer">{viewText("player.seconds", { seconds: notice.countdown })}</span>
              </span>
              <div className="mpSkipActions">
                <button type="button" onClick={onSkipNow}>{viewText("player.skipNow")}</button>
                <button type="button" onClick={onKeepPlaying}>{viewText("player.finishOutro")}</button>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
