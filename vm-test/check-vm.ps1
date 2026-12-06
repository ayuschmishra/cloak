# Cloak VM smoke-test helper  --  READ ONLY.
#
# This script only *queries* the machine. It changes nothing: no installing,
# no uninstalling, no editing the hosts file, firewall, registry or tasks.
# Run it on the VM at each stage of the test. It writes a timestamped
# report into this same (shared) folder so the results can be read back on
# the host machine.
#
# How to run it on the VM (in an elevated / "Run as administrator" PowerShell):
#   powershell -ExecutionPolicy Bypass -File "<this-folder>\check-vm.ps1"
# or, from inside this folder:
#   powershell -ExecutionPolicy Bypass -File .\check-vm.ps1

$ErrorActionPreference = 'SilentlyContinue'
$stamp  = Get-Date -Format 'yyyyMMdd-HHmmss'
$report = Join-Path $PSScriptRoot "report-$stamp.txt"
$out = New-Object System.Collections.Generic.List[string]
function L([string]$s) { $out.Add($s) }

L("Cloak VM check")
L("time    : $(Get-Date)")
L("computer: $env:COMPUTERNAME")
L("====================================================")

L("")
L("[1] Install directory and service programs")
L("    C:\Program Files\Cloak exists : " + (Test-Path 'C:\Program Files\Cloak'))
foreach ($f in 'cloak-core.exe', 'cloak-watchdog.exe', 'cloak-recover.exe') {
  L("    $f : " + (Test-Path "C:\Program Files\Cloak\$f"))
}

L("")
L("[2] Background task  (Cloak-Watchdog)")
$task = schtasks /query /tn Cloak-Watchdog /fo LIST 2>&1 | Select-String 'TaskName|Status'
if ($task) { $task | ForEach-Object { L("    " + $_.ToString().Trim()) } }
else { L("    (task not found)") }

L("")
L("[3] Hosts file  (lines Cloak added)")
$h = Get-Content C:\Windows\System32\drivers\etc\hosts | Select-String CLOAK
if ($h) { L("    CLOAK lines present: " + @($h).Count) }
else { L("    (none)") }

L("")
L("[4] Firewall  (rules in the 'Cloak' group)")
$fw = Get-NetFirewallRule -Group 'Cloak'
L("    Cloak firewall rule count: " + (@($fw).Count))

L("")
L("[5] Firewall default outbound, per profile")
Get-NetFirewallProfile -Profile Domain, Private, Public |
  ForEach-Object { L("    " + $_.Name.PadRight(8) + ": " + $_.DefaultOutboundAction) }

L("")
L("[6] Browser-extension policy keys")
$keys = @(
  @{ n = 'Chrome'; p = 'HKLM:\SOFTWARE\Policies\Google\Chrome\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' },
  @{ n = 'Edge  '; p = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' }
)
foreach ($b in $keys) {
  $k = Get-ItemProperty $b.p
  if ($k -and $k.bridgeUrl) { L("    $($b.n): present  (bridgeUrl set)") }
  else { L("    $($b.n): (none)") }
}

Set-Content -Path $report -Value ($out -join "`r`n") -Encoding UTF8
Write-Host ""
Write-Host "Report saved to the shared folder:"
Write-Host "  $report"
Write-Host ""
Get-Content $report
