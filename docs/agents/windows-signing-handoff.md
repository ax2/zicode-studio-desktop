# Windows signing trial

Run this opt-in trial on a disposable Windows candidate runner with an approved signing service and its public DER certificate SHA-256. The same pin is supplied independently to the pre-package check, installation acceptance and final check. The checks produce test-only evidence. The standard unsigned pipeline uses its existing configuration.

ZiCode pins Tauri CLI 2.11.2. Its Windows bundler patches the main executable for the package type, calls the signer, includes the signed bytes in NSIS, then restores the original executable in the target directory. The pre-package record belongs inside the main executable's signing callback after successful signing and before control returns to the bundler. Identify that callback by the exact configured main executable path, since Tauri can call the signer for other artifacts. [Tauri 2.11.2 bundling order](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.2/crates/tauri-bundler/src/bundle.rs#L113-L189)

```powershell
& scripts/test-windows-signing-handoff.ps1 `
  -ApplicationPath $SignedPackageInput -PublisherCertificateSha256 $ApprovedPin |
  Set-Content -LiteralPath $BeforePackagingReceipt
```

Tauri signs the final NSIS after producing it. Take the final installer from that run and save the receipt from the actual isolated installation. The installer and the installed executable are each checked independently before they run. [Tauri 2.11.2 NSIS signing](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.2/crates/tauri-bundler/src/bundle/windows/nsis/mod.rs#L612-L648)

```powershell
& scripts/verify-windows-installer-runtime.ps1 `
  -Installer $SignedNsis -Version $CandidateVersion -Receipt $InstallationReceipt `
  -PublisherCertificateSha256 $ApprovedPin

& scripts/test-windows-signing-handoff.ps1 `
  -InstallerPath $SignedNsis -PublisherCertificateSha256 $ApprovedPin `
  -BeforePackagingReceiptPath $BeforePackagingReceipt `
  -InstallationReceiptPath $InstallationReceipt
```

The final check independently verifies the NSIS again, matches it to the installation receipt and checks that the installed and launched executable has the exact signed SHA-256 captured inside the signing callback. The two receipts must come from that same trusted trial. Public signed examples can exercise the validation logic. A signed Studio candidate, its approved signer and its real installation are required for the #780 packaging acceptance.
