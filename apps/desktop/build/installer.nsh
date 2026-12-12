; M12: Halfdesk's browser extension pairs with the app through a native messaging host (io.halfdesk.browser). The
; installer registers it for this user under Chrome's key and Edge's, pointing at the manifests and wrappers made at
; build time in resources\orchestrator\browser-host (their paths are relative to the manifest, which the browsers allow
; on Windows). Brave reads Chrome's key (it has none of its own on Windows), so that one serves Brave too. The app
; registers its own copy in the data folder at every start too.
!macro customInstall
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\io.halfdesk.browser" "" "$INSTDIR\resources\orchestrator\browser-host\io.halfdesk.browser.chrome.json"
  WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\io.halfdesk.browser" "" "$INSTDIR\resources\orchestrator\browser-host\io.halfdesk.browser.msedge.json"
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
