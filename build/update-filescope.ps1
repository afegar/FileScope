$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$dir = $env:FILE_SCOPE_UPDATE_DIR
if ([string]::IsNullOrWhiteSpace($dir)) {
    $dir = (Get-Location).Path
}
$dir = $dir.TrimEnd('\')
$exe = Join-Path $dir 'FileScope.exe'
$log = Join-Path $env:TEMP 'FileScope-update.log'

function Write-Step([string]$text) {
    Write-Host $text
    try { Add-Content -Path $log -Value $text -Encoding UTF8 } catch {}
}

try {
    Remove-Item $log -Force -ErrorAction SilentlyContinue
    Write-Step '================================'
    Write-Step ' FileScope 更新器'
    Write-Step '================================'
    Write-Step ''

    if (-not (Test-Path $exe)) {
        throw "没有找到 FileScope.exe。请把本文件放到旧版 FileScope.exe 同一个文件夹。"
    }

    Write-Step '[1/5] 正在结束旧版 FileScope...'
    Get-Process FileScope -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
            ($_.ExecutablePath -and $_.ExecutablePath -like '*FileScope*app-*') -or
            ($_.CommandLine -and $_.CommandLine -like '*FileScope*app-*')
        } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1

    Write-Step '[2/5] 正在下载最新版 FileScope.exe...'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $url = 'https://github.com/afegar/FileScope/releases/latest/download/FileScope.exe'
    $tmp = Join-Path $env:TEMP 'FileScope-latest.exe'
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -TimeoutSec 180
    $size = (Get-Item $tmp).Length
    if ($size -lt 20MB) {
        throw "下载文件不完整（$size 字节），已取消更新。"
    }
    Write-Step ("      下载完成：" + [math]::Round($size / 1MB, 1) + " MB")

    Write-Step '[3/5] 正在备份旧版并替换...'
    Copy-Item $exe "$exe.bak" -Force
    Get-Process FileScope -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
    Copy-Item $tmp $exe -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue

    Write-Step '[4/5] 正在清理旧运行时缓存...'
    $bases = @(
        (Join-Path $env:LOCALAPPDATA 'FileScope'),
        (Join-Path $dir 'Data'),
        (Join-Path $dir 'FileScopeData')
    )
    foreach ($base in $bases) {
        if (Test-Path $base) {
            Get-ChildItem $base -Directory -Filter 'app-*' -ErrorAction SilentlyContinue |
                ForEach-Object {
                    Write-Step ("      清理 " + $_.FullName)
                    Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
        }
    }

    Write-Step '[5/5] 正在启动最新版...'
    Start-Process -FilePath $exe
    Write-Step ''
    Write-Step '更新完成，新版本正在启动。'
    Write-Step '旧版本备份：FileScope.exe.bak'
    Write-Step ("日志：" + $log)
    Start-Sleep -Seconds 2
    exit 0
}
catch {
    Write-Host ''
    Write-Host '更新失败：' -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    Write-Host ''
    Write-Host '旧版 FileScope.exe 没有被删除；如果替换失败，可用 FileScope.exe.bak 恢复。'
    Write-Host ("日志：" + $log)
    exit 1
}
