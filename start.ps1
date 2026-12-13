$ErrorActionPreference = 'Stop'
$port = if ($env:PAPER_RENAMER_PORT) { $env:PAPER_RENAMER_PORT } else { '4378' }
$address = "http://127.0.0.1:$port"

function Test-App {
    try {
        $health = Invoke-RestMethod -Uri "$address/api/health" -TimeoutSec 1
        return $health.app -eq 'paper-pdf-renamer'
    }
    catch { return $false }
}

try {
    if (-not (Test-App)) {
        $bundled = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
        $nodePath = if (Test-Path -LiteralPath $bundled) { $bundled } else { (Get-Command node.exe -ErrorAction SilentlyContinue).Source }
        if (-not $nodePath) { throw 'Node.js 22 or newer is required.' }
        $process = Start-Process -FilePath $nodePath -WorkingDirectory $PSScriptRoot -ArgumentList 'server.mjs' -WindowStyle Hidden -PassThru
        $ready = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            if (Test-App) { $ready = $true; break }
            if ($process.HasExited) { break }
            Start-Sleep -Milliseconds 300
        }
        if (-not $ready) { throw "Unable to start the app at $address. Run node server.mjs to see the error." }
    }
    Start-Process $address
}
catch {
    Write-Host $_.Exception.Message
    exit 1
}
