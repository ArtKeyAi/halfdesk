$ErrorActionPreference = 'Stop'

[array]$installed = Get-UninstallRegistryKey -SoftwareName 'Halfdesk [0-9]*' -WarningAction SilentlyContinue
if (-not $installed) {
  Write-Warning "Halfdesk isn't installed for this account, so there is nothing to uninstall."
  return
}

# UninstallString is "<folder>\Uninstall Halfdesk.exe" /currentuser
$packageArgs = @{
  packageName    = $env:ChocolateyPackageName
  fileType       = 'exe'
  file           = ($installed[0].UninstallString -split '"')[1]
  silentArgs     = '/currentuser /S'
  validExitCodes = @(0)
}

Uninstall-ChocolateyPackage @packageArgs

# The uninstaller goes on from a temporary copy after its first process ends. Its last step removes this registry key.
for ($i = 0; $i -lt 120 -and (Test-Path -LiteralPath $installed[0].PSPath); $i++) {
  Start-Sleep -Seconds 1
}
if (Test-Path -LiteralPath $installed[0].PSPath) {
  throw "Halfdesk's uninstaller didn't finish. Quit Halfdesk and try again."
}
