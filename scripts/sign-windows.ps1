<#
.SYNOPSIS
  Create a local self-signed Authenticode certificate and sign a Windows .exe or .msi.
.EXAMPLE
  .\sign-windows.ps1 -TargetPath "..\src-tauri\target\release\gatita-studio-desktop.exe"
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$TargetPath,
  [string]$CertSubject = "CN=Gatita Studio Self-Signed"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $TargetPath)) {
  throw "Target binary not found: $TargetPath"
}

$cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $CertSubject } | Select-Object -First 1
if (-not $cert) {
  Write-Host "Creating self-signed code signing certificate ($CertSubject)..."
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject $CertSubject `
    -CertStoreLocation Cert:\CurrentUser\My `
    -NotAfter (Get-Date).AddYears(5)
}

Write-Host "Signing $TargetPath..."
Set-AuthenticodeSignature -FilePath $TargetPath -Certificate $cert -HashAlgorithm SHA256 | Format-List Status, StatusMessage, SignerCertificate
Write-Host "Done. To trust this self-signed cert locally, export it and import into CurrentUser\TrustedPeople or LocalMachine\Root."
