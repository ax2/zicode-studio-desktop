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

!macro ZiCodeStudioFunctions
LangString StudioConflict 1033 "This folder contains the legacy standalone Dev installation. Choose the Studio Desktop folder."
LangString StudioCannotWrite 1033 "Setup cannot write to $INSTDIR. Close Studio Desktop, or choose a writable folder."
LangString StudioIncomplete 1033 "Studio Desktop files or uninstall information could not be verified at $INSTDIR. Close Studio Desktop and run Setup again."

Function StudioCheckFolder
  StrCpy $StudioError ""
  IfFileExists "$INSTDIR\zicode-studio-dev.exe" studio_conflict
  !insertmacro ZiCodeCheckExistingFile "${MAINBINARYNAME}.exe"
  !insertmacro ZiCodeCheckExistingFile "uninstall.exe"
  Return
  studio_conflict:
    StrCpy $StudioError "$(StudioConflict)"
    Return
  studio_write_denied:
    StrCpy $StudioError "$(StudioCannotWrite)"
FunctionEnd

; Only EarlyChecks may prepare a missing directory or write a temporary file.
Function StudioProbeWritableFolder
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors studio_write_denied
  GetTempFileName $R9 "$INSTDIR"
  IfErrors studio_write_denied
  Delete "$R9"
  IfErrors studio_write_denied
  Return
  studio_write_denied:
    StrCpy $StudioError "$(StudioCannotWrite)"
FunctionEnd

Function StudioDirectoryLeave
  ; Studio can start while the wizard is waiting for a directory choice.
  !insertmacro ZiCodeRequireStopped "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  Call StudioCheckFolder
  ${If} $StudioError != ""
    MessageBox MB_ICONSTOP "$StudioError"
    Abort
  ${EndIf}
FunctionEnd

!macroend

!macro ZiCodeCheckExistingFile file
  ${If} ${FileExists} "$INSTDIR\${file}"
    ; GENERIC_WRITE, FILE_SHARE_READ, OPEN_EXISTING. Never recreate a file
    ; that disappeared since the existence check, even on the directory page.
    StrCpy $R9 "$INSTDIR\${file}"
    System::Call 'kernel32::CreateFileW(w R9, i 0x40000000, i 1, p 0, i 3, i 0, p 0) p .R9'
    IntCmp $R9 -1 studio_write_denied
    System::Call 'kernel32::CloseHandle(p R9)'
  ${EndIf}
!macroend

!macro ZiCodeStudioPreflight
  Call StudioCheckFolder
  ${If} $StudioError == ""
    Call StudioProbeWritableFolder
  ${EndIf}
  ${If} $StudioError != ""
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      MessageBox MB_ICONSTOP "$StudioError"
    ${EndIf}
    ${If} $StudioError == "$(StudioConflict)"
      SetErrorLevel 43
    ${Else}
      SetErrorLevel 44
    ${EndIf}
    Quit
  ${EndIf}
!macroend

; An old uninstaller may still be present after a failed write.
!macro ZiCodeWriteUninstaller
  ClearErrors
  WriteUninstaller "$INSTDIR\uninstall.exe"
  IfErrors studio_incomplete
!macroend

; Existence alone would accept a directory or a zero-byte file.
!macro ZiCodeRequireInstalledFile file
  ClearErrors
  FileOpen $R9 "$INSTDIR\${file}" r
  IfErrors studio_incomplete
  FileReadByte $R9 $R8
  FileClose $R9
  IfErrors studio_incomplete
!macroend

!macro ZiCodeStudioVerifyInstall
  !insertmacro ZiCodeRequireInstalledFile "${MAINBINARYNAME}.exe"
  !insertmacro ZiCodeRequireInstalledFile "uninstall.exe"
  !insertmacro ZiCodeRequireInstalledFile "public\index.html"
  !insertmacro ZiCodeRequireInstalledFile "extensions\picot-bridge.mjs"
  !insertmacro ZiCodeRequireInstalledFile "pi\pi.exe"
  !insertmacro ZiCodeRequireInstalledFile "bun\bun.exe"
  ; NSIS can otherwise return success after a failed registry write.
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  StrCmp $0 '$\"$INSTDIR$\"' 0 studio_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  StrCmp $0 "${VERSION}" 0 studio_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  StrCmp $0 '$\"$INSTDIR\uninstall.exe$\"' 0 studio_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "QuietUninstallString"
  StrCmpS $0 '$\"$INSTDIR\uninstall.exe$\" /S' 0 studio_incomplete
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $0 "$INSTDIR" 0 studio_incomplete
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "MainBinaryName"
  StrCmp $0 "${MAINBINARYNAME}.exe" 0 studio_incomplete
  ${If} $NoShortcutMode != 1
  ${AndIf} $UpdateMode != 1
    !if "${STARTMENUFOLDER}" == ""
      IfFileExists "$SMPROGRAMS\${PRODUCTNAME}.lnk" 0 studio_incomplete
    !endif
  ${EndIf}
  Goto studio_complete
  studio_incomplete:
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      MessageBox MB_ICONSTOP "$(StudioIncomplete)"
    ${EndIf}
    SetErrorLevel 45
    Quit
  studio_complete:
!macroend
