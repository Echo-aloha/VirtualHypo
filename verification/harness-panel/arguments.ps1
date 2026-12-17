#requires -Version 7.0
# Offline only. Exercise just the real parameter declaration without the installed entry or credentials.
$ErrorActionPreference = 'Stop'
foreach ($tree in 'base','image') {
    $text = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot "../../windows/$tree/deploy/windows-harness.ps1.in")
    $tokens = $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($text,[ref]$tokens,[ref]$errors)
    if ($errors.Count -or !$ast.ParamBlock) {throw 'PARSE'}
    $binding = [scriptblock]::Create($ast.ParamBlock.Extent.Text + [Environment]::NewLine + '$PSBoundParameters')
    $m = & $binding -Mode MCP -Harness agy
    if ($m.Mode -cne 'MCP' -or $m.Harness -cne 'agy' -or $m.ClientArguments) {throw 'MCP'}
    $c = & $binding -Mode CLI harness-session prepare
    if ($c.Harness -or ($c.ClientArguments -join '|') -cne 'harness-session|prepare') {throw 'CLI_SESSION'}
    $g = & $binding -Mode CLI harness-gate codex windows status
    if ($g.Harness -or ($g.ClientArguments -join '|') -cne 'harness-gate|codex|windows|status') {throw 'CLI_GATE'}
    Write-Output "PASS $tree Windows parameter binding"
}
