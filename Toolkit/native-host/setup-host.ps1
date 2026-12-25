# Setup script for CToolkit GPU Telemetry Native Messaging Host
param(
    [switch]$KeepKey = $false
)

$ErrorActionPreference = 'Stop'

Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host " CToolkit Native Messaging Host Setup" -ForegroundColor Cyan
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host ""

$hostName = "com.gpu.telemetry"
$scriptDir = $PSScriptRoot
if (-not $scriptDir) { $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path }

$hostExePath = Join-Path $scriptDir "host.exe"
$jsonManifestPath = Join-Path $scriptDir "$hostName.json"
$extensionManifestPath = (Resolve-Path (Join-Path $scriptDir "..\manifest.json")).Path

if (-not (Test-Path $hostExePath)) {
    Write-Error "Native host binary not found at: $hostExePath. Download Toolkit.zip or host.exe from GitHub Releases and place host.exe in Toolkit\native-host\."
    exit 1
}

Write-Host "[0/3] Using native telemetry host: $hostExePath" -ForegroundColor Green

$nativeHostPath = $hostExePath

if (-not (Test-Path $extensionManifestPath)) {
    Write-Error "manifest.json not found at: $extensionManifestPath"
    exit 1
}

Write-Host "[1/3] Synchronizing Extension Key & Origin..." -ForegroundColor Yellow

$manifestRaw = Get-Content -Raw -Path $extensionManifestPath
$manifest = $manifestRaw | ConvertFrom-Json

$pubBase64 = $manifest.key
$needsNewKey = (-not $KeepKey) -or (-not $pubBase64) -or ($pubBase64.Length -lt 100) -or ($pubBase64 -eq "GENERATE_ON_INSTALL")

if ($needsNewKey) {
    Write-Host "  Generating fresh 2048-bit RSA key pair..." -ForegroundColor Green
    $rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider(2048)
    $p = $rsa.ExportParameters($false)

    # Standard ASN.1 SubjectPublicKeyInfo fixed header for 2048-bit RSA (33 bytes)
    $header = [byte[]]@(
        0x30, 0x82, 0x01, 0x22, 0x30, 0x0D, 0x06, 0x09, 0x2A, 0x86, 0x48, 0x86,
        0xF7, 0x0D, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x01, 0x0F, 0x00,
        0x30, 0x82, 0x01, 0x0A, 0x02, 0x82, 0x01, 0x01, 0x00
    )
    $exponentTail = [byte[]]@(0x02, 0x03, 0x01, 0x00, 0x01)

    $der = New-Object byte[] 294
    [System.Buffer]::BlockCopy($header, 0, $der, 0, 33)
    [System.Buffer]::BlockCopy($p.Modulus, 0, $der, 33, 256)
    [System.Buffer]::BlockCopy($exponentTail, 0, $der, 289, 5)
    $pubBase64 = [Convert]::ToBase64String($der)
    $manifestRaw = [System.IO.File]::ReadAllText($extensionManifestPath)
    if ($manifestRaw -match '"key"\s*:\s*"[^"]*"') {
        $manifestRaw = $manifestRaw -replace '"key"\s*:\s*"[^"]*"', ('"key": "' + $pubBase64 + '"')
    } else {
        $manifestRaw = $manifestRaw -replace '{\r?\n', ("{`n  `"key`": `"" + $pubBase64 + "`",`n")
    }
    [System.IO.File]::WriteAllText($extensionManifestPath, $manifestRaw, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "  Updated manifest.json with new local public key." -ForegroundColor Green
} else {
    Write-Host "  Using existing key from manifest.json (-KeepKey)." -ForegroundColor Gray
    $der = [Convert]::FromBase64String($pubBase64)
}

# Derive 32-character Chrome extension ID from DER public key
$sha = [System.Security.Cryptography.SHA256]::Create()
$hash = $sha.ComputeHash($der)
$chars = @()
for ($i = 0; $i -lt 16; $i++) {
    $b = $hash[$i]
    $chars += [char]([int][char]'a' + ($b -shr 4))
    $chars += [char]([int][char]'a' + ($b -band 0x0F))
}
$extensionId = -join $chars

Write-Host "  Paired Extension ID: $extensionId" -ForegroundColor Cyan

# Write native messaging host JSON manifest
$nativeManifest = [ordered]@{
    name            = $hostName
    description     = "GPU Telemetry Native Messaging Host for Unified Toolkit"
    path            = $nativeHostPath
    type            = "stdio"
    allowed_origins = @(
        "chrome-extension://$extensionId/"
    )
}

[System.IO.File]::WriteAllText($jsonManifestPath, ($nativeManifest | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  Written host manifest: $jsonManifestPath" -ForegroundColor Gray

Write-Host "[2/3] Registering Native Messaging Host in Windows Registry..." -ForegroundColor Yellow

$browserTargets = @(
    @{ Name = "Google Chrome";  Root = "HKCU:\Software\Google\Chrome";                Always = $true  },
    @{ Name = "Chromium";       Root = "HKCU:\Software\Chromium";                     Always = $true  },
    @{ Name = "Brave";          Root = "HKCU:\Software\BraveSoftware\Brave-Browser";  Always = $false },
    @{ Name = "Microsoft Edge"; Root = "HKCU:\Software\Microsoft\Edge";               Always = $false },
    @{ Name = "Vivaldi";        Root = "HKCU:\Software\Vivaldi";                      Always = $false }
)

foreach ($target in $browserTargets) {
    if (-not $target.Always -and -not (Test-Path $target.Root)) {
        continue
    }
    $regKey = "$($target.Root)\NativeMessagingHosts\$hostName"
    try {
        if (-not (Test-Path $regKey)) { New-Item -Path $regKey -Force | Out-Null }
        Set-ItemProperty -Path $regKey -Name "(Default)" -Value $jsonManifestPath
        Write-Host "  Registered for $($target.Name)." -ForegroundColor Green
    } catch {
        Write-Warning "  Failed to register $($target.Name) key: $_"
    }
}

Write-Host ""
Write-Host "[3/3] Installation Complete!" -ForegroundColor Green
Write-Host "The Native Messaging Host is active and registered." -ForegroundColor Green
Write-Host ""
