$ErrorActionPreference = 'Stop'

$version = '0.1.6'

if ([Environment]::OSVersion.Version.Major -lt 10) {
  throw 'Halfdesk needs Windows 10 or later.'
}

# Halfdesk installs into the profile of the account that runs this script. If a standard user elevated with another
# person's administrator account, that is the wrong profile, so stop before anything is installed.
$account = [Security.Principal.WindowsIdentity]::GetCurrent()
$session = (Get-Process -Id $PID).SessionId
[array]$signedIn = Get-WmiObject -Class Win32_Process -Filter "Name='explorer.exe' AND SessionId=$session" -ErrorAction SilentlyContinue |
  ForEach-Object { $_.GetOwnerSid().Sid }
if ($signedIn -and $signedIn -notcontains $account.User.Value) {
  throw "Halfdesk installs for one user, and choco is running as $($account.Name), not as the person signed in to Windows. Nothing was installed. Use the installer from https://halfdesk.io/download instead: it needs no administrator."
}

# Halfdesk updates itself, so it can already be at this version or a later one. Keep it, unless --force was used.
[array]$installed = Get-UninstallRegistryKey -SoftwareName 'Halfdesk [0-9]*' -WarningAction SilentlyContinue
if ($installed -and -not $env:ChocolateyForce) {
  $number, $prerelease = $installed[0].DisplayVersion -split '-', 2
  if ([version]$number -gt [version]$version -or ($number -eq $version -and -not $prerelease)) {
    Write-Host "Halfdesk $($installed[0].DisplayVersion) is already installed. Keeping it."
    return
  }
}

if (Get-Process -Name 'Halfdesk' -ErrorAction SilentlyContinue) {
  Write-Warning 'Halfdesk is running. The installer closes it. Open it again from the Start menu afterwards.'
}

$packageArgs = @{
  packageName    = $env:ChocolateyPackageName
  softwareName   = 'Halfdesk [0-9]*'
  fileType       = 'exe'
  url64bit       = "https://github.com/ArtKeyAi/halfdesk/releases/download/v$version/Halfdesk-Setup-$version-x64.exe"
  checksum64     = '0b2ed222b1b97f401a8e3d9e2e3c5b71347f9f2b449fa46b8cb7fdfba9726709'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs
