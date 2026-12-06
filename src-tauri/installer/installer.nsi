Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include nsDialogs.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName
Var AppStartMenuFolder
Var UiWorkerMode
Var UiProgressFile
Var UiExistingVersion
Var UiArgVal

!define /ifndef SETUPUIEXE "..\..\maobu-setup-ui.exe"
!if /FileExists "${SETUPUIEXE}"
  ReserveFile "${SETUPUIEXE}"
!endif

!macro ReportUiProgress PCT MSG
  ${If} $UiProgressFile != ""
    FileOpen $R9 "$UiProgressFile" a
    ${IfNot} ${Errors}
      FileSeek $R9 0 END
      FileWriteUTF16LE $R9 "${PCT}|${MSG}$\r$\n"
      FileClose $R9
    ${EndIf}
  ${EndIf}
!macroend

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer & Uninstaller sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
  !define MUI_UNWELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable right-aligned header images for installer and uninstaller pages
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
  !define MUI_HEADERIMAGE_RIGHT
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
  !define MUI_HEADERIMAGE_RIGHT
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image (reuse installer header branding when dedicated uninstaller image is unset)
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!else if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${HEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages, must be ordered as they appear
; 极简一键极速安装流程：移除冗余的欢迎页、许可证页和开始菜单选单页，直达目录确认与安装
; 1. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 2. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall
Function PageReinstall
  ; Uninstall previous WiX installation if exists.
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $WixMode 1
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    Goto compare_version
  wix_loop_done:

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$R0$R1" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0
  ; Reinstalling the same version
  ${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ; Downgrading
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ${Else}
    Abort
  ${EndIf}

  ; Skip showing the page if passive
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $R4
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 24u $R1
    Pop $R1

    ${NSD_CreateRadioButton} 30u 50u -30u 8u $R2
    Pop $R2
    ${NSD_OnClick} $R2 PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 8u $R3
    Pop $R3
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
    !endif
    ${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    ${If} $ReinstallPageCheck <> 2
      SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $R3 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $R2
    nsDialogs::Show
  ${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  ${NSD_GetState} $R2 $R1
  ${If} $R1 == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd
Function PageLeaveReinstall
  ${NSD_GetState} $R2 $R1

  ; If migrating from Wix, always uninstall
  ${If} $WixMode = 1
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; $R0 holds whether same(0)/upgrading(1)/downgrading(-1) version
  ; $R1 holds the radio buttons state:
  ;   1 => first choice was selected
  ;   0 => second choice was selected
  ${If} $R0 = 0 ; Same version, proceed
    ${If} $R1 = 1              ; User chose to add/reinstall
      Goto reinst_done
    ${Else}                    ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $R0 = 1 ; Upgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${ElseIf} $R0 = -1 ; Downgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    ; 检查并请求关闭正在运行的程序，防止文件锁死
    !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

    HideWindow
    ClearErrors

    ${If} $WixMode = 1
      ReadRegStr $R1 HKLM "$R6" "UninstallString"
      ExecWait '$R1' $0
    ${Else}
      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
      ; 剥离可能已有的外层双引号以安全构建带参命令
      ${WordReplace} "$R1" '"' "" "+" $R2

      ; 优先从卸载程序自身路径推导真实物理安装目录
      ${GetParent} "$R2" $4

      ; 兜底：如果无法推导或目录不存在，尝试从注册表读取
      ${If} $4 == ""
      ${OrIfNot} ${FileExists} "$4"
        ReadRegStr $4 SHCTX "${UNINSTKEY}" "InstallLocation"
        ${WordReplace} "$4" '"' "" "+" $4
      ${EndIf}

      StrCpy $R3 ""
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R3 " /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $R3 "$R3 /P" ${|} ; append /P
      ; 仅当真实目录存在且非占位符时才传递 _?= 参数（NSIS 规定 _?= 后面不得加引号）
      ${If} $4 != ""
      ${AndIf} ${FileExists} "$4"
      ${AndIfNot} "$4" == "${PLACEHOLDER_INSTALL_DIR}"
        StrCpy $R3 "$R3 _?=$4"
      ${EndIf}
      ${If} ${FileExists} "$R2"
        ExecWait '"$R2"$R3' $0
      ${Else}
        StrCpy $0 0
      ${EndIf}
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $0 2 ${|} ; ExecWait failed, set fake exit code

    ; 检查旧版程序是否仍未卸载
    ${If} $0 <> 0
    ${AndIf} $4 != ""
    ${AndIf} ${FileExists} "$4\${MAINBINARYNAME}.exe"
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixMode = 1
      ${AndIf} $0 = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $0 = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}
  reinst_done:
FunctionEnd

; 3. 方案 A（Win11 极简一键安装卡）：将目录选择与启动项合并至单屏，默认收起自定义抽屉，一键直达安装
Var ExpressDialog
Var ExpressTitleFont
Var ExpressPathLabel
Var ExpressSummaryLabel
Var ExpressToggleBtn
Var ExpressDirGroup
Var ExpressDirInput
Var ExpressBrowseBtn
Var ExpressAutoStartCb
Var ExpressDesktopCb
Var ExpressCustomOpen
Var AutoStartState
Var CreateDesktopShortcutState

Page custom PageExpressSetup PageExpressSetupLeave

Function UpdateExpressSummary
  ${NSD_SetText} $ExpressPathLabel "安装位置：$INSTDIR"
  ${If} $AutoStartState <> 0
    ${If} $CreateDesktopShortcutState <> 0
      ${NSD_SetText} $ExpressSummaryLabel "当前配置：开机自动启动 · 创建桌面快捷方式（支持覆盖升级保留任务）"
    ${Else}
      ${NSD_SetText} $ExpressSummaryLabel "当前配置：开机自动启动 · 不创建桌面快捷方式（支持覆盖升级保留任务）"
    ${EndIf}
  ${Else}
    ${If} $CreateDesktopShortcutState <> 0
      ${NSD_SetText} $ExpressSummaryLabel "当前配置：不开启自启 · 创建桌面快捷方式（支持覆盖升级保留任务）"
    ${Else}
      ${NSD_SetText} $ExpressSummaryLabel "当前配置：不开启自启 · 不创建桌面快捷方式（支持覆盖升级保留任务）"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function ApplyExpressCustomVisibility
  ${If} $ExpressCustomOpen = 1
    ${NSD_SetText} $ExpressToggleBtn "收起自定义选项 ▲"
    ShowWindow $ExpressDirGroup ${SW_SHOW}
    ShowWindow $ExpressDirInput ${SW_SHOW}
    ShowWindow $ExpressBrowseBtn ${SW_SHOW}
    ShowWindow $ExpressAutoStartCb ${SW_SHOW}
    ShowWindow $ExpressDesktopCb ${SW_SHOW}
  ${Else}
    ${NSD_SetText} $ExpressToggleBtn "自定义安装选项 ▼"
    ShowWindow $ExpressDirGroup ${SW_HIDE}
    ShowWindow $ExpressDirInput ${SW_HIDE}
    ShowWindow $ExpressBrowseBtn ${SW_HIDE}
    ShowWindow $ExpressAutoStartCb ${SW_HIDE}
    ShowWindow $ExpressDesktopCb ${SW_HIDE}
  ${EndIf}
FunctionEnd

Function OnExpressToggleCustom
  ${If} $ExpressCustomOpen = 1
    StrCpy $ExpressCustomOpen 0
  ${Else}
    StrCpy $ExpressCustomOpen 1
  ${EndIf}
  Call ApplyExpressCustomVisibility
FunctionEnd

Function OnExpressDirChanged
  ${NSD_GetText} $ExpressDirInput $INSTDIR
  Call UpdateExpressSummary
FunctionEnd

Function OnExpressBrowse
  nsDialogs::SelectFolderDialog "选择 猫步下载器 安装目录" "$INSTDIR"
  Pop $0
  ${If} $0 != "error"
  ${AndIf} $0 != ""
    StrCpy $INSTDIR "$0\${PRODUCTNAME}"
    ${NSD_SetText} $ExpressDirInput "$INSTDIR"
    Call UpdateExpressSummary
  ${EndIf}
FunctionEnd

Function OnExpressOptionsChanged
  ${NSD_GetState} $ExpressAutoStartCb $AutoStartState
  ${NSD_GetState} $ExpressDesktopCb $CreateDesktopShortcutState
  Call UpdateExpressSummary
FunctionEnd

Function PageExpressSetup
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "安装 猫步下载器 v${VERSION}" "点击下方“一键安装”即可极速部署，或按需展开自定义路径与启动项"
  nsDialogs::Create 1018
  Pop $ExpressDialog
  ${If} $ExpressDialog == error
    Abort
  ${EndIf}

  CreateFont $ExpressTitleFont "Microsoft YaHei UI" 11 700

  ${NSD_CreateLabel} 0 0 100% 15u "猫步下载器 · Maobu Fetch v${VERSION}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $ExpressTitleFont 0
  SetCtlColors $0 111827 transparent

  ${NSD_CreateLabel} 0 17u 100% 11u "本地优先 · 多线程 HTTP / BT / 浏览器接管 · 开源免费无捆绑"
  Pop $0
  SetCtlColors $0 4B5563 transparent

  ${NSD_CreateLabel} 0 33u 100% 12u "安装位置：$INSTDIR"
  Pop $ExpressPathLabel
  SetCtlColors $ExpressPathLabel 111827 transparent

  ${NSD_CreateLabel} 0 46u 100% 11u ""
  Pop $ExpressSummaryLabel
  SetCtlColors $ExpressSummaryLabel 6B7280 transparent

  ${NSD_CreateButton} 0 61u 104u 15u "自定义安装选项 ▼"
  Pop $ExpressToggleBtn
  ${NSD_OnClick} $ExpressToggleBtn OnExpressToggleCustom

  ; 自定义安装抽屉（默认收起，保持首屏极简）
  ${NSD_CreateGroupBox} 0 80u 100% 58u "自定义安装目录与选项"
  Pop $ExpressDirGroup

  ${NSD_CreateDirRequest} 8u 92u 228u 13u "$INSTDIR"
  Pop $ExpressDirInput
  ${NSD_OnChange} $ExpressDirInput OnExpressDirChanged

  ${NSD_CreateButton} 240u 91u 52u 15u "浏览..."
  Pop $ExpressBrowseBtn
  ${NSD_OnClick} $ExpressBrowseBtn OnExpressBrowse

  ${NSD_CreateCheckbox} 8u 110u 284u 11u "开机自动启动 猫步下载器（可随时在 设置 → 通用 中关闭）"
  Pop $ExpressAutoStartCb
  ${If} $AutoStartState <> 0
    ${NSD_Check} $ExpressAutoStartCb
  ${EndIf}
  ${NSD_OnClick} $ExpressAutoStartCb OnExpressOptionsChanged

  ${NSD_CreateCheckbox} 8u 123u 284u 11u "创建桌面快捷方式"
  Pop $ExpressDesktopCb
  ${If} $CreateDesktopShortcutState <> 0
    ${NSD_Check} $ExpressDesktopCb
  ${EndIf}
  ${NSD_OnClick} $ExpressDesktopCb OnExpressOptionsChanged

  Call UpdateExpressSummary
  Call ApplyExpressCustomVisibility

  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:一键安装(&I)"

  nsDialogs::Show
FunctionEnd

Function PageExpressSetupLeave
  ${NSD_GetText} $ExpressDirInput $INSTDIR
  ${If} $INSTDIR == ""
    MessageBox MB_ICONEXCLAMATION|MB_OK "请先指定有效的安装目录。"
    Abort
  ${EndIf}
  ${NSD_GetState} $ExpressAutoStartCb $AutoStartState
  ${NSD_GetState} $ExpressDesktopCb $CreateDesktopShortcutState
FunctionEnd

; 4. Installation page（安装释放中，完成后自动进入完成页）
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "安装已完成"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "猫步下载器程序文件与快捷方式已部署完成。"
!insertmacro MUI_PAGE_INSTFILES

; 5. Finish page（极速完成，默认勾选立即启动）
!define MUI_FINISHPAGE_TITLE "猫步下载器 v${VERSION} 安装完成"
!define MUI_FINISHPAGE_TEXT "猫步下载器已安装到你的电脑。$\r$\n$\r$\n所有本地配置与任务数据库均安全存储在本地目录，点击下方“完成”即可退出安装向导。"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 猫步下载器"
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. 方案 A（Win11 极简安全卸载确认页）：高 DPI 原生布局 + 数据保留安全护栏
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
Var UnConfirmDialog
Var UnTitleFont
Var UnDataHintLabel
!define /ifndef EM_SETREADONLY 0x00CF

UninstPage custom un.PageUninstallConfirm un.PageUninstallConfirmLeave

Function un.UpdateDataHint
  ${NSD_GetState} $DeleteAppDataCheckbox $DeleteAppDataCheckboxState
  ShowWindow $UnDataHintLabel ${SW_HIDE}
  ${If} $DeleteAppDataCheckboxState = 1
    SetCtlColors $UnDataHintLabel DC2626 transparent
    ${NSD_SetText} $UnDataHintLabel "注意：勾选后将同时清空本地任务记录、浏览器配对与设置（不可恢复），但绝不会删除你已下载到磁盘的文件。"
  ${Else}
    SetCtlColors $UnDataHintLabel 15803D transparent
    ${NSD_SetText} $UnDataHintLabel "安全提示：默认仅卸载程序本体并保留本地任务库与偏好配置（重装后自动恢复），且绝不会删除你已下载到磁盘的文件。"
  ${EndIf}
  ShowWindow $UnDataHintLabel ${SW_SHOW}
FunctionEnd

Function un.PageUninstallConfirm
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "卸载 猫步下载器 v${VERSION}" "确认移除程序本体与本地数据保留方式"
  nsDialogs::Create 1018
  Pop $UnConfirmDialog
  ${If} $UnConfirmDialog == error
    Abort
  ${EndIf}

  CreateFont $UnTitleFont "Microsoft YaHei UI" 11 700

  ${NSD_CreateLabel} 0 0 100% 15u "确定要卸载 猫步下载器 v${VERSION} 吗？"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $UnTitleFont 0
  SetCtlColors $0 111827 transparent

  ${NSD_CreateLabel} 0 18u 100% 12u "将从以下目录移除程序本体、桌面快捷方式、开始菜单及开机自启项："
  Pop $0
  SetCtlColors $0 4B5563 transparent

  ${NSD_CreateText} 0 32u 100% 13u "$INSTDIR"
  Pop $0
  SendMessage $0 ${EM_SETREADONLY} 1 0

  ${NSD_CreateGroupBox} 0 53u 100% 66u "本地数据与安全保护"
  Pop $0

  ${NSD_CreateCheckbox} 10u 68u 280u 12u "同时删除本地任务记录、浏览器配对与设置（%APPDATA%\app.lumaget.desktop）"
  Pop $DeleteAppDataCheckbox
  ${If} $DeleteAppDataCheckboxState = 1
    ${NSD_Check} $DeleteAppDataCheckbox
  ${EndIf}
  ${NSD_OnClick} $DeleteAppDataCheckbox un.UpdateDataHint

  ${NSD_CreateLabel} 10u 85u 280u 28u ""
  Pop $UnDataHintLabel
  Call un.UpdateDataHint

  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:卸载(&U)"

  nsDialogs::Show
FunctionEnd

Function un.PageUninstallConfirmLeave
  ${NSD_GetState} $DeleteAppDataCheckbox $DeleteAppDataCheckboxState
FunctionEnd

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

; 3. Uninstall Finish Page（静默/覆盖升级模式自动跳过）
Function un.SkipIfPassiveOrUpdate
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
FunctionEnd
!define MUI_FINISHPAGE_TITLE "已卸载 猫步下载器"
!define MUI_FINISHPAGE_TEXT "猫步下载器已从你的电脑移除。$\r$\n$\r$\n你已下载到磁盘的所有文件均保持完整；若未勾选清除本地数据，重装后任务记录与设置将自动恢复。"
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassiveOrUpdate
!insertmacro MUI_UNPAGE_FINISH

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  ; 方案 A 默认配置：开机自启 + 桌面快捷方式，自定义抽屉默认收起
  StrCpy $AutoStartState 1
  StrCpy $CreateDesktopShortcutState 1
  StrCpy $ExpressCustomOpen 0
  StrCpy $UiWorkerMode 0
  StrCpy $UiProgressFile ""

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UIWORKER" $UiArgVal
  ${IfNot} ${Errors}
    StrCpy $UiWorkerMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/PROGRESS=" $UiProgressFile
  ${If} ${Errors}
    StrCpy $UiProgressFile ""
  ${EndIf}

  ${GetOptions} $CMDLINE "/AUTOSTART=" $UiArgVal
  ${IfNot} ${Errors}
    StrCpy $AutoStartState $UiArgVal
  ${EndIf}

  ${GetOptions} $CMDLINE "/DESKTOP=" $UiArgVal
  ${IfNot} ${Errors}
    StrCpy $CreateDesktopShortcutState $UiArgVal
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; 非静默/非自动更新交互模式下，优先启动 1:1 Win11 现代方案 A 安装界面（无 WebView2 时退出码 42 自动回退纯 NSIS）
  !if /FileExists "${SETUPUIEXE}"
    ${If} $UiWorkerMode = 0
    ${AndIf} $PassiveMode = 0
    ${AndIf} $UpdateMode = 0
    ${AndIfNot} ${Silent}
      StrCpy $4 ""
      ${If} ${RunningX64}
        ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
      ${Else}
        ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
      ${EndIf}
      ${If} $4 == ""
        ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
      ${EndIf}
      ${If} $4 != ""
        ReadRegStr $UiExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
        InitPluginsDir
        File "/oname=$PLUGINSDIR\maobu-setup-ui.exe" "${SETUPUIEXE}"
        ExecWait '"$PLUGINSDIR\maobu-setup-ui.exe" --mode install --version "${VERSION}" --instdir "$INSTDIR" --autostart "$AutoStartState" --desktop "$CreateDesktopShortcutState" --worker "$EXEPATH" --existing-version "$UiExistingVersion"' $R8
        ${If} $R8 <> 42
          Quit
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
FunctionEnd


Section EarlyChecks
  ; Abort silent installer if downgrades is disabled
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
    ; If downgrading
    ${If} $R0 = -1
      System::Call 'kernel32::AttachConsole(i -1)i.r0'
      ${If} $0 <> 0
        System::Call 'kernel32::GetStdHandle(i -11)i.r0'
        System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
        FileWrite $0 "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif

SectionEnd

Section WebView2
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
SectionEnd

Section Install
  SetOutPath $INSTDIR
  !insertmacro ReportUiProgress 15 "检测并关闭正在运行的 Maobu Fetch 进程..."

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  !insertmacro ReportUiProgress 38 "释放主程序 Maobu Fetch.exe 与现代卸载界面组件..."
  ; Copy main executable
  File "${MAINBINARYSRCPATH}"
  !if /FileExists "${SETUPUIEXE}"
    File "/oname=maobu-setup-ui.exe" "${SETUPUIEXE}"
  !endif

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  !insertmacro ReportUiProgress 65 "注册文件关联与 maobu:// 协议..."
  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  !insertmacro ReportUiProgress 82 "创建快捷方式与写入系统安装信息..."
  ; Create start menu shortcut
  Call CreateOrUpdateStartMenuShortcut

  ; Create desktop shortcut if enabled on Express Setup page, or for silent/passive installers
  ${If} $CreateDesktopShortcutState <> 0
  ${OrIf} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${If} $UiWorkerMode = 0
    ${OrIf} $CreateDesktopShortcutState <> 0
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
  ${EndIf}

  !insertmacro ReportUiProgress 94 "写入开机自启配置并完成收尾..."
  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  !insertmacro ReportUiProgress 100 "安装完成，已就绪。"
  !insertmacro ReportUiProgress "DONE" "0"

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !insertmacro MUI_UNGETLANGUAGE

  StrCpy $UiWorkerMode 0
  StrCpy $UiProgressFile ""

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UIWORKER" $UiArgVal
  ${IfNot} ${Errors}
    StrCpy $UiWorkerMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/PROGRESS=" $UiProgressFile
  ${If} ${Errors}
    StrCpy $UiProgressFile ""
  ${EndIf}

  ${GetOptions} $CMDLINE "/DELETEDATA=" $UiArgVal
  ${IfNot} ${Errors}
    StrCpy $DeleteAppDataCheckboxState $UiArgVal
  ${EndIf}

  ; 非静默/非自动更新交互模式下，优先启动 1:1 Win11 现代方案 A 卸载界面
  ${If} $UiWorkerMode = 0
  ${AndIf} $PassiveMode = 0
  ${AndIf} $UpdateMode = 0
  ${AndIfNot} ${Silent}
  ${AndIf} ${FileExists} "$INSTDIR\maobu-setup-ui.exe"
    StrCpy $4 ""
    ${If} ${RunningX64}
      ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${Else}
      ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${EndIf}
    ${If} $4 == ""
      ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${EndIf}
    ${If} $4 != ""
      InitPluginsDir
      CopyFiles /SILENT "$INSTDIR\maobu-setup-ui.exe" "$PLUGINSDIR\maobu-setup-ui.exe"
      StrCpy $R7 "$INSTDIR\uninstall.exe"
      ${IfNot} ${FileExists} "$R7"
        StrCpy $R7 "$EXEPATH"
      ${EndIf}
      ExecWait '"$PLUGINSDIR\maobu-setup-ui.exe" --mode uninstall --version "${VERSION}" --instdir "$INSTDIR" --worker "$R7"' $R8
      ${If} $R8 <> 42
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Section Uninstall
  !insertmacro ReportUiProgress 15 "检测并关闭正在运行的 Maobu Fetch 进程..."

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  !insertmacro ReportUiProgress 40 "移除主程序与内置界面组件..."
  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"
  Delete "$INSTDIR\maobu-setup-ui.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  !insertmacro ReportUiProgress 68 "清理快捷方式、开机自启与注册表项..."
  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    StrCpy $AppStartMenuFolder "${PRODUCTNAME}"
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  !insertmacro ReportUiProgress 88 "执行本地数据保留/清理策略..."
  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  !insertmacro ReportUiProgress 100 "卸载完成。"
  !insertmacro ReportUiProgress "DONE" "0"

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
