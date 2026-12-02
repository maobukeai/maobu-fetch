import type { BtFileEntry } from "./bridge";
import { createMobileMessages } from "./locale";
import en from "./locales/bt-file-progress.en.json";
import zhCN from "./locales/bt-file-progress.zh-CN.json";
import { bytes } from "./model";
import "./bt-file-progress.css";

export const { useText: useBtFileText } = createMobileMessages(zhCN, en);

export function BtFileProgress({ file }: { file: BtFileEntry }) {
  const text = useBtFileText();
  const size = bytes(file.length_bytes);
  const downloaded = file.downloaded_bytes;
  if (downloaded == null || !Number.isFinite(downloaded) || downloaded < 0 || file.length_bytes <= 0) {
    return <small>{size}</small>;
  }
  const verified = Math.min(downloaded, file.length_bytes);
  const progress = text("verified", {
    done: bytes(verified), total: size, percent: Math.floor(100 * verified / file.length_bytes),
  });

  return <>
    <small className="btFileProgressText num">{progress}</small>
    <progress className="btFileProgress" aria-label={text("progress", { file: file.path })} aria-valuetext={progress}
      value={verified} max={file.length_bytes} />
  </>;
}
