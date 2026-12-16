param(
  [switch]$SkipZip
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$build = $PSScriptRoot
$dist = $root
$stage = Join-Path $build "stage"
$appStage = Join-Path $stage "app"
$nodeStage = Join-Path $stage "node"
$appZip = Join-Path $build "app.zip"
$nodeZip = Join-Path $build "node.zip"
$icon = Join-Path $build "icon.ico"
$exe = Join-Path $dist "FileScope.exe"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $csc)) {
  throw "找不到 C# 编译器: $csc"
}

New-Item -ItemType Directory -Force -Path $dist | Out-Null

if (-not $SkipZip) {
  if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  New-Item -ItemType Directory -Force -Path (Join-Path $appStage "public") | Out-Null
  New-Item -ItemType Directory -Force -Path $nodeStage | Out-Null

  Copy-Item (Join-Path $root "server.js") (Join-Path $appStage "server.js") -Force
  Copy-Item (Join-Path $root "public\*") (Join-Path $appStage "public") -Recurse -Force
  Copy-Item (Join-Path $root "runtime\node.exe") (Join-Path $nodeStage "node.exe") -Force

  $samplerSource = Join-Path $build "ProcessSampler.cs"
  $samplerExe = Join-Path $appStage "FileScopeSampler.exe"
  $samplerArgs = @(
    "/nologo",
    "/target:exe",
    "/optimize+",
    "/platform:anycpu",
    "/out:$samplerExe",
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Management.dll",
    "/r:System.Web.dll",
    "/r:System.Web.Extensions.dll",
    $samplerSource
  )
  & $csc $samplerArgs
  if ($LASTEXITCODE -ne 0) { throw "进程采样器编译失败，退出码 $LASTEXITCODE" }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  foreach ($pair in @(@($appStage, $appZip), @($nodeStage, $nodeZip))) {
    $src = $pair[0]; $dst = $pair[1]
    if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Force }
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
      $src, $dst, [System.IO.Compression.CompressionLevel]::Optimal, $false
    )
    $mb = [math]::Round((Get-Item $dst).Length / 1MB, 1)
    Write-Host "packed $(Split-Path $dst -Leaf): $mb MB"
  }
}

$args = @(
  "/nologo",
  "/target:winexe",
  "/optimize+",
  "/platform:anycpu",
  "/out:$exe",
  "/win32icon:$icon",
  "/resource:$appZip,app.zip",
  "/resource:$nodeZip,node.zip",
  "/resource:$build\sdk\Microsoft.Web.WebView2.Core.dll,Microsoft.Web.WebView2.Core.dll",
  "/resource:$build\sdk\Microsoft.Web.WebView2.WinForms.dll,Microsoft.Web.WebView2.WinForms.dll",
  "/resource:$build\sdk\WebView2Loader.dll,WebView2Loader.dll",
  "/r:System.IO.Compression.dll",
  "/r:System.IO.Compression.FileSystem.dll",
  "/r:System.Windows.Forms.dll",
  "/r:System.Drawing.dll",
  "/r:$build\sdk\Microsoft.Web.WebView2.Core.dll",
  "/r:$build\sdk\Microsoft.Web.WebView2.WinForms.dll",
  (Join-Path $build "FileScopeLauncher.cs"),
  (Join-Path $build "WebViewWindow.cs")
)
& $csc $args
if ($LASTEXITCODE -ne 0) { throw "编译失败，退出码 $LASTEXITCODE" }

$size = [math]::Round((Get-Item $exe).Length / 1MB, 1)
Write-Host "built $exe ($size MB)"
