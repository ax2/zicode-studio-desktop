; Keep both default and user-selected installation directories separate.
!macro NSIS_HOOK_PREINSTALL
  !if "${MAINBINARYNAME}" == "zicode-studio-dev"
    IfFileExists "$INSTDIR\zicode-studio-desktop.exe" channel_conflict channel_ok
  !else
    IfFileExists "$INSTDIR\zicode-studio-dev.exe" channel_conflict channel_ok
  !endif
  channel_conflict:
    IfSilent +2
    MessageBox MB_ICONSTOP "Choose a different folder. This one contains another ZiCode Studio channel."
    SetErrorLevel 43
    Quit
  channel_ok:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; WebView2 is shared by Windows applications. Install the pinned offline
  ; runtime only when neither a machine-wide nor per-user runtime is present.
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" 0 webview2_done
  ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" 0 webview2_done

  IfFileExists "$INSTDIR\webview2\MicrosoftEdgeWebView2RuntimeInstallerX64.exe" 0 webview2_missing
  DetailPrint "Installing Microsoft Edge WebView2 Runtime..."
  ExecWait '"$INSTDIR\webview2\MicrosoftEdgeWebView2RuntimeInstallerX64.exe" /silent /install' $0
  StrCmp $0 "0" webview2_done
  MessageBox MB_ICONSTOP "Microsoft Edge WebView2 Runtime installation failed with exit code $0."
  Abort

  webview2_missing:
    MessageBox MB_ICONSTOP "The bundled Microsoft Edge WebView2 Runtime installer is missing."
    Abort

  webview2_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !if "${MAINBINARYNAME}" == "zicode-studio-desktop"
  ; Only remove HKCU integration entries owned by this exact installation path.
  ; A newer Studio install at another path must keep its registrations.
  IfFileExists "$INSTDIR\zicode-studio-desktop.exe" 0 explorer_cleanup_done
  ExecWait '"$INSTDIR\zicode-studio-desktop.exe" --remove-explorer-menu-current' $0
  StrCmp $0 "0" explorer_cleanup_done
  DetailPrint "ZiCode Studio Windows file integration cleanup was skipped or failed (code $0)."
  explorer_cleanup_done:
  !endif
!macroend

; Never terminate another process. Check again immediately before file changes.
!macro ZiCodeRequireStopped executableName productName
  Push $R0
  Push $R1
  nsis_tauri_utils::FindProcess "${executableName}"
  Pop $R0
  ; The pinned plugin returns 1 only when no process matches; fail closed otherwise.
  ${If} $R0 != 1
    nsis_tauri_utils::StrReplace "$(appRunning)" "{{product_name}}" "${productName}"
    Pop $R1
    ${IfNot} ${Silent}
      ${If} $PassiveMode != 1
        MessageBox MB_ICONEXCLAMATION "$R1"
      ${EndIf}
    ${EndIf}
    SetErrorLevel 42
    Quit
  ${EndIf}
  Pop $R1
  Pop $R0
!macroend

; The legacy MSI uninstaller is external code and may kill a running Studio.
; Refuse automatic migration without running that uninstaller.
!ifndef ZICODE_MSI_HIVE
  !define ZICODE_MSI_HIVE HKLM
!endif
!ifndef ZICODE_MSI_UNINSTALL_KEY
  !define ZICODE_MSI_UNINSTALL_KEY "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"
!endif
!macro ZiCodeRejectLegacyMsi
  Push $0
  Push $1
  Push $R0
  Push $R1
  StrCpy $0 0
  ${Do}
    EnumRegKey $1 ${ZICODE_MSI_HIVE} "${ZICODE_MSI_UNINSTALL_KEY}" $0
    ${If} $1 == ""
      ${ExitDo}
    ${EndIf}
    IntOp $0 $0 + 1
    ReadRegStr $R0 ${ZICODE_MSI_HIVE} "${ZICODE_MSI_UNINSTALL_KEY}\$1" "DisplayName"
    ReadRegStr $R1 ${ZICODE_MSI_HIVE} "${ZICODE_MSI_UNINSTALL_KEY}\$1" "Publisher"
    ${If} "$R0$R1" == "${PRODUCTNAME}${MANUFACTURER}"
      ReadRegStr $R0 ${ZICODE_MSI_HIVE} "${ZICODE_MSI_UNINSTALL_KEY}\$1" "UninstallString"
      ${StrCase} $R1 $R0 "L"
      ${StrLoc} $R0 $R1 "msiexec" ">"
      ${If} $R0 != ""
        ${IfNot} ${Silent}
          ${If} $PassiveMode != 1
            MessageBox MB_ICONEXCLAMATION "A previous MSI installation requires manual migration. Setup has not changed your files."
          ${EndIf}
        ${EndIf}
        SetErrorLevel 43
        Quit
      ${EndIf}
    ${EndIf}
  ${Loop}
  Pop $R1
  Pop $R0
  Pop $1
  Pop $0
