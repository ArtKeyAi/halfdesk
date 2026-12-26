<#
.SYNOPSIS
  Tests the package on a throwaway Windows machine. It installs and removes Halfdesk, so it runs only in CI
  (.github/workflows/chocolatey.yml).
#>
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('install', 'reinstall', 'upgrade', 'self-updated', 'refused', 'other-user', 'system')]
  [string] $Scenario,

  # A release older than the package, to upgrade from.
  [string] $OldVersion = '0.1.5'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $env:GITHUB_ACTIONS) {
  throw 'This installs and removes Halfdesk. Run it only in GitHub Actions.'
}

$newVersion = ([xml](Get-Content -Raw -Encoding UTF8 "$PSScriptRoot\halfdesk.nuspec")).package.metadata.version
$installDir = "$env:LOCALAPPDATA\Programs\halfdesk"
$exe = "$installDir\Halfdesk.exe"
$feed = Join-Path $env:RUNNER_TEMP 'feed'
$shots = Join-Path $env:RUNNER_TEMP 'screenshots'
New-Item -ItemType Directory -Force $feed, $shots | Out-Null

function Assert([bool] $Ok, [string] $What) {
  if (-not $Ok) { throw "FAILED: $What" }
  Write-Host "ok: $What"
}

function Invoke-Choco([string[]] $Arguments, [bool] $ShouldFail = $false) {
  Write-Host "`n> choco $Arguments"
  $output = & choco @Arguments | Tee-Object -Variable lines | Out-String
  $lines | Out-Host
  $code = $LASTEXITCODE
  if ($ShouldFail) { Assert ($code -ne 0) "choco $($Arguments[0]) fails (exit code $code)" }
  else { Assert ($code -eq 0) "choco $($Arguments[0]) succeeds" }
  $output
}

# Packs a copy of the package into the local feed, after $Change edits the copy.
function New-TestPackage([scriptblock] $Change) {
  $copy = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid())
  Copy-Item -Recurse $PSScriptRoot $copy
  if ($Change) { & $Change $copy }
  Invoke-Choco @('pack', "$copy\halfdesk.nuspec", '--output-directory', $feed) | Out-Null
}

function Get-Entry {
  Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Halfdesk [0-9]*' }
}

# The hashes of Halfdesk's settings file and of a file in its suites folder, which this puts there.
function Get-UserData {
  $suite = "$env:USERPROFILE\Halfdesk\test-suite\suite.yaml"
  if (-not (Test-Path $suite)) { New-Item -Force $suite -Value 'name: test' | Out-Null }
  (Get-FileHash "$env:APPDATA\Halfdesk\app-settings.json", $suite).Hash -join ' '
}

function Assert-Installed([string] $Version) {
  Assert ((Get-Entry).DisplayVersion -eq $Version) "Windows lists Halfdesk $Version"
  Assert ((Get-Item $exe).VersionInfo.ProductVersion -like "$Version*") "Halfdesk.exe is $Version"
  Assert ((Get-AuthenticodeSignature $exe).Status -eq 'Valid') 'Halfdesk.exe has a valid signature'
}

function Assert-Gone {
  Assert (-not (Get-Entry)) 'Windows no longer lists Halfdesk'
  Assert (-not (Test-Path $installDir)) 'the program folder is gone'
  Assert (-not (Get-Process Halfdesk -ErrorAction SilentlyContinue)) 'no Halfdesk process is left'
  foreach ($folder in 'Desktop', 'Programs') {
    Assert (-not (Test-Path "$([Environment]::GetFolderPath($folder))\Halfdesk.lnk")) "no shortcut is left ($folder)"
  }
  $run = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue
  Assert (-not $run.'app.halfdesk.desktop') 'nothing starts at sign-in'
  foreach ($browser in 'Google\Chrome', 'Microsoft\Edge') {
    Assert (-not (Test-Path "HKCU:\Software\$browser\NativeMessagingHosts\io.halfdesk.browser")) "no $browser key is left"
  }
  $listed = & choco list halfdesk --exact --limit-output
  Assert (-not $listed) 'choco no longer lists the package'
}

# Starts Halfdesk, waits for its window, and checks that it is still up 10 seconds later.
function Start-Halfdesk([string] $Shot) {
  Start-Process $exe
  $window = $null
  for ($i = 0; $i -lt 90 -and -not $window; $i++) {
    Start-Sleep -Seconds 1
    $window = Get-Process Halfdesk -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  }
  Assert ([bool]$window) 'Halfdesk opens a window'
  Start-Sleep -Seconds 10
  $window.Refresh()
  Assert (-not $window.HasExited -and $window.Responding) "Halfdesk is still running and responding ('$($window.MainWindowTitle)')"

  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [Drawing.Graphics]::FromImage($image)
  $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size)
  $image.Save("$shots\$Shot.png")
  $graphics.Dispose(); $image.Dispose()
}

