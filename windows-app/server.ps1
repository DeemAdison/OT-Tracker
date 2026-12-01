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

$fullDist = (Resolve-Path $DistPath).Path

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

        $relPath = $urlPath.TrimStart('/')
        if ([string]::IsNullOrEmpty($relPath) -or $relPath -eq "/") {
            $relPath = "index.html"
        }

        $candidate = [System.IO.Path]::GetFullPath((Join-Path $fullDist $relPath))
        if (-not $candidate.StartsWith($fullDist, [System.StringComparison]::OrdinalIgnoreCase)) {
            $filePath = Join-Path $fullDist "index.html"
        } elseif (Test-Path $candidate -PathType Leaf) {
            $filePath = $candidate
        } else {
            $filePath = Join-Path $fullDist "index.html"
        }

        $ext = [System.IO.Path]::GetExtension($filePath).ToLower()
        $mime = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }

        $bytes = [System.IO.File]::ReadAllBytes($filePath)
        $response.ContentType = $mime
        $response.ContentLength64 = $bytes.Length
        $response.Headers.Add("Access-Control-Allow-Origin", "*")
        $response.Headers.Add("Cache-Control", "no-cache")
        $response.OutputStream.Write($bytes, 0, $bytes.Length)
        $response.OutputStream.Close()
    } catch {
        # continue loop
    }
}
$listener.Stop()
