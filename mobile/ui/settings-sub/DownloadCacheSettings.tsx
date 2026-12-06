import { useSettingsText } from "../settings-text";
import { useState } from "react";
import { SearchCheck, Trash2 } from "lucide-react";
import { call, message } from "../bridge";
import { bytes } from "../model";

interface CacheReview {
  review?: string;
  file_count: number;
  total_bytes: number;
}

export function DownloadCacheSettings({ disabled, onNotify, onCleared, onReview }: {
  disabled: boolean;
  onNotify: (message: string) => void;
  onCleared: () => void;
  onReview?: () => void;
}) {
  const text = useSettingsText();
  const [inspection, setInspection] = useState<CacheReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const unavailable = disabled || busy;

  async function run(operation: () => Promise<void>) {
    if (unavailable) return;
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  const inspect = () => void run(async () => {
    onReview?.();
    setInspection(undefined);
    setInspection(await call<CacheReview>("download_residue_inspect"));
  });
  const clearThumbnails = () => void run(async () => {
    const result = await call<{ cleared_bytes: number }>("cache_clear");
    onNotify(text("thumbnailCleared", { size: bytes(result.cleared_bytes) }));
    onCleared();
  });
  const clear = () => void run(async () => {
    if (!inspection?.review) return;
    setInspection(undefined);
    const result = await call<{ freed_bytes: number; deleted_files_count: number }>(
      "download_residue_clear", { review: inspection.review },
    );
    onNotify(text("partsCleared", { count: result.deleted_files_count, size: bytes(result.freed_bytes) }));
    onCleared();
  });

  return <>
    <div className="tools">
      <button type="button" disabled={unavailable} onClick={clearThumbnails}><Trash2 size={13.5} aria-hidden="true" />{text("clearThumbnails")}</button>
      <button type="button" disabled={unavailable || !!inspection?.review} onClick={inspect}><SearchCheck size={13.5} aria-hidden="true" />{text("inspectCache")}</button>
    </div>
    {inspection?.review && <div className="confirmStrip cacheReview" role="group" aria-label={text("confirmResidue")}>
      <span>{text("residueFound", { count: inspection.file_count, size: bytes(inspection.total_bytes) })}</span>
      <div className="tools">
        <button type="button" disabled={unavailable} onClick={() => setInspection(undefined)}>{text("cancel")}</button>
        <button type="button" className="dangerCompact" disabled={unavailable} onClick={clear}>{text("clearParts")}</button>
      </div>
    </div>}
    {inspection && !inspection.review && <p className="mutedSmall" role="status">{text("residueEmpty")}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}
