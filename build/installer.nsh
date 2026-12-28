; Caspian NSIS hooks (electron-builder includes build/installer.nsh automatically).
;
; Uninstall: take the bundled caspian command (resources\bin) back off the user PATH that
; src/main/cliInstall.ts added it to. Skipped during an auto-update, which reinstalls in place.
; The PowerShell is cliInstall.ts pathScript("remove") with $ doubled for NSIS; the folder is
; passed through an environment variable so no path ends up inside the command line.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    System::Call 'Kernel32::SetEnvironmentVariable(t "CASPIAN_BIN_DIR", t "$INSTDIR\resources\bin")i'
    nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = $$env:CASPIAN_BIN_DIR.TrimEnd('\'); $$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $$true); $$p = [string]$$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $$parts = @($$p -split ';' | Where-Object { $$_ -ne '' }); $$has = @($$parts | Where-Object { $$_.TrimEnd('\') -ieq $$d }).Count -gt 0; if ($$has) { $$n = (@($$parts | Where-Object { $$_.TrimEnd('\') -ine $$d })) -join ';' } else { exit 0 }; $$k.SetValue('Path', $$n, [Microsoft.Win32.RegistryValueKind]::ExpandString); [Environment]::SetEnvironmentVariable('CASPIAN_PATH_REFRESH', $$null, 'User')"`
    Pop $0
  ${endIf}
!macroend

; --- Never delete or overwrite what the installer didn't put there ---
;
; electron-builder's uninstaller (which every update runs first) does `RMDir /r $INSTDIR`. It is
; replaced below by a walk of resources\install-manifest.txt (build/afterPack.cjs): only the listed
; files go, and a folder only if that leaves it empty.
!macro customRemoveFiles
  SetOutPath $TEMP
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\install-manifest.txt" r
  ${IfNot} ${Errors}
    caspianNextLine:
      ClearErrors
      FileReadUTF16LE $0 $1
      IfErrors caspianListDone
      StrCpy $1 $1 -2 ; CR LF
      StrCmp $1 "" caspianNextLine
      StrCpy $2 $1 1 -1
      StrCmp $2 "\" 0 +3
        RMDir "$INSTDIR\$1"
        Goto caspianNextLine
      Delete "$INSTDIR\$1"
      Goto caspianNextLine
    caspianListDone:
    FileClose $0
    Delete "$INSTDIR\resources\install-manifest.txt"
    RMDir "$INSTDIR\resources"
  ${EndIf}
  Delete "$INSTDIR\uninstallerIcon.ico"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR"
!macroend

; The installer copies over same-named files, so it installs only into a folder that is new, empty,
; or already holds Caspian. Anything else gets its own subfolder.
!ifndef BUILD_UNINSTALLER
  !include LogicLib.nsh

  Function caspianSafeDir
    Push $0
    Push $1
    Push $2
    caspianCheck:
      IfFileExists "$INSTDIR\${PRODUCT_FILENAME}.exe" 0 caspianNotOurs
      IfFileExists "$INSTDIR\resources\app.asar" caspianDirDone
    caspianNotOurs:
      ; The folder's own name must be the app's, or the next page would append it unchecked.
      StrLen $0 "\${APP_FILENAME}"
      StrCpy $1 "$INSTDIR" "" -$0
      StrCmp $1 "\${APP_FILENAME}" 0 caspianSubfolder
      FindFirst $1 $2 "$INSTDIR\*.*"
    caspianEntry:
      StrCmp $2 "" caspianEmpty
      StrCmp $2 "." caspianSkip
      StrCmp $2 ".." caspianSkip
      FindClose $1
    caspianSubfolder:
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      Goto caspianCheck
    caspianSkip:
      FindNext $1 $2
      Goto caspianEntry
    caspianEmpty:
      FindClose $1
    caspianDirDone:
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function caspianDirPage
    Call caspianSafeDir
    Abort ; nothing to show
  FunctionEnd

  !macro customPageAfterChangeDir
    Page custom caspianDirPage
  !macroend

  ; Silent installs (/S /D=...) show no pages.
  !macro customInit
    ${If} ${Silent}
      Call caspianSafeDir
    ${EndIf}
  !macroend
!endif
