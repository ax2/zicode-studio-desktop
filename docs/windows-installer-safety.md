# Windows installer process safety

`src-tauri/windows/installer-safe.nsi` is based on Tauri CLI 2.11.2's
`crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi` at Git blob
`a48a46149f6d6bdc76a0bf13f53e4acdfedb310b`, licensed Apache-2.0 or MIT.
The pinned version and normalized template checksum are checked by
`scripts/check-windows-installer-safety.mjs`. When upgrading Tauri CLI, compare
the upstream template and utilities, reapply the changes, update the checksum,
and run the actual Windows installer and upgrade acceptance before shipping.

The installer checks for running instances before side effects and again before
changing installation files. It never kills them. Uninstall checks before its
Explorer hook. NSIS upgrades overlay the previous installation, like Tauri's
`/UPDATE` path, because invoking an old uninstaller could terminate a running
instance. A matching legacy MSI installation is rejected for manual migration;
its uninstaller is not invoked. These checks do not grant permission to close
any user process, and process detection is not a substitute for testing data
retention or the installer with the exact release artifact.

## File and registration checks

In both Windows channels the directory page checks for running processes
before probing the existing application and uninstaller with `OPEN_EXISTING`.
Going to the next page leaves missing directories and files absent. Only
after the legacy MSI and running-process checks in `EarlyChecks` does setup
create the destination and test a temporary write there. An unavailable
destination returns 44 before extraction.
If the uninstaller cannot be written, the installer stops before publishing
the new uninstall registration. At completion it requires readable, nonempty
application, uninstaller, HTML entry, Pi bridge, Pi and Bun files. It also
checks the registered installation path, version, binary and both uninstall
commands. NSIS requires uppercase `/S` for silent operation. Failure at this
stage returns 45. Retry the full installer in the same directory. These checks
do not roll back an interrupted installation or authenticate file contents.

Run `pwsh -NoProfile -File scripts/test-windows-install-completeness.ps1`
with the cached Tauri NSIS compiler. Supply `-NsisRoot` for a different NSIS
location. The probe compiles the production macros, uses an isolated HKCU key
and temporary fixture files, and removes them on exit. The development workflow
also locks each executable in turn and checks that the actual setup leaves
both originals, shortcuts and uninstall registration untouched.

## Running-process and legacy MSI checks

On Windows, after Tauri has installed its NSIS toolchain, run the reproducible
macro test with an unused, project-owned ASCII scratch directory:

```powershell
pwsh -NoProfile -File scripts/test-windows-installer-safety.ps1 `
  -NsisRoot <path-to-tauri-nsis> -ScratchPath <unused-test-directory>
```

The script uses a test-owned process and a unique temporary HKCU registry key.
It exercises both the running-process guard and MSI detection, but it does not
replace end-to-end tests of the built installer, legacy upgrade paths, GUI and
passive modes, or user-data preservation.