!macroend

; Only the Dev template expands these hooks. The daily installer and its
; uninstaller never read or change the Dev profile preference.
!macro ZiCodeDevFunctions
LangString DevDataTitle 1033 "Studio Dev data"
LangString DevDataTitle 2052 "开发版资料"
LangString DevDataSubtitle 1033 "Choose which data to use. The two applications stay separately installed."
LangString DevDataSubtitle 2052 "选择资料来源。两个版本的程序仍然独立安装、分别更新。"
LangString DevSeparate 1033 "Keep separate data for Studio Dev (recommended)"
LangString DevSeparate 2052 "使用开发版独立资料（推荐）"
LangString DevSeparateHelp 1033 "Keep chats, model settings and credentials separate. Neither profile will be copied or removed."
LangString DevSeparateHelp 2052 "使用单独的对话、模型配置和凭据。切换时两套资料都保留，不复制或删除。"
LangString DevShare 1033 "Share data with Studio Desktop"
LangString DevShare 2052 "与日常版共用资料和配置"
LangString DevShareHelp 1033 "Both apps will use the same chats, settings and model credentials. Changes and deletions affect both versions. Back up important data first and fully quit one before opening the other."
LangString DevShareHelp 2052 "直接使用日常版的对话、配置和模型凭据。修改或删除会影响两个版本。建议先备份，使用时请完全退出另一版本（含托盘）。"
LangString DevHint 1033 "Change this later in Settings > Software updates."
LangString DevHint 2052 "之后可在「设置 → 软件更新」切换，下次启动生效。"
LangString DevConflict 1033 "This folder contains Studio Desktop. Select a separate folder for Studio Dev."
LangString DevConflict 2052 "此目录已有日常版。请为开发版选择单独的程序目录。"
LangString DevCannotWrite 1033 "Setup cannot write to $INSTDIR. Close Studio Dev, or choose a folder you can write to. Daily data is unchanged."
LangString DevCannotWrite 2052 "无法写入 $INSTDIR。请完全退出开发版，或选择有写入权限的其他目录。日常版资料未改动。"
LangString DevIncomplete 1033 "Studio Dev files or uninstall information could not be verified at $INSTDIR. Close Studio Dev and run Setup again."
LangString DevIncomplete 2052 "无法确认 $INSTDIR 中的开发版程序或卸载信息。请关闭开发版后重新运行安装程序。"
LangString DevPreferenceError 1033 "Studio Dev is installed. The data choice could not be saved. Check Settings > Software updates before use."
LangString DevPreferenceError 2052 "开发版已安装，但未能保存资料选择。使用前请在「设置 → 软件更新」中核对。"

Function DevCheckFolder
  StrCpy $DevError ""
  IfFileExists "$INSTDIR\zicode-studio-desktop.exe" dev_conflict
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors dev_write_denied
  ; Check the chosen folder itself (including a missing parent) before extraction.
  GetTempFileName $R9 "$INSTDIR"
  IfErrors dev_write_denied
  Delete "$R9"
  IfErrors dev_write_denied
  ; Opening in append mode does not truncate an existing executable. Report
  ; sharing violations and read-only files while the user can still go back.
  IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 dev_folder_ready
  FileOpen $R9 "$INSTDIR\${MAINBINARYNAME}.exe" a
  IfErrors dev_write_denied
  FileClose $R9
  dev_folder_ready:
  Return
  dev_conflict:
    StrCpy $DevError "$(DevConflict)"
    Return
  dev_write_denied:
    StrCpy $DevError "$(DevCannotWrite)"
FunctionEnd

Function DevDirectoryLeave
  Call DevCheckFolder
  ${If} $DevError != ""
    MessageBox MB_ICONSTOP "$DevError"
    Abort
  ${EndIf}
FunctionEnd

