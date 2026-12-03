import type { PikPakShareInfo } from "../../services/pikpak";
import { CloudSharePicker } from "./CloudSharePicker";

export function PikPakPicker({
  shareInfo,
  selectedIds,
  onChange,
  onVerifyPassCode,
  initialPassCode,
  verifyingPassCode,
  passCodeError,
}: {
  shareInfo: PikPakShareInfo;
  selectedIds: Set<string>;
  onChange: (next: Set<string>) => void;
  onVerifyPassCode?: (passCode: string) => void;
  initialPassCode?: string;
  verifyingPassCode?: boolean;
  passCodeError?: string;
}) {
  return (
    <CloudSharePicker
      platform="pikpak"
      platformDisplayName="PikPak"
      themeColor="#6366f1"
      shareInfo={{
        title: shareInfo.title,
        files: shareInfo.files.map((f) => ({
          id: f.id,
          name: f.name,
          kind: f.kind,
          size: f.size,
          path: f.path,
          extension: f.file_extension,
          mimeType: f.mime_type,
        })),
        fileCount: shareInfo.fileCount,
        folderCount: shareInfo.folderCount,
        totalSize: shareInfo.totalSize,
        passCodeRequired: shareInfo.passCodeRequired,
      }}
      selectedIds={selectedIds}
      onChange={onChange}
      onVerifyPassCode={onVerifyPassCode}
      initialPassCode={initialPassCode}
      verifyingPassCode={verifyingPassCode}
      passCodeError={passCodeError}
      tipText="原文件能否下载取决于 PikPak 的分享权限。"
    />
  );
}
