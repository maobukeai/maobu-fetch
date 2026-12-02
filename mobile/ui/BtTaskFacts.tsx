import { Copy } from "lucide-react";
import type { DownloadTask } from "../../src/types";
import { createMobileMessages } from "./locale";
import en from "./locales/bt-task-facts.en.json";
import zhCN from "./locales/bt-task-facts.zh-CN.json";
import { bytes } from "./model";
import "./bt-task-facts.css";

const { useText } = createMobileMessages(zhCN, en);

interface Props {
  task: DownloadTask;
  onCopyHash: (label: string, hash: string, success: string) => void;
}

export function BtTaskFacts({ task, onCopyHash }: Props) {
  const text = useText();
  const runtime = task.bt_runtime;
  const hash = task.bt_meta?.info_hash;
  const liveUploaded = runtime?.uploaded_bytes;
  const savedUploaded = task.bt_meta?.uploaded_bytes;
  const uploaded = liveUploaded == null || savedUploaded == null
    ? liveUploaded ?? savedUploaded
    : Math.max(liveUploaded, savedUploaded);
  const ratio = uploaded != null && task.total_bytes > 0 ? (uploaded / task.total_bytes).toFixed(2) : "—";

  return <>
    {hash && <div className="btTaskHashRow">
      <dt>{text("infoHash")}</dt>
      <dd className="factAction">
        <span className="hash">{hash}</span>
        <button type="button" className="miniBtn" aria-label={text("copyHash")}
          onClick={() => onCopyHash(text("infoHash"), hash, text("hashCopied"))}>
          <Copy aria-hidden="true" />{text("copy")}
        </button>
      </dd>
    </div>}
    <div><dt>{text("seedingState")}</dt><dd>{text(runtime?.seeding ? "seeding" : "notSeeding")}</dd></div>
    <div><dt>{text("uploaded")}</dt><dd className="num">{uploaded == null ? "—" : bytes(uploaded)}</dd></div>
    <div><dt>{text("shareRatio")}</dt><dd className="num">{ratio}</dd></div>
  </>;
}