Function DevSourcePage
  ; Unattended installs and updates keep the user's preference unchanged.
  ReadEnvStr $0 "ZICODE_STUDIO_DEV_HOME"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
  ${OrIf} $0 != ""
    Abort
  ${EndIf}
  ${If} $DevNext == ""
    StrCpy $DevOriginal "separate"
    IfFileExists "${DEV_SOURCE}" 0 dev_read_done
    StrCpy $DevOriginal "unknown"
    ClearErrors
    FileOpen $1 "${DEV_SOURCE}" r
    IfErrors dev_read_done
    FileRead $1 $DevOriginal
    FileClose $1
    dev_read_done:
    StrCpy $DevNext $DevOriginal
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(DevDataTitle)" "$(DevDataSubtitle)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateRadioButton} 0 0 100% 16u "$(DevSeparate)"
  Pop $DevSeparateOption
  ${NSD_CreateLabel} 12u 18u 94% 28u "$(DevSeparateHelp)"
  Pop $0
  ${NSD_CreateRadioButton} 0 50u 100% 16u "$(DevShare)"
  Pop $DevDaily
  ${NSD_CreateLabel} 12u 68u 94% 46u "$(DevShareHelp)"
  Pop $0
  ${NSD_CreateLabel} 0 119u 100% 18u "$(DevHint)"
  Pop $0
  ${If} $DevNext == "daily"
    ${NSD_Check} $DevDaily
  ${Else}
    ${NSD_Check} $DevSeparateOption
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function DevSourceLeave
  ${NSD_GetState} $DevDaily $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $DevNext "daily"
  ${Else}
    StrCpy $DevNext "separate"
  ${EndIf}
FunctionEnd

Function DevSaveChoice
  ${If} $DevNext == ""
  ${OrIf} $DevNext == $DevOriginal
    Return
  ${EndIf}
  ${If} $DevNext != "daily"
  ${AndIf} $DevNext != "separate"
    Return
  ${EndIf}
  ; The desktop reads exactly one of two ASCII literals. Never copy account files.
  ClearErrors
  CreateDirectory "${DEV_FOLDER}"
  IfErrors dev_save_failed
  GetTempFileName $0 "${DEV_FOLDER}"
  IfErrors dev_save_failed
  FileOpen $1 "$0" w
  IfErrors dev_cleanup
  FileWrite $1 "$DevNext"
  FileClose $1
  IfErrors dev_cleanup
  System::Call 'kernel32::MoveFileExW(w r0, w "${DEV_SOURCE}", i 9)i.r1'
  StrCmp $1 1 dev_saved
  dev_cleanup:
    Delete "$0"
  dev_save_failed:
    MessageBox MB_ICONEXCLAMATION "$(DevPreferenceError)"
    SetErrorLevel 46
    Quit
  dev_saved:
FunctionEnd
!macroend

!macro ZiCodeDevPreflight
  Call DevCheckFolder
  ${If} $DevError != ""
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      MessageBox MB_ICONSTOP "$DevError"
    ${EndIf}
    ${If} $DevError == "$(DevConflict)"
      SetErrorLevel 43
    ${Else}
      SetErrorLevel 44
    ${EndIf}
    Quit
  ${EndIf}
!macroend

!macro ZiCodeDevVerifyInstall
  ; NSIS can otherwise return success after a failed registry write.
  IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 dev_incomplete
  IfFileExists "$INSTDIR\uninstall.exe" 0 dev_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  StrCmp $0 '$\"$INSTDIR$\"' 0 dev_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  StrCmp $0 "${VERSION}" 0 dev_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  StrCmp $0 '$\"$INSTDIR\uninstall.exe$\"' 0 dev_incomplete
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $0 "$INSTDIR" 0 dev_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "MainBinaryName"
  StrCmp $0 "${MAINBINARYNAME}.exe" 0 dev_incomplete
  ${If} $NoShortcutMode != 1
  ${AndIf} $UpdateMode != 1
    !if "${STARTMENUFOLDER}" == ""
      IfFileExists "$SMPROGRAMS\${PRODUCTNAME}.lnk" 0 dev_incomplete
    !endif
  ${EndIf}
  Call DevSaveChoice
  Goto dev_complete
  dev_incomplete:
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      MessageBox MB_ICONSTOP "$(DevIncomplete)"
    ${EndIf}
    SetErrorLevel 45
    Quit
  dev_complete:
!macroend
