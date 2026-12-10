@echo off
rem Halfdesk's native messaging host for its browser extension, registered by the installer (build/installer.nsh).
rem The app's own binary runs the host script as Node. The app registers its own copy at every start.
set "ELECTRON_RUN_AS_NODE=1"
set "HALFDESK_BROWSER_KIND=chrome"
set "HALFDESK_BROWSER_IDS=doipelipniampojfeofahkabhklhbfjh"
"%~dp0..\..\Halfdesk.exe" "%~dp0..\orchestrator\halfdesk-browser-host.mjs" %*
