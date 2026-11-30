# Copies the working tree (uncommitted edits included) to tests/.cache/sl-<name>, so a measurement keeps running on a fixed
# copy while the sources are edited. Usage: powershell -File tests/perf/forensics/snapshot.ps1 <name>
param([Parameter(Mandatory = $true)][string]$Name)
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$dest = Join-Path $root "tests\.cache\sl-$Name"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
foreach ($d in 'js', 'styles') { robocopy (Join-Path $root $d) (Join-Path $dest $d) /MIR /NFL /NDL /NJH /NJS /NP | Out-Null }
foreach ($f in 'index.html', 'server.js', 'package.json', 'appinfo.json') { if (Test-Path (Join-Path $root $f)) { Copy-Item (Join-Path $root $f) $dest -Force } }
$nm = Join-Path $dest 'node_modules'
if (-not (Test-Path $nm)) { cmd /c mklink /J $nm (Join-Path $root 'node_modules') | Out-Null }
Write-Output "snapshot -> $dest ($((Get-Item (Join-Path $dest 'js\app.js')).Length) bytes app.js)"
