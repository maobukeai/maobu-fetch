import { useState } from "react";
import { Check, Copy, Download, ExternalLink, Share2, X } from "lucide-react";
import { call, copyToClipboard, message, type PreviewInfo } from "../bridge";
import { useMobileLocale } from "../locale";
import { useMediaText } from "../media-text";
import { bytes } from "../model";
import { taskFileArgs, type TaskMediaFile } from "../task-media-file";
import { formatAspectRatio } from "../../../src/components/viewer/image-viewer-model";
import { formatSourceHost } from "./viewer-gestures";
import type { ViewerItem } from "./local-images";

export type ImageFileInfo = { ext: string; mime: string; size_bytes: number; modified_ms: number };

interface ViewerInfoDialogProps {
  current: ViewerItem;
  download?: TaskMediaFile;
  dims: { w: number; h: number };
  renderedScale: number;
  rotation?: number;
  flippedH?: boolean;
  flippedV?: boolean;
  activeInfo?: PreviewInfo;
  fileInfo?: ImageFileInfo;
  sizeLabel: string;
  hash: string;
  actionBusy: boolean;
  onClose: () => void;
  onFileAction: (name: "image_copy" | "share_file") => void;
  onFeedback: (feedback: { text: string; error: boolean }) => void;
  onOpenExternal?: (task: TaskMediaFile) => void;
  onExport?: (task: TaskMediaFile) => void;
  onInspectTask?: (task: TaskMediaFile) => void;
}

export function ViewerInfoDialog({
  current,
  download,
  dims,
  renderedScale,
  rotation = 0,
  flippedH = false,
  flippedV = false,
  activeInfo,
  fileInfo,
  sizeLabel,
  hash,
  actionBusy,
  onClose,
  onFileAction,
  onFeedback,
  onOpenExternal,
  onExport,
  onInspectTask,
}: ViewerInfoDialogProps) {
  const viewText = useMediaText();
  const locale = useMobileLocale();
  const [copiedHash, setCopiedHash] = useState(false);
  const formatText = fileInfo?.ext?.toUpperCase()
    || activeInfo?.mime?.replace(/^image\//i, "").toUpperCase()
    || viewText("viewer.unknown");
  const resolvedSize = fileInfo?.size_bytes != null ? bytes(fileInfo.size_bytes) : sizeLabel;
  const transformParts: string[] = [];
  if (rotation !== 0) transformParts.push(viewText("viewer.rotatedDeg", { deg: rotation }));
  if (flippedH) transformParts.push(viewText("viewer.flip"));
  if (flippedV) transformParts.push(viewText("viewer.flipVertical"));
  const transformSummary = transformParts.join(" · ");

  return (
    <div className="mvInfoMask" role="dialog" aria-label={viewText("viewer.details")} onClick={onClose}>
      <div className="mvInfoDrawer" onClick={event => event.stopPropagation()}>
        <div className="mvInfoHead">
          <strong>{viewText("viewer.info")}</strong>
          <button type="button" className="mvBtn" aria-label={viewText("viewer.closeInfo")} onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="mvInfoBody">
          <div className="mvKpiStrip">
            <div className="mvKpiCard">
              <small>{viewText("viewer.resolution")}</small>
              <strong>{dims.w > 0 ? `${dims.w}×${dims.h}` : viewText("viewer.unknown")}</strong>
            </div>
            <div className="mvKpiCard">
              <small>{viewText("viewer.imageFormat")}</small>
              <strong>{formatText}</strong>
            </div>
            <div className="mvKpiCard">
              <small>{viewText("viewer.fileSize")}</small>
              <strong>{resolvedSize}</strong>
            </div>
          </div>

          <dl className="mvFacts">
            <div><dt>{viewText("viewer.fileName")}</dt><dd>{current.file_name}</dd></div>
            <div>
              <dt>{viewText("viewer.resolution")}</dt>
              <dd>{dims.w > 0 ? viewText("viewer.dimensions", { width: dims.w, height: dims.h, ratio: formatAspectRatio(dims.w, dims.h) }) : viewText("viewer.unknown")}</dd>
            </div>
            {dims.w > 0 && <div><dt>{viewText("viewer.zoomRatio")}</dt><dd>{Math.round(renderedScale * 100)}%</dd></div>}
            {transformSummary && <div><dt>{viewText("viewer.viewTransform")}</dt><dd>{transformSummary}</dd></div>}
            <div><dt>{viewText("viewer.imageFormat")}</dt><dd>{fileInfo?.ext?.toUpperCase() || activeInfo?.mime || viewText("viewer.unknown")}</dd></div>
            <div><dt>{viewText("viewer.fileSize")}</dt><dd>{resolvedSize}</dd></div>
            {!!fileInfo?.modified_ms && <div><dt>{viewText("viewer.modified")}</dt><dd>{new Date(fileInfo.modified_ms).toLocaleString(locale)}</dd></div>}
            <div><dt>{viewText("viewer.source")}</dt><dd>{download ? formatSourceHost(download.url, viewText) : viewText("viewer.localImage")}</dd></div>
            {download && <div><dt>{viewText("viewer.completed")}</dt><dd>{new Date(download.completed_at || download.created_at).toLocaleString(locale)}</dd></div>}
            {hash && (
              <div>
                <dt>SHA-256</dt>
                <dd className="mvHash">
                  <span>{hash}</span>
                  <button
                    type="button"
                    className={`mvBtn${copiedHash ? " isCopied" : ""}`}
                    aria-label={viewText("viewer.copyHash")}
                    onClick={() => void copyToClipboard("SHA-256", hash)
                      .then(() => {
                        setCopiedHash(true);
                        window.setTimeout(() => setCopiedHash(false), 1800);
                        onFeedback({ text: viewText("viewer.copiedHash"), error: false });
                      })
                      .catch(e => onFeedback({ text: message(e), error: true }))}
                  >
                    {copiedHash ? <Check size={13} /> : <Copy size={13} />}{viewText("viewer.copy")}
                  </button>
                </dd>
              </div>
            )}
          </dl>

          {download && (
            <div className="mvFileActions">
              <div className="mvActionGrid">
                <button type="button" className="mvBtn" disabled={actionBusy} onClick={() => onFileAction("image_copy")}>
                  <Copy size={15} />{viewText("viewer.copyImage")}
                </button>
                <button type="button" className="mvBtn" disabled={actionBusy} onClick={() => onFileAction("share_file")}>
                  <Share2 size={15} />{viewText("viewer.share")}
                </button>
                {onOpenExternal && (
                  <button type="button" className="mvBtn" onClick={() => onOpenExternal(download)}>
                    <ExternalLink size={15} />{viewText("viewer.openExternal")}
                  </button>
                )}
                {onInspectTask && (
                  <button type="button" className="mvBtn" onClick={() => { onClose(); onInspectTask(download); }}>
                    {viewText("viewer.viewTask")}
                  </button>
                )}
              </div>
              {onExport && (
                <button type="button" className="primary mvSavePrimary" onClick={() => onExport(download)}>
                  <Download size={15} />{viewText("viewer.save")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function fetchViewerFileInfo(download: TaskMediaFile): Promise<ImageFileInfo> {
  return call<ImageFileInfo>("image_file_info", taskFileArgs(download));
}
