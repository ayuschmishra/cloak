# S2 spike test - does SettingsPageVisibility actually scope individual
# Settings pages on this machine? Run this in an ADMINISTRATOR PowerShell.
#
# Sets a real (but easily reversible) Windows policy value, opens the
# Date and Time page (should be blocked) and the Bluetooth page (should
# open normally), waits for you to look, then reverts the value to
# exactly what it was before - deleted if it did not exist, restored if
# it did.
#
# Throwaway. Not part of the product, not part of any test suite. Safe
# to delete after use.
#
# Plain ASCII only, on purpose: the first version of this script had an
# em-dash, written as UTF-8 without a BOM. PowerShell 5.1 read the file
# back using the system codepage instead, turned one of the mangled
# bytes into a Unicode curly quote, and PowerShell 5.1 treats curly
# quotes as real string delimiters - which silently corrupted execution
# partway through. Sticking to ASCII sidesteps the whole hazard.

$path = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'
if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }

$before = (Get-ItemProperty -Path $path -Name SettingsPageVisibility -ErrorAction SilentlyContinue).SettingsPageVisibility
if ($null -eq $before) {
  Write-Host 'SettingsPageVisibility: ABSENT before test'
} else {
  Write-Host ('SettingsPageVisibility: {0} before test' -f $before)
}

Set-ItemProperty -Path $path -Name SettingsPageVisibility -Value 'hide:dateandtime' -Type String
Write-Host ''
Write-Host 'Policy set to hide:dateandtime. Opening two pages, a few seconds apart.'

Write-Host ''
Write-Host '[1] Date and Time - this one SHOULD be blocked, or show a notice that it is managed by your organization:'
Start-Process 'ms-settings:dateandtime'
Start-Sleep -Seconds 3

Write-Host '[2] Bluetooth - this one SHOULD open completely normally:'
Start-Process 'ms-settings:bluetooth'
Start-Sleep -Seconds 3

Write-Host ''
Write-Host 'Look at both windows now. Note what each one showed.'
Write-Host 'Press Enter here when you are done looking, to revert the policy...'
Read-Host | Out-Null

if ($null -eq $before) {
  Remove-ItemProperty -Path $path -Name SettingsPageVisibility -ErrorAction SilentlyContinue
  Write-Host 'Reverted: SettingsPageVisibility removed (it was absent before).'
} else {
  Set-ItemProperty -Path $path -Name SettingsPageVisibility -Value $before -Type String
  Write-Host ('Reverted: SettingsPageVisibility restored to {0}.' -f $before)
}
