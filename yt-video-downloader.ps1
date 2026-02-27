# yt-video-downloader.ps1
$ScriptDir    = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServerScript = Join-Path $ScriptDir "server.py"
$Port = 8080
$ESC = [char]27

function Write-Ok($msg)    { Write-Host "  ${ESC}[92m✔${ESC}[0m  $msg" }
function Write-Info($msg)  { Write-Host "  ${ESC}[90m→${ESC}[0m  $msg" }
function Write-Warn($msg)  { Write-Host "  ${ESC}[93m!${ESC}[0m  $msg" }
function Write-Err($msg)   { Write-Host "  ${ESC}[91m✕${ESC}[0m  $msg" }

# ─── 依存関係チェック ────────────────────────────────────────────
function Check-Dep {
    param([string]$Id, [string]$Name, [string]$CheckCmd)

    # インストール確認
    $installed = winget list --id $Id --exact 2>&1 | Select-String $Id
    if (-not $installed) {
        Write-Warn "$Name が見つかりません。インストールします..."
        Write-Host "  ${ESC}[90m> winget install --id $Id --exact --silent${ESC}[0m"
        winget install --id $Id --exact --silent `
            --accept-package-agreements --accept-source-agreements 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Ok "$Name をインストールしました"
        } else {
            Write-Err "$Name のインストールに失敗しました"
            Write-Host "  手動でインストールしてください:"
            Write-Host "  ${ESC}[96m  winget install --id $Id --exact${ESC}[0m"
            Write-Host ""
            Read-Host "  Enter で終了"
            exit 1
        }
        return
    }

    # アップグレード
    $upgraded = winget upgrade --id $Id --exact --silent `
        --accept-package-agreements --accept-source-agreements 2>&1
    if ($upgraded -match "インストール済み|No applicable update|already installed|up to date") {
        Write-Ok "$Name は最新です"
    } else {
        Write-Ok "$Name をアップデートしました"
    }
}

Write-Host ""
Write-Host "  ${ESC}[1mYT Downloader Pro${ESC}[0m  ${ESC}[90m環境チェック${ESC}[0m"
Write-Host "  ${ESC}[90m─────────────────────────────────────${ESC}[0m"

Check-Dep "Python.Python.3" "Python"    "python"
Check-Dep "yt-dlp.yt-dlp"  "yt-dlp"    "yt-dlp"

Write-Host "  ${ESC}[90m─────────────────────────────────────${ESC}[0m"
Write-Host ""

# ─── server.py 確認 ─────────────────────────────────────────────
if (-not (Test-Path $ServerScript)) {
    Write-Err "server.py が見つかりません: $ServerScript"
    Write-Host ""
    Read-Host "  Enter で終了"
    exit 1
}

# ─── ブラウザ起動ジョブ ──────────────────────────────────────────
$job = Start-Job -ScriptBlock {
    param($port)
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 1
        try {
            $null = Invoke-WebRequest -Uri "http://localhost:$port" -TimeoutSec 1 -ErrorAction Stop
            Start-Process "http://localhost:$port"
            return
        } catch {}
    }
} -ArgumentList $Port

# ─── Python フォアグラウンド実行 ─────────────────────────────────
& python "$ServerScript"

# ─── クリーンアップ ──────────────────────────────────────────────
$job | Stop-Job  -ErrorAction SilentlyContinue
$job | Remove-Job -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "  ${ESC}[90m終了しました。このウィンドウを閉じてください。${ESC}[0m"
Write-Host ""
Read-Host "  Enter で閉じる"
