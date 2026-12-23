; Tauri's template registers only UninstallString, so `winget uninstall` opens the uninstaller
; window. The caller still gets its exit code early: an NSIS uninstaller continues in a copy of
; itself. `_?=` would make it wait, but then leaves uninstall.exe and the folder behind. The
; uninstaller deletes the whole key.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
!macroend
