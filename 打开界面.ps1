# Show the running FileScope window without launching the unsigned exe again.
# Used by the desktop shortcut, so Windows SmartScreen / Huorong won't prompt on every click.
$ErrorActionPreference = 'SilentlyContinue'

try {
    $ev = [System.Threading.EventWaitHandle]::OpenExisting('FileScope_ShowUI_v1')
    $ev.Set()
    $ev.Dispose()
    exit 0
} catch {
    # App is not running at all: fall back to starting it.
}

$exe = Join-Path $PSScriptRoot 'FileScope.exe'
if (Test-Path $exe) {
    # Start via CreateProcess (UseShellExecute = false) instead of ShellExecute,
    # so Explorer/SmartScreen doesn't re-check the unsigned exe on every launch.
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.WorkingDirectory = Split-Path $exe
    $psi.UseShellExecute = $false
    [System.Diagnostics.Process]::Start($psi) | Out-Null
}
