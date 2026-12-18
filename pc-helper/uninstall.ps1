# install.ps1 で登録した「PC の送る係」を止めて、タスクを外す。
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1                  ... 止めて外す（設定ファイルは残す）
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1 -RemoveConfig    ... 設定ファイル（%APPDATA%\tsunagu\helper.json）も消す
# 管理者は要らない。登録が無くても何もしないで終わる（何度打っても同じ）。
param(
    [switch]$RemoveConfig,
    [string]$TaskName = 'TsunaguHelper'
)
$ErrorActionPreference = 'Stop'

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "外しました: タスク '$TaskName'"
} else {
    Write-Host "タスク '$TaskName' は登録されていません。"
}

# 取り残した送る係（このフォルダの sender.mjs を動かしている node）だけ止める
$script = Join-Path $PSScriptRoot 'sender.mjs'
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "動いていた送る係を止めました（プロセス $($_.ProcessId)）"
    }

if ($RemoveConfig) {
    $dir = Join-Path $env:APPDATA 'tsunagu'
    $file = Join-Path $dir 'helper.json'
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file; Write-Host "設定ファイルを消しました: $file" }
    if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) { Remove-Item -LiteralPath $dir }
} else {
    Write-Host "設定ファイルは残してあります（消す時は -RemoveConfig）: $(Join-Path $env:APPDATA 'tsunagu\helper.json')"
}
