# つなぐ予定表の「PC の送る係」を、Windows にログオンした時に隠れて起こす形で登録する（タスク スケジューラ）。
#   powershell -ExecutionPolicy Bypass -File install.ps1            ... 登録して、すぐ起こす
#   powershell -ExecutionPolicy Bypass -File install.ps1 -NoStart   ... 登録だけ（次のログオンから動く）
# 管理者は要らない（今ログオンしている利用者の権限だけで動く・その利用者のタスクにだけ入る）。
# 何度打っても同じ（同じ名前のタスクを作り直す）。置き場所を替えた時・Node を入れ直した時も打ち直す。
# 動かす物: このフォルダの sender.mjs を、見つけた node で。道は実行の場所と PATH から作る。
# 外す時は uninstall.ps1。設定ファイルは %APPDATA%\tsunagu\helper.json（送る係が初回に作る）。
param(
    [switch]$NoStart,
    [string]$TaskName = 'TsunaguHelper'
)
$ErrorActionPreference = 'Stop'

# ---- node を探す（18 以上）
$cmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $cmd) { throw 'node が見つかりません。Node.js 18 以上を入れてから、もう一度打ってください（https://nodejs.org/）。' }
$node = $cmd.Source
$major = [int](& $node -p "process.versions.node.split('.')[0]")
if ($major -lt 18) { throw "Node.js が古すぎます（今 $major・18 以上が要ります）: $node" }

# ---- 送る係の台本
$script = Join-Path $PSScriptRoot 'sender.mjs'
if (-not (Test-Path -LiteralPath $script)) { throw "sender.mjs が見つかりません: $script" }

# ---- タスクの中身: conhost.exe --headless で node を窓なしで起こす（家の決まり・請求書収集と同じ形 2026-10-19）。
#      powershell の -WindowStyle Hidden は、既定の端末が Windows Terminal の Windows 11 では効かず窓が出たままになる（2026-12-19 加工端末）
$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$arg = "--headless `"$node`" `"$script`""
$action = New-ScheduledTaskAction -Execute $conhost -Argument $arg -WorkingDirectory $PSScriptRoot

$who = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name   # 例: ドメイン\利用者
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $who
$principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -Hidden

# 動いている古い物があれば止めてから作り直す
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'むす日（家族の予定表）の PC の送る係（127.0.0.1 だけで待ち、許した頁の頼みを4つの配達先へ中継する）' -Force | Out-Null

Write-Host "登録しました: タスク '$TaskName'（ログオン時に隠れて起動）"
Write-Host "  node : $node"
Write-Host "  台本 : $script"
Write-Host "  設定 : $(Join-Path $env:APPDATA 'tsunagu\helper.json')（初回の起動で作られます）"

if (-not $NoStart) {
    Start-ScheduledTask -TaskName $TaskName
    Start-Sleep -Seconds 2
    $info = Get-ScheduledTask -TaskName $TaskName
    Write-Host "今すぐ起こしました（状態: $($info.State)）。止める・外す時は uninstall.ps1"
}
