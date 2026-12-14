param(
    [int]$Port = 53123,
    [string]$DistPath = "dist",
    [string]$PortFile = ""
)

$dataDir = Join-Path $env:LOCALAPPDATA "OT_Tracker"
if (-not (Test-Path $dataDir)) {
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
}
$dbFile = Join-Path $dataDir "ot_database.json"
$otaDir = Join-Path $dataDir "web-dist"
$otaPrevDir = Join-Path $dataDir "web-dist-prev"
$otaPendingMarker = Join-Path $dataDir "ota_pending.txt"
$shellVersion = 2

$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.IO.Compression.FileSystem
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 12288
} catch {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
$listener.Prefixes.Add($prefix)

try {
    $listener.Start()
} catch {
    $random = New-Object System.Random
    $started = $false
    for ($i = 0; $i -lt 10; $i++) {
        try {
            $Port = $random.Next(51000, 59000)
            $prefix = "http://127.0.0.1:$Port/"
            $listener = New-Object System.Net.HttpListener
            $listener.Prefixes.Add($prefix)
            $listener.Start()
            $started = $true
            break
        } catch {}
    }
    if (-not $started) { exit 1 }
}

if (-not [string]::IsNullOrEmpty($PortFile)) {
    [System.IO.File]::WriteAllText($PortFile, "$Port", [System.Text.Encoding]::ASCII)
}

$mimeTypes = @{
    ".html"  = "text/html; charset=utf-8";
    ".js"    = "application/javascript; charset=utf-8";
    ".mjs"   = "application/javascript; charset=utf-8";
    ".css"   = "text/css; charset=utf-8";
    ".json"  = "application/json; charset=utf-8";
    ".png"   = "image/png";
    ".jpg"   = "image/jpeg";
    ".jpeg"  = "image/jpeg";
    ".svg"   = "image/svg+xml";
    ".ico"   = "image/x-icon";
    ".woff2" = "font/woff2";
    ".woff"  = "font/woff";
    ".ttf"   = "font/ttf";
    ".wasm"  = "application/wasm";
    ".pdf"   = "application/pdf";
    ".docx"  = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    ".xlsx"  = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
}

$bundledDist = (Resolve-Path $DistPath).Path

# Auto-rollback guard if newly applied OTA failed to report healthy on previous launch
if (Test-Path $otaPendingMarker -PathType Leaf) {
    try {
        $attempts = [int]([System.IO.File]::ReadAllText($otaPendingMarker).Trim())
    } catch {
        $attempts = 1
    }
    if ($attempts -ge 1) {
        if (Test-Path $otaDir) { Remove-Item -Path $otaDir -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path (Join-Path $otaPrevDir "index.html") -PathType Leaf) {
            Move-Item -Path $otaPrevDir -Destination $otaDir -Force -ErrorAction SilentlyContinue
        }
        Remove-Item -Path $otaPendingMarker -Force -ErrorAction SilentlyContinue
    } else {
        [System.IO.File]::WriteAllText($otaPendingMarker, "1", [System.Text.Encoding]::ASCII)
    }
}

$fullDist = $bundledDist
$activeSource = "bundled"
if ((Test-Path (Join-Path $otaDir "index.html") -PathType Leaf) -and (Test-Path (Join-Path $otaDir "assets") -PathType Container)) {
    $fullDist = [System.IO.Path]::GetFullPath($otaDir)
    $activeSource = "ota"
}

function Move-DirWithRetry([string]$src, [string]$dst) {
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        try {
            if (Test-Path $dst) {
                Remove-Item -Path $dst -Recurse -Force -ErrorAction Stop
            }
            Move-Item -Path $src -Destination $dst -Force -ErrorAction Stop
            return
        } catch {
            if ($attempt -eq 5) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}

function Write-JsonResponse($resp, [int]$statusCode, [string]$jsonText) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($jsonText)
    $resp.StatusCode = $statusCode
    $resp.ContentType = "application/json; charset=utf-8"
    $resp.ContentLength64 = $bytes.Length
    $resp.Headers.Add("Cache-Control", "no-store, no-cache, must-revalidate")
    $resp.OutputStream.Write($bytes, 0, $bytes.Length)
    $resp.Close()
}

function Write-NotFoundResponse($resp, [string]$msg = "Not Found") {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($msg)
    $resp.StatusCode = 404
    $resp.ContentType = "text/plain; charset=utf-8"
    $resp.ContentLength64 = $bytes.Length
    $resp.Headers.Add("Cache-Control", "no-store, no-cache, must-revalidate")
    $resp.OutputStream.Write($bytes, 0, $bytes.Length)
    $resp.Close()
}

while ($listener.IsListening) {
    try {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        $urlPath = $request.Url.LocalPath

        if ($urlPath -eq "/__exit__") {
            $response.StatusCode = 200
            $response.Close()
            break
        }

        if ($urlPath -eq "/__ping__") {
            Write-JsonResponse $response 200 '{"ok":true}'
            continue
        }

        # OTA Endpoints: /__ota__/info, /__ota__/healthy, /__ota__/apply
        if ($urlPath -eq "/__ota__/info") {
            $infoJson = "{`"platform`":`"windows`",`"shellVersion`":$shellVersion,`"activeSource`":`"$activeSource`"}"
            Write-JsonResponse $response 200 $infoJson
            continue
        }

        if ($urlPath -eq "/__ota__/healthy" -and $request.HttpMethod -eq "POST") {
            if (Test-Path $otaPendingMarker) {
                Remove-Item -Path $otaPendingMarker -Force -ErrorAction SilentlyContinue
            }
            Write-JsonResponse $response 200 '{"ok":true}'
            continue
        }

        if ($urlPath -eq "/__ota__/apply" -and $request.HttpMethod -eq "POST") {
            try {
                $reader = New-Object System.IO.StreamReader($request.InputStream, [System.Text.Encoding]::UTF8)
                $rawBody = $reader.ReadToEnd()
                $reader.Close()
                $payload = $rawBody | ConvertFrom-Json
                $bundleUrl = [string]$payload.bundleUrl
                $expectedSha = ([string]$payload.sha256).Trim().ToLower()
                $webVersion = [string]$payload.webVersion

                if (-not $bundleUrl.StartsWith("https://deemadison.github.io/OT-Tracker/", [System.StringComparison]::OrdinalIgnoreCase)) {
                    Write-JsonResponse $response 400 '{"ok":false,"error":"URL อัปเดตไม่ได้รับอนุญาต"}'
                    continue
                }

                $zipPath = Join-Path $dataDir "ota-download.zip"
                $stageDir = Join-Path $dataDir "web-dist-stage"
                if (Test-Path $zipPath) { Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue }
                if (Test-Path $stageDir) { Remove-Item -Path $stageDir -Recurse -Force -ErrorAction SilentlyContinue }

                $sep = if ($bundleUrl.Contains("?")) { "&" } else { "?" }
                $downloadUrl = "$bundleUrl${sep}t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
                Invoke-WebRequest -Uri $downloadUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 45

                if (-not [string]::IsNullOrEmpty($expectedSha)) {
                    $actualSha = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLower()
                    if ($actualSha -ne $expectedSha) {
                        Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue
                        Write-JsonResponse $response 400 '{"ok":false,"error":"ตรวจสอบความถูกต้องไฟล์ไม่ผ่าน (SHA-256 ไม่ตรง)"}'
                        continue
                    }
                }

                New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
                $stageFull = [System.IO.Path]::GetFullPath($stageDir)
                if (-not $stageFull.EndsWith([System.IO.Path]::DirectorySeparatorChar)) {
                    $stageFull += [System.IO.Path]::DirectorySeparatorChar
                }

                $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
                try {
                    foreach ($entry in $zip.Entries) {
                        if ([string]::IsNullOrEmpty($entry.Name)) { continue }
                        $entryRel = ($entry.FullName -replace '/', '\').TrimStart('\')
                        if ([string]::IsNullOrEmpty($entryRel)) { continue }
                        $destPath = [System.IO.Path]::GetFullPath((Join-Path $stageDir $entryRel))
                        if (-not $destPath.StartsWith($stageFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                            throw "Zip Slip entry detected"
                        }
                        $destDir = [System.IO.Path]::GetDirectoryName($destPath)
                        if (-not (Test-Path $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
                        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
                    }
                } finally {
                    $zip.Dispose()
                }
                Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue

                $stageAssetsDir = Join-Path $stageDir "assets"
                $hasJsAsset = (Test-Path $stageAssetsDir -PathType Container) -and (@(Get-ChildItem -Path $stageAssetsDir -Filter "*.js" -File -ErrorAction SilentlyContinue).Count -gt 0)
                if ((-not (Test-Path (Join-Path $stageDir "index.html") -PathType Leaf)) -or (-not $hasJsAsset)) {
                    Remove-Item -Path $stageDir -Recurse -Force -ErrorAction SilentlyContinue
                    Write-JsonResponse $response 400 '{"ok":false,"error":"แพ็กเกจอัปเดตไม่สมบูรณ์ (ไม่พบ index.html หรือไฟล์ระบบ)"}'
                    continue
                }

                if (Test-Path $otaDir) { Move-DirWithRetry $otaDir $otaPrevDir }
                Move-DirWithRetry $stageDir $otaDir
                # Mark as "1" so if the immediate in-process reload fails to report healthy, the next launch rolls back immediately
                [System.IO.File]::WriteAllText($otaPendingMarker, "1", [System.Text.Encoding]::ASCII)

                $fullDist = [System.IO.Path]::GetFullPath($otaDir)
                $activeSource = "ota"
                $okJson = "{`"ok`":true,`"webVersion`":`"$webVersion`"}"
                Write-JsonResponse $response 200 $okJson
            } catch {
                $errMsg = ($_.Exception.Message -replace '"', "'")
                Write-JsonResponse $response 500 "{`"ok`":false,`"error`":`"อัปเดตไม่สำเร็จ: $errMsg`"}"
            }
            continue
        }

        # Disk Persistence Endpoint: GET / POST /__db__
        if ($urlPath -eq "/__db__") {
            if ($request.HttpMethod -eq "GET") {
                if (Test-Path $dbFile -PathType Leaf) {
                    $bytes = [System.IO.File]::ReadAllBytes($dbFile)
                    $response.StatusCode = 200
                    $response.ContentType = "application/json; charset=utf-8"
                    $response.ContentLength64 = $bytes.Length
                    $response.Headers.Add("Cache-Control", "no-store")
                    $response.OutputStream.Write($bytes, 0, $bytes.Length)
                } else {
                    $response.StatusCode = 404
                }
                $response.Close()
                continue
            } elseif ($request.HttpMethod -eq "POST") {
                $reader = New-Object System.IO.StreamReader($request.InputStream, [System.Text.Encoding]::UTF8)
                $body = $reader.ReadToEnd()
                $reader.Close()
                if (-not [string]::IsNullOrWhiteSpace($body)) {
                    $tmpFile = "$dbFile.tmp"
                    [System.IO.File]::WriteAllText($tmpFile, $body, [System.Text.UTF8Encoding]::new($false))
                    Move-Item -Path $tmpFile -Destination $dbFile -Force
                }
                $okBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
                $response.StatusCode = 200
                $response.ContentType = "application/json; charset=utf-8"
                $response.ContentLength64 = $okBytes.Length
                $response.OutputStream.Write($okBytes, 0, $okBytes.Length)
                $response.Close()
                continue
            }
        }

        $relPath = ($urlPath.TrimStart('/') -replace '/', '\')
        if ([string]::IsNullOrEmpty($relPath) -or $relPath -eq "\") {
            $relPath = "index.html"
        }

        $fullDistWithSep = $fullDist
        if (-not $fullDistWithSep.EndsWith([System.IO.Path]::DirectorySeparatorChar)) {
            $fullDistWithSep += [System.IO.Path]::DirectorySeparatorChar
        }

        $reqExt = [System.IO.Path]::GetExtension($relPath).ToLower()
        $isStaticAssetRequest = (
            (-not [string]::IsNullOrEmpty($reqExt) -and $reqExt -ne ".html") -or
            $relPath.StartsWith("assets\", [System.StringComparison]::OrdinalIgnoreCase) -or
            $relPath.StartsWith("ota\", [System.StringComparison]::OrdinalIgnoreCase) -or
            $relPath.StartsWith("templates\", [System.StringComparison]::OrdinalIgnoreCase)
        )

        $candidate = [System.IO.Path]::GetFullPath((Join-Path $fullDist $relPath))
        $insideRoot = $candidate.StartsWith($fullDistWithSep, [System.StringComparison]::OrdinalIgnoreCase)

        if ($insideRoot -and (Test-Path $candidate -PathType Leaf)) {
            $filePath = $candidate
        } elseif ($isStaticAssetRequest) {
            # NEVER return index.html (text/html 200) for missing .js/.css/static assets — prevents MIME error & SW white-screen poisoning
            Write-NotFoundResponse $response "Asset not found: $urlPath"
            continue
        } else {
            $filePath = Join-Path $fullDist "index.html"
            if (-not (Test-Path $filePath -PathType Leaf)) {
                $filePath = Join-Path $bundledDist "index.html"
            }
            if (-not (Test-Path $filePath -PathType Leaf)) {
                Write-NotFoundResponse $response "index.html not found"
                continue
            }
        }

        $ext = [System.IO.Path]::GetExtension($filePath).ToLower()
        $mime = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }
        $leafName = [System.IO.Path]::GetFileName($filePath).ToLower()

        $bytes = [System.IO.File]::ReadAllBytes($filePath)
        $response.StatusCode = 200
        $response.ContentType = $mime
        $response.ContentLength64 = $bytes.Length
        $response.Headers.Add("Access-Control-Allow-Origin", "*")
        if ($ext -eq ".html" -or $leafName -eq "sw.js" -or $leafName -eq "manifest.json") {
            $response.Headers.Add("Cache-Control", "no-store, no-cache, must-revalidate")
            $response.Headers.Add("Pragma", "no-cache")
        } else {
            $response.Headers.Add("Cache-Control", "no-cache")
        }
        try {
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
        } finally {
            try { $response.OutputStream.Close() } catch {}
            try { $response.Close() } catch {}
        }
    } catch {
        try { if ($response) { $response.Abort() } } catch {}
    }
}
$listener.Stop()
