import type { QuarkShareInfo } from "../../services/quark";
import { CloudSharePicker } from "./CloudSharePicker";

export function QuarkPicker({
  shareInfo,
  selectedIds,
  onChange,
  onVerifyPassCode,
  initialPassCode,
  verifyingPassCode,
  passCodeError,
  allowSave,
  onAllowSaveChange,
  downloading,
}: {
  shareInfo: QuarkShareInfo;
  selectedIds: Set<string>;
  onChange: (next: Set<string>) => void;
  onVerifyPassCode?: (passCode: string) => void;
  initialPassCode?: string;
  verifyingPassCode?: boolean;
  passCodeError?: string;
  allowSave: boolean;
  onAllowSaveChange: (allowed: boolean) => void;
  downloading: boolean;
}) {
  return (
    <>
      {!!shareInfo.omitted_items && <p role="status" className="muted">
        夸克未返回 {shareInfo.omitted_items} 项目录记录。请逐项选择下方文件。
      </p>}
      <CloudSharePicker
        platform="quark"
        platformDisplayName="夸克网盘"
        themeColor="#d97706"
        shareInfo={{
          title: shareInfo.title,
          files: shareInfo.files.map((f) => ({
            id: f.id,
            name: f.name,
            kind: f.kind,
            size: f.size,
            path: f.path,
            extension: f.file_extension,
            category: f.format_type,
            mimeType: f.format_type,
          })),
          fileCount: shareInfo.file_count,
          folderCount: shareInfo.folder_count,
          totalSize: shareInfo.total_size,
          passCodeRequired: shareInfo.pass_code_required,
        }}
        selectedIds={selectedIds}
        onChange={onChange}
        onVerifyPassCode={onVerifyPassCode}
        initialPassCode={initialPassCode}
        verifyingPassCode={verifyingPassCode}
        passCodeError={passCodeError}
        individualSelection={!!shareInfo.omitted_items}
        tipText="优先尝试公开下载。需要登录时，可在设置的媒体凭证管理中添加本机凭证，或打开官方分享页。"
      />
      {shareInfo.files.some(file => file.kind === "drive#file" && selectedIds.has(file.id)) && (
        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "8px 0" }}>
          <input
            type="checkbox"
            checked={allowSave}
            disabled={downloading || verifyingPassCode}
            onChange={event => onAllowSaveChange(event.target.checked)}
          />
          <span>
            直链受限时，转存所选文件后下载
            <small style={{ display: "block", color: "var(--text-secondary)" }}>
              转存会在自己的夸克网盘中创建副本。
            </small>
          </span>
        </label>
      )}
    </>
  );
}