function Get-NewInstaller {
  $file = Join-Path $env:RUNNER_TEMP "Halfdesk-Setup-$newVersion-x64.exe"
  Invoke-WebRequest "https://github.com/ArtKeyAi/halfdesk/releases/download/v$newVersion/Halfdesk-Setup-$newVersion-x64.exe" -OutFile $file -UseBasicParsing
  $file
}

function New-OldPackage {
  New-TestPackage { param($copy) & "$copy\update.ps1" -Version $OldVersion | Out-Host }
}

$local = @('--source', $feed, '--yes', '--no-progress')

switch ($Scenario) {
  'install' {
    New-TestPackage
    Invoke-Choco (@('install', 'halfdesk') + $local) | Out-Null
    Assert-Installed $newVersion
    foreach ($folder in 'Desktop', 'Programs') {
      Assert (Test-Path "$([Environment]::GetFolderPath($folder))\Halfdesk.lnk") "there is a shortcut ($folder)"
    }
    # Halfdesk updates itself without administrator rights, so the person's own account needs full control of the folder.
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rules = (Get-Acl $exe).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    Assert ([bool]($rules | Where-Object { $_.IdentityReference -eq $me -and $_.FileSystemRights -eq 'FullControl' })) 'the account itself has full control of Halfdesk.exe'
    Start-Halfdesk 'installed'

    $before = Get-UserData
    Invoke-Choco @('uninstall', 'halfdesk', '--yes') | Out-Null
    Assert-Gone
    Assert ((Get-UserData) -eq $before) 'the uninstall kept the settings and suites as they were'

    Invoke-Choco (@('install', 'halfdesk') + $local) | Out-Null
    Assert-Installed $newVersion
    Invoke-Choco @('uninstall', 'halfdesk', '--yes') | Out-Null
    Assert-Gone
  }

  'reinstall' {
    New-TestPackage
    Invoke-Choco (@('install', 'halfdesk') + $local) | Out-Null
    Start-Halfdesk 'before-reinstall'
    Invoke-Choco (@('install', 'halfdesk', '--force') + $local) | Out-Null
    Assert-Installed $newVersion
    Assert (-not (Get-Process Halfdesk -ErrorAction SilentlyContinue)) 'the reinstall closed the running Halfdesk'
    Start-Halfdesk 'reinstalled'
    Invoke-Choco @('uninstall', 'halfdesk', '--yes') | Out-Null
    Assert-Gone
  }

  'upgrade' {
    New-OldPackage
    New-TestPackage
    Invoke-Choco (@('install', 'halfdesk', '--version', $OldVersion) + $local) | Out-Null
    Assert-Installed $OldVersion
    Start-Halfdesk 'before-upgrade'
    $before = Get-UserData

    $output = Invoke-Choco (@('upgrade', 'halfdesk') + $local)
    Assert ($output -match 'Halfdesk is running') 'the upgrade warns that Halfdesk is running'
    Assert-Installed $newVersion
    Assert ((Get-UserData) -eq $before) 'the upgrade kept the settings and suites as they were'
    Start-Halfdesk 'after-upgrade'
    Invoke-Choco @('uninstall', 'halfdesk', '--yes') | Out-Null
    Assert-Gone
  }

  'self-updated' {
    New-OldPackage
    New-TestPackage
    Invoke-Choco (@('install', 'halfdesk', '--version', $OldVersion) + $local) | Out-Null
    # The way the app's own updater runs the new installer.
    $update = Start-Process (Get-NewInstaller) -ArgumentList '--updated', '/S' -Wait -PassThru
    Assert ($update.ExitCode -eq 0) "Halfdesk updated itself to $newVersion"
    Assert-Installed $newVersion

    $output = Invoke-Choco (@('upgrade', 'halfdesk') + $local)
    Assert ($output -match "Halfdesk $newVersion is already installed\. Keeping it\.") 'the upgrade leaves the same version alone'
    Assert ($output -notmatch 'Downloading halfdesk') 'the installer was not downloaded'
    Assert-Installed $newVersion

    $output = Invoke-Choco (@('install', 'halfdesk', '--version', $OldVersion, '--allow-downgrade') + $local)
    Assert ($output -match "Halfdesk $newVersion is already installed\. Keeping it\.") 'an older package leaves a newer Halfdesk alone'
    Assert-Installed $newVersion
    Invoke-Choco @('uninstall', 'halfdesk', '--yes') | Out-Null
    Assert-Gone
  }

  'refused' {
    New-TestPackage {
      param($copy)
      $script = "$copy\tools\chocolateyInstall.ps1"
      $text = [IO.File]::ReadAllText($script) -replace "(?<=checksum64     = ')[^']+", ('0' * 64)
      [IO.File]::WriteAllText($script, $text, (New-Object Text.UTF8Encoding $true))
    }
    $output = Invoke-Choco (@('install', 'halfdesk') + $local) -ShouldFail $true
    Assert ($output -match 'checksum') 'the error names the checksum'
    Assert-Gone

    New-TestPackage
    $output = Invoke-Choco (@('install', 'halfdesk', '--forcex86') + $local) -ShouldFail $true
    Assert ($output -match 'does not support 32 bit architecture') 'a 32-bit install is refused'
    Assert-Gone
  }

  'other-user' {
    New-TestPackage
    # The person signed in to Windows: an Explorer in this session, under this account.
    if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer.exe; Start-Sleep -Seconds 5 }
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $session = (Get-Process -Id $PID).SessionId
    $owners = Get-WmiObject Win32_Process -Filter "Name='explorer.exe' AND SessionId=$session" | ForEach-Object { $_.GetOwnerSid().Sid }
    Assert ($owners -contains $me) "Explorer runs in session $session as this account"

    # A second administrator, whose password that person typed to elevate.
    $password = ConvertTo-SecureString "$([guid]::NewGuid())Aa1!" -AsPlainText -Force
    New-LocalUser 'otheradmin' -Password $password | Out-Null
    Add-LocalGroupMember -SID 'S-1-5-32-544' -Member 'otheradmin'
    $credential = New-Object Management.Automation.PSCredential "$env:COMPUTERNAME\otheradmin", $password
    icacls $feed /grant '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    # Elevate without a prompt nobody could click here.
    Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' ConsentPromptBehaviorAdmin 0
    $log = Join-Path $env:PUBLIC 'other-user.log'
    $elevated = Join-Path $env:PUBLIC 'elevated.ps1'
    Set-Content $elevated "choco install halfdesk --source '$feed' --yes --no-progress *> '$log'; exit `$LASTEXITCODE"
    $command = "exit (Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '$elevated').ExitCode"
    $process = Start-Process powershell.exe -Credential $credential -LoadUserProfile -WorkingDirectory $env:PUBLIC -PassThru -Wait `
      -ArgumentList '-NoProfile', '-Command', $command
    $output = Get-Content -Raw $log
    $output | Out-Host
    Assert ($process.ExitCode -ne 0) 'the install fails'
    Assert ($output -match 'not as the person signed in to Windows') 'the error says why'
    Assert (-not (Test-Path "$env:SystemDrive\Users\otheradmin\AppData\Local\Programs\halfdesk")) "nothing went into the other administrator's profile"
    Assert-Gone
  }

  'system' {
    New-TestPackage
    $log = Join-Path $env:PUBLIC 'system.log'
    $script = Join-Path $env:PUBLIC 'system.ps1'
    Set-Content $script "choco install halfdesk --source '$feed' --yes --no-progress *> '$log'; exit `$LASTEXITCODE"
    $action = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -ExecutionPolicy Bypass -File $script"
    Register-ScheduledTask 'halfdesk-system' -Action $action -User 'NT AUTHORITY\SYSTEM' -RunLevel Highest | Out-Null
    Start-ScheduledTask 'halfdesk-system'
    do { Start-Sleep -Seconds 3 } while ((Get-ScheduledTask 'halfdesk-system').State -eq 'Running')
    $output = Get-Content -Raw $log
    $output | Out-Host
    Assert ((Get-ScheduledTaskInfo 'halfdesk-system').LastTaskResult -ne 0) 'the install fails'
    Assert ($output -match 'Hashes match') 'the installer was downloaded and checked first'
    Assert ($output -match 'running as the SYSTEM account') 'the error says why'
    Assert (-not (Test-Path "$env:SystemRoot\System32\config\systemprofile\AppData\Local\Programs\halfdesk")) "nothing went into SYSTEM's profile"
    Assert-Gone
  }
}
Write-Host "`nPassed: $Scenario"
