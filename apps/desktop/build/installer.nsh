; halfdesk.io/add/<slug> names the download after its suite (Halfdesk-Setup-0.1.5-x64+seo-studio.exe). The installer leaves
; its own file name beside Halfdesk.exe, and the app's next start reads the suite from it, deletes it and opens that
; suite's Marketplace page (src/main/downloaded-as.ts). An update leaves none. Every name goes through as it is: the app
; decides what counts.
!macro leaveFileName FOLDER
  Push $R0
  ClearErrors
  FileOpen $R0 "${FOLDER}\downloaded-as.txt" w
  ${ifNot} ${Errors}
    FileWrite $R0 "$EXEFILE"
    FileClose $R0
  ${endIf}
  ClearErrors
  Pop $R0
!macroend

; M12: Halfdesk's browser extension pairs with the app through a native messaging host (io.halfdesk.browser). The
; installer registers it for this user under Chrome's key and Edge's, pointing at the manifests and wrappers made at
; build time in resources\orchestrator\browser-host (their paths are relative to the manifest, which the browsers allow
; on Windows). Brave reads Chrome's key (it has none of its own on Windows), so that one serves Brave too. The app
; registers its own copy in the data folder at every start too.
!macro customInstall
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\io.halfdesk.browser" "" "$INSTDIR\resources\orchestrator\browser-host\io.halfdesk.browser.chrome.json"
  WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\io.halfdesk.browser" "" "$INSTDIR\resources\orchestrator\browser-host\io.halfdesk.browser.msedge.json"

  ; An update keeps the existing shortcuts untouched, and Explorer's icon cache can then show them blank (2026-12-14).
  ; Rewriting the ones that exist points them at the new Halfdesk.exe again, and the change notice makes Explorer
  ; reload its icons. ($appExe, $newDesktopLink and $newStartMenuLink come from electron-builder's install section.)
  ${if} ${isUpdated}
    ${if} ${FileExists} "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${endIf}
    ${if} ${FileExists} "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${endIf}
    ClearErrors
  ${else}
    !insertmacro leaveFileName "$INSTDIR"
  ${endIf}
  ; SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0)
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

; Halfdesk starts with the computer by default (2026-12-04): a value named after the app id under the user's Run key,
; and its Task Manager switch under StartupApproved (src/main/login.ts). electron-builder's uninstaller leaves both, so
; Windows would still try to start a removed Halfdesk at sign-in. An update runs the old version's uninstaller too, and
; start at login must survive that, so only a real uninstall removes them. The same goes for the browser host's keys.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\io.halfdesk.browser"
    DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\io.halfdesk.browser"
  ${endIf}
!macroend
