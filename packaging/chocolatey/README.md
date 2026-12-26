# Halfdesk on Chocolatey

The source of the [`halfdesk`](https://community.chocolatey.org/packages/halfdesk) package. It downloads the signed
Windows installer from this repository's GitHub releases, checks its sha256 and runs it silently.

- `halfdesk.nuspec`: the package page's text and links.
- `tools/chocolateyInstall.ps1` and `tools/chocolateyUninstall.ps1`: what `choco install`, `upgrade` and `uninstall` run.
- `update.ps1`: points the package at another release.
- `test.ps1`: the tests, run by `.github/workflows/chocolatey.yml` on every push that changes this folder. It installs
  and removes Halfdesk, so it refuses to run outside GitHub Actions.

## For each new Halfdesk release

Do this once the release is on Stable and marked Latest on GitHub, from this folder in PowerShell:

1. `.\update.ps1` downloads the latest installer, checks its signature, and writes the version and sha256.
2. Commit and push the two changed files. Wait for the "Chocolatey package" workflow to pass.
3. `choco pack`
4. `choco push halfdesk.<version>.nupkg --source https://push.chocolatey.org/`

The first push from a computer needs the API key from your Chocolatey account page:
`choco apikey add --source https://push.chocolatey.org/ --key <key>`

While the first version is still in moderation, Chocolatey refuses a newer one. If a reviewer asks for a change, fix it
and push the same version again.

## How it behaves

- **One user.** The installer is per-user, and `choco` usually runs as administrator. For someone who is an
  administrator themselves, that is still their own profile. If a standard user elevates with another person's account,
  the install script stops, because Halfdesk would land in that person's profile. It stops
  under the SYSTEM account too, which scheduled `choco upgrade all` jobs often use.
- **Self-updating.** Halfdesk updates itself, so it can be newer than the package. The install script then keeps the
  installed version, unless `--force` is used.
- **Uninstall** waits for the uninstaller's second process, and leaves the user's suites and settings in place.

Keep web addresses other than the installer's out of the scripts. Chocolatey's scanner counts every one as a download, and
holds the package for a manual check when it finds fewer files than addresses.

## The 200 MB limit

Chocolatey's scanner sends the installer to VirusTotal, which takes files up to 200 MB. A version with a bigger
installer can only be listed as "Exempted", with a warning on its page, never "Approved". The 0.1.6 installer is 179 MB.
`update.ps1` warns when a release goes over.
