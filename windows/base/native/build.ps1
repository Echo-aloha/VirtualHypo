$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw 'Framework64 csc.exe unavailable' }
$out = Join-Path $root 'build'
if (Test-Path -LiteralPath "$out\VhController-R1.exe") { throw 'Existing R1 build, use a fresh isolated tree' }
[IO.Directory]::CreateDirectory($out) | Out-Null
& $compiler /nologo /target:exe /platform:x64 /warnaserror+ /r:System.ServiceProcess.dll "/out:$out\VhController-R1.exe" "$PSScriptRoot\PipeEndpoint.cs" "$PSScriptRoot\ControllerHost.cs"
if ($LASTEXITCODE) { throw "csc failed ($LASTEXITCODE)" }
