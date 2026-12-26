<#
.SYNOPSIS
  Points this package at a Halfdesk release: its version and the sha256 of its Windows installer.

.DESCRIPTION
  Downloads the installer from the GitHub release, checks that ArtKey AI signed it, and writes the version and the
  hash into halfdesk.nuspec and tools\chocolateyInstall.ps1.

.EXAMPLE
  .\update.ps1
  Uses the latest release.

.EXAMPLE
  .\update.ps1 -Version 0.1.7
#>
param(
  [string] $Version
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$releases = 'https://github.com/ArtKeyAi/halfdesk/releases'

if (-not $Version) {
  # /releases/latest redirects to .../tag/v<version>, and skips pre-releases.
  $request = [Net.WebRequest]::Create("$releases/latest")
  $request.AllowAutoRedirect = $false
  $response = $request.GetResponse()
  $Version = ($response.Headers['Location'] -split '/tag/v')[1]
  $response.Close()
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
  throw "'$Version' isn't a release version like 0.1.7."
}

$name = "Halfdesk-Setup-$Version-x64.exe"
$installer = Join-Path ([IO.Path]::GetTempPath()) $name
Write-Host "Downloading $releases/download/v$Version/$name"
Invoke-WebRequest "$releases/download/v$Version/$name" -OutFile $installer -UseBasicParsing
try {
  $signature = Get-AuthenticodeSignature -LiteralPath $installer
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=ArtKey Ai LLC,') {
    throw "$name isn't signed by ArtKey Ai LLC (signature: $($signature.Status))."
  }
  $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLower()
  # Chocolatey's scanner can't send files over 200 MB to VirusTotal, and then the version can't be approved.
  if ((Get-Item -LiteralPath $installer).Length -gt 200MB) {
    Write-Warning "$name is over 200 MB. See 'The 200 MB limit' in README.md."
  }
}
finally {
  Remove-Item -LiteralPath $installer
}

function Update-File([string] $Path, [hashtable] $Values, [bool] $Bom) {
  $file = Join-Path $PSScriptRoot $Path
  $text = [IO.File]::ReadAllText($file)
  foreach ($pattern in $Values.Keys) {
    if ([regex]::Matches($text, $pattern).Count -ne 1) {
      throw "$Path should match $pattern exactly once."
    }
    $text = [regex]::Replace($text, $pattern, $Values[$pattern])
  }
  [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $Bom))
}

Update-File 'halfdesk.nuspec' @{ '(?<=<version>)[^<]+' = $Version } $false
Update-File 'tools\chocolateyInstall.ps1' @{
  "(?<=\`$version = ')[^']+"      = $Version
  "(?<=checksum64     = ')[^']+" = $hash
} $true

Write-Host "The package is now at Halfdesk $Version (sha256 $hash)."
