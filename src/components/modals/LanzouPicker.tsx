import type { LanzouShareInfo } from "../../types";
import { CloudSharePicker } from "./CloudSharePicker";

export function LanzouPicker({
  shareInfo,
  selectedIds,
  onChange,
  onVerifyPassCode,
  initialPassCode,
  verifyingPassCode,
  passCodeError,
}: {
  shareInfo: LanzouShareInfo;
  selectedIds: Set<string>;
  onChange: (next: Set<string>) => void;
  onVerifyPassCode?: (passCode: string) => void;
  initialPassCode?: string;
  verifyingPassCode?: boolean;
  passCodeError?: string;
}) {
  const totalSize = shareInfo.files.reduce((acc, f) => acc + (f.size || 0), 0);
  const fileCount = shareInfo.files.filter((f) => f.kind !== "folder").length;
  const folderCount = shareInfo.files.filter((f) => f.kind === "folder").length;

  return (
    <CloudSharePicker
      platform="lanzou"
      platformDisplayName="蓝奏云"
      themeColor="#0284c7"
      shareInfo={{
        title: shareInfo.title,
        files: shareInfo.files.map((f) => {
          const dotIdx = f.name.lastIndexOf(".");
          return {
            id: f.id,
            name: f.name,
            kind: f.kind === "folder" ? "drive#folder" : "drive#file",
            size: f.size,
            path: f.name,
            extension:
              dotIdx > 0 && dotIdx < f.name.length - 1
                ? f.name.slice(dotIdx + 1)
                : undefined,
            category: "file",
            mimeType: "application/octet-stream",
          };
        }),
        fileCount,
        folderCount,
        totalSize,
        passCodeRequired: shareInfo.requires_password,
      }}
      selectedIds={selectedIds}
      onChange={onChange}
      onVerifyPassCode={onVerifyPassCode}
      initialPassCode={initialPassCode}
      verifyingPassCode={verifyingPassCode}
      passCodeError={passCodeError}
      tipText="如果分享需要访问验证，请在蓝奏云官方页面确认后重试。"
    />
  );
}
