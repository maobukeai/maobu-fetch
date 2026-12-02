import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { call, type PreviewInfo } from "./bridge";
import { bytes } from "./model";
import { Sheet } from "./Sheet";
import { useComposerText } from "./composer-text";

export function MediaPreview({
  title,
  info,
  close,
  openExternal,
}: {
  title: string;
  info: PreviewInfo;
  close: () => void;
  openExternal: () => void;
}) {
  const tr = useComposerText();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    return () => {
      if (info.token) void call("preview_release", { token: info.token }).catch(() => {});
    };
  }, [info.token]);

  return <Sheet title={tr("preview.title")} close={close} closeLabel={tr("close")}>
    <div className="previewHead">
      <strong className="filename">{title}</strong>
      <small>{bytes(info.size)} · {info.mime}</small>
    </div>
    <div className="previewStage">
      {failed ? <div className="previewFallback">
        <p>{tr("preview.decode")}</p>
        <button className="primary" onClick={() => { close(); openExternal(); }}><ExternalLink />{tr("preview.openSystem")}</button>
      </div> : info.kind === "image" ? <img className="previewImage" src={info.url} alt={title} onError={() => setFailed(true)} />
        : info.kind === "video" ? <video className="previewVideo" src={info.url} controls playsInline preload="metadata" onError={() => setFailed(true)} />
        : <audio className="previewAudio" src={info.url} controls preload="metadata" onError={() => setFailed(true)} />}
    </div>
  </Sheet>;
}
