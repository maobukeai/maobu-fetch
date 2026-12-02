[CmdletBinding()]
param(
    [switch]$Offline,
    [ValidateSet('arm64-v8a', 'x86_64', 'universal')]
    [string]$Abi = 'arm64-v8a'
)
$ErrorActionPreference = 'Stop'

$mobileRoot = $PSScriptRoot
$repository = Split-Path -Parent $mobileRoot
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$env:ANDROID_HOME = $sdk
$buildTools = Join-Path $sdk 'build-tools\35.0.0'
$keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { 'keytool.exe' }
$java = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\java.exe' } else { 'java.exe' }
$signer = Join-Path $buildTools 'apksigner.bat'
$aligner = Join-Path $buildTools 'zipalign.exe'
$version = (Get-Content -Raw -Encoding UTF8 (Join-Path $repository 'package.json') | ConvertFrom-Json).version
$delivery = Join-Path $repository 'releases_out\android'
$revision = (ConvertFrom-StringData (Get-Content -Raw (Join-Path $mobileRoot 'gradle.properties'))).androidRevision
$version = "$version.$revision"
$abiList = if ($Abi -eq 'universal') { 'arm64-v8a,x86_64' } else { $Abi }
$abiSuffix = if ($Abi -eq 'universal') { '' } else { "-$Abi" }
$filename = "maobu-fetch-android-v$version$abiSuffix.apk"
$keyDirectory = Join-Path $env:LOCALAPPDATA 'MaobuFetch\signing'
$keystore = Join-Path $keyDirectory 'android-release.p12'
$protectedPin = Join-Path $keyDirectory 'android-release.dpapi'

function Assert-Success([string]$operation) {
    if ($LASTEXITCODE -ne 0) { throw "$operation failed (exit $LASTEXITCODE)." }
}

function Open-SigningKey {
    if ((Test-Path $keystore) -ne (Test-Path $protectedPin)) {
        throw "Signing files are incomplete. Restore the matching key and DPAPI file in $keyDirectory."
    }
    if (Test-Path $keystore) {
        $secure = Get-Content -Raw $protectedPin | ConvertTo-SecureString
        $env:MAOBU_BUILD_KEY_PIN = [Net.NetworkCredential]::new('', $secure).Password
        return
    }
    New-Item -Type Directory -Force $keyDirectory | Out-Null
    $bytes = New-Object byte[] 36
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $env:MAOBU_BUILD_KEY_PIN = [Convert]::ToBase64String($bytes)
    $secure = ConvertTo-SecureString $env:MAOBU_BUILD_KEY_PIN -AsPlainText -Force
    $tempKey = Join-Path $keyDirectory ("key-" + [Guid]::NewGuid().ToString('N') + '.p12')
    try {
        & $keytool -genkeypair -keystore $tempKey -storetype PKCS12 -alias maobu-fetch -keyalg RSA -keysize 3072 -sigalg SHA256withRSA -validity 12000 -dname 'CN=Maobu Fetch Android' -storepass:env MAOBU_BUILD_KEY_PIN -keypass:env MAOBU_BUILD_KEY_PIN
        Assert-Success 'Key creation'
        [IO.File]::WriteAllText($protectedPin, ($secure | ConvertFrom-SecureString))
        [IO.File]::Move($tempKey, $keystore)
    } finally {
        if (Test-Path $tempKey) { Remove-Item -LiteralPath $tempKey }
    }
}

$gradleArgs = @('-p', $mobileRoot, '--console', 'plain', "-PmaobuAbis=$abiList")
if ($Offline) { $gradleArgs += '--offline' }
if ($env:HTTPS_PROXY) {
    $buildProxy = [uri]$env:HTTPS_PROXY
    $gradleArgs += "-Dhttps.proxyHost=$($buildProxy.Host)", "-Dhttps.proxyPort=$($buildProxy.Port)"
}
Write-Output "Building Android APK ($Abi -> $abiList)..."
& (Join-Path $mobileRoot 'gradlew.bat') @gradleArgs ':app:assembleRelease'
Assert-Success 'Android compilation'

$unsigned = Join-Path $mobileRoot 'app\build\outputs\apk\release\app-release-unsigned.apk'
& $java (Join-Path $mobileRoot 'scripts\CheckPackage.java') $unsigned $abiList
Assert-Success 'Packaged engine and assets'
New-Item -Type Directory -Force $delivery | Out-Null
$signed = Join-Path $delivery $filename
$temporary = Join-Path $delivery ("sign-" + [Guid]::NewGuid().ToString('N') + '.apk')
try {
    Open-SigningKey
    & $signer sign --ks $keystore --ks-key-alias maobu-fetch --ks-pass env:MAOBU_BUILD_KEY_PIN --v4-signing-enabled false --out $temporary $unsigned
    Assert-Success 'APK signing'
    & $signer verify --verbose --print-certs $temporary
    Assert-Success 'APK signature verification'
    & $aligner -c -P 16 4 $temporary
    Assert-Success 'APK alignment'
    Move-Item -LiteralPath $temporary -Destination $signed -Force
    $digest = (Get-FileHash $signed -Algorithm SHA256).Hash.ToLowerInvariant()
    "$digest  $filename" | Set-Content -Encoding ascii -LiteralPath "$signed.sha256"
    $sizeBytes = (Get-Item $signed).Length
    $sizeMb = [math]::Round($sizeBytes / 1MB, 2)
    Write-Output "$signed ($sizeBytes bytes / $sizeMb MB, ABI=$abiList)"
    Write-Output "SHA-256 $digest"
} finally {
    Remove-Item Env:\MAOBU_BUILD_KEY_PIN -ErrorAction SilentlyContinue
    if (Test-Path $temporary) { Remove-Item -LiteralPath $temporary }
}
