# Exercise the real driver without launching an installer or touching the registry.
param([string]$Work)
$ErrorActionPreference = 'Stop'
$driver = Join-Path $PSScriptRoot 'windows.ps1'
$target = Join-Path $Work '安装 测试'
$env:LOCALAPPDATA = $env:USERPROFILE = $Work
$env:OPENTV_REQUIRE_NSIS_LOG = '1'
$staged = Join-Path $Work 'pending/setup.exe'
function Test-Path([Alias('LiteralPath')]$Path) {
  if ($fault.path -and $Path -like 'HKCU:*\Classes\opendesign-tv*' -and $fault.path-- -gt 0) {
    throw [IO.IOException]::new("Key being deleted under $target")
  }
  if ($simulateEntry -and $Path -like 'HKLM:*\Uninstall') { return $true }
  if ($enumerateRegistry -and $Path -like 'HKCU:*\Uninstall') { return $true }
  if ($Path -like 'HK*:*') { return $Path -in $protocolKeys }
  # A slow first scan can use the entire timeout and skip Start-Sleep.
  # Let the next probe observe cleanup even when it is the final scan.
  if ($cleanupProbe -and $Path -eq $target) {
    $cleanupProbe.reads++
    if ($residue -eq 'transient' -and $cleanupProbe.reads -eq 2) {
      Remove-Item -LiteralPath $target -Recurse
    }
  }
  Microsoft.PowerShell.Management\Test-Path -LiteralPath $Path
}
function Get-ItemProperty($Path) {
  if ($simulateEntry -and $Path -like 'HKLM:*') { return [pscustomobject]@{ DisplayName = 'OpenTV' } }
  if (!$enumerateRegistry) { throw 'Queried a missing registry key' }
  if ($fault.io) { throw [IO.IOException]::new('Sharing violation') }
  if ($fault.remaining-- -gt 0) { throw [UnauthorizedAccessException]::new('Registry denied') }
}
function Get-Process {
  if ($simulateProcess) { [pscustomobject]@{ Id = 4321; ProcessName = 'OpenTV' } }
}
function Get-ChildItem($LiteralPath, $Filter, [switch]$Recurse, [switch]$Force, $ErrorAction) {
  if ($Filter -eq '*.lnk') {
    if ($simulateLink -and $Folder -eq 'Programs') {
      return [pscustomobject]@{ BaseName = 'OpenTV'; Name = 'OpenTV.lnk' }
    }
    if ($fault -and !$enumerateRegistry -and $fault.remaining-- -gt 0) {
      throw [IO.DirectoryNotFoundException]::new('Shortcut directory disappeared')
    }
    return
  }
  Microsoft.PowerShell.Management\Get-ChildItem @PSBoundParameters
}
function Start-Process($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru) {
  if (!$Wait -or !$PassThru -or $ArgumentList -cne "/S /currentuser _?=$target" -or
      (Split-Path $FilePath) -ne $env:TEMP -or (Get-Content -LiteralPath $FilePath) -ne 'stub') {
    throw 'Expected a synchronous copy with a final unquoted NSIS directory'
  }
  if ($code -eq 0) {
    Remove-Item -LiteralPath $target -Recurse
    if ($residue) {
      New-Item -ItemType Directory -Path (Join-Path $target 'nested') -Force | Out-Null
      Set-Content -LiteralPath (Join-Path $target 'nested/held.dll') 'stub'
    }
    if ($marker) { Set-Content -NoNewline -LiteralPath (Join-Path $env:TEMP 'done.opentv-stage') -Value 'uninstalled' }
  }
  [pscustomobject]@{ ExitCode = $code }
}
function Assert-Failure($Run, $Pattern) {
  try { & $Run } catch {
    if ($_.Exception.Message -match $Pattern) { return }
    throw
  }
  throw "Expected $Pattern"
}
& $driver Preflight -Root $target
$testTimeout = 300
function Invoke-TestUninstall([int]$code, [bool]$marker) {
  New-Item -ItemType Directory -Force $target | Out-Null
  Set-Content (Join-Path $target 'Uninstall OpenTV.exe') 'stub'
  & $driver Uninstall -Root $target -Report $Work -CleanupTimeoutMs $testTimeout
}
Assert-Failure { Invoke-TestUninstall 7 $false } 'exit 7'
Assert-Failure { Invoke-TestUninstall 0 $false } 'did not log uninstalled'
Invoke-TestUninstall 0 $true
$rows = @(Get-Content (Join-Path $Work 'nsis.jsonl') | ConvertFrom-Json)
if ($rows.Count -ne 3 -or $rows[0].exit -ne 7 -or 'uninstalled' -notin $rows[-1].stages -or
    (Test-Path $target) -or (Test-Path $env:TEMP)) { throw 'Unexpected log or leftover install files' }

& {
  $cleanupProbe = @{ reads = 0 }
  New-Item -ItemType Directory -Path $target | Out-Null
  Assert-Failure { & $driver Preflight -Root $target } 'clean disposable Windows user'
  if ($cleanupProbe.reads -ne 1) { throw 'Preflight should not retry a dirty install directory' }
  $cleanupProbe.reads = 0
  $residue = 'transient'
  Invoke-TestUninstall 0 $true
  $cleanupProbe = $null
  $row = Get-Content (Join-Path $Work 'nsis.jsonl') -Tail 1 | ConvertFrom-Json
  if ($row.cleanupWaitMs -lt 90 -or $row.residue.Count -or 'install-directory' -notin $row.initialResidue) {
    throw 'Expected a recorded wait for transient residue'
  }
  $residue = 'persistent'
  $simulateProcess = $true
  $protocolKeys = @('HKLM:\Software\Classes\opentv-update', 'HKLM:\Software\Classes\opentv-update-candidate')
  Assert-Failure { Invoke-TestUninstall 0 $true } 'HKLM.*opentv-update.*install-directory.*OpenTV.*4321.*held.dll'
  $row = Get-Content (Join-Path $Work 'nsis.jsonl') -Tail 1 | ConvertFrom-Json
  $details = ($row.initialResidue + $row.residue) -join ','
  if ($row.cleanupWaitMs -lt $testTimeout -or $row.residue -notcontains 'install-directory' -or
      $row.residue -notcontains 'install-directory/nested/held.dll' -or
      $details.Contains($Work) -or $details.Contains('安装')) {
    throw 'Expected timed out cleanup with relative residue details'
  }
  Remove-Item -LiteralPath $target -Recurse
}

& {
  $fault = @{ path = 1 }
  Invoke-TestUninstall 0 $true
  $row = Get-Content (Join-Path $Work 'nsis.jsonl') -Tail 1 | ConvertFrom-Json
  if (!($row.initialResidue -match 'HKCU/protocol/.*/enumeration-failed') -or $row.residue.Count) {
    throw 'Expected a retry after Test-Path failed'
  }
  foreach ($enumerateRegistry in $true, $false) {
    $fault = @{ remaining = 1 }
    $message = if ($enumerateRegistry) { 'Registry denied' } else { 'Shortcut directory disappeared' }
    Assert-Failure { & $driver Preflight -Root $target } $message
    $fault.remaining = 1
    Invoke-TestUninstall 0 $true
    $row = Get-Content (Join-Path $Work 'nsis.jsonl') -Tail 1 | ConvertFrom-Json
    if (!($row.initialResidue -match 'enumeration-failed') -or $row.residue.Count -or $row.cleanupWaitMs -lt 90) {
      throw 'Expected recovery after an enumeration race'
    }
    $fault.remaining = 100
    $simulateProcess = $true
    Assert-Failure { Invoke-TestUninstall 0 $true } $message
    $row = Get-Content (Join-Path $Work 'nsis.jsonl') -Tail 1 | ConvertFrom-Json
    if ($row.cleanupWaitMs -lt $testTimeout -or 'OpenTV PID 4321' -notin $row.residue -or
        !($row.residue -match 'enumeration-failed')) { throw 'Missing residue on enumeration failure' }
    $simulateProcess = $false
  }
}

& {
  $enumerateRegistry = $simulateEntry = $simulateLink = $true
  $fault = @{ path = 100; io = $true }
  $residue = 'persistent'
  Assert-Failure { Invoke-TestUninstall 0 $true } 'HKLM/uninstall-entry.*Programs/OpenTV.lnk.*nested/held.dll.*Key being deleted under install-directory.*Sharing violation'
  $row = Get-Content (Join-Path $Work 'nsis.jsonl') -Tail 1 | ConvertFrom-Json
  foreach ($item in 'HKCU/uninstall-entry/enumeration-failed', 'HKLM/uninstall-entry', 'Programs/OpenTV.lnk', 'install-directory') {
    if ($item -notin $row.initialResidue -or $item -notin $row.residue) { throw "Missing $item" }
  }
  if ($row.cleanupWaitMs -lt $testTimeout -or 'install-directory/nested/held.dll' -notin $row.residue) {
    throw 'Expected a strict final check with file details after concurrent failures'
  }
  Remove-Item -LiteralPath $target -Recurse
}

function Get-CimInstance { [pscustomobject]@{ ExecutablePath = $running } }
$running = $staged
Assert-Failure { & $driver VerifyUpdate -Root $target -Installer $staged } 'still running'
$running = Join-Path $Work 'unrelated/setup.exe'
Assert-Failure { & $driver VerifyUpdate -Root $target -Installer $staged } 'incomplete resources'

# Simulate a clean user install, a switch to all users, then uninstall.
$installedCommand = '"' + (Join-Path $target 'OpenTV.exe') + '" -- "%1"'
function Get-ItemPropertyValue($LiteralPath, $Name) {
  if ($LiteralPath -in $protocolKeys -and $Name -eq 'URL Protocol') { return '' }
  throw 'Unknown protocol registration'
}
function Get-Item($LiteralPath) {
  if ($LiteralPath -notin @($protocolKeys | ForEach-Object { "$_\shell\open\command" })) { throw "Unknown command key $LiteralPath" }
  $key = [pscustomobject]@{ Command = $installedCommand }
  if ($LiteralPath -eq "$oldKey\shell\open\command") { $key.Command = '"' + (Join-Path $Work 'old/OpenTV.exe') + '" -- "%1"' }
  if ($LiteralPath -in @($modified | ForEach-Object { "$_\shell\open\command" })) { $key.Command += ' --extra' }
  $key | Add-Member ScriptMethod GetValue { param($name) if ($name -eq '') { return $this.Command } }
  return $key
}
$env:OPENTV_API_ENV = 'prod'
foreach ($suffix in '', '-candidate') {
  $env:OPENTV_UPDATE_CHANNEL = if ($suffix) { 'test' } else { 'stable' }
  $names = "opendesign-tv$suffix", "opentv-update$suffix"
  $user = $names | ForEach-Object { "HKCU:\Software\Classes\$_" }
  $machine = $names | ForEach-Object { "HKLM:\Software\Classes\$_" }
  $merged = $names | ForEach-Object { "Registry::HKEY_CLASSES_ROOT\$_" }
  $protocolKeys = $user + $merged
  & $driver VerifyProtocol -Root $target -Scope HKCU
  $protocolKeys = $machine + $merged
  & $driver VerifyProtocol -Root $target -Scope HKLM
  foreach ($i in 0, 1) {
    $protocolKeys = $user + $merged
    $oldKey = $user[$i]
    Assert-Failure { & $driver VerifyProtocol -Root $target } "Wrong $($names[$i]) protocol command in HKCU"
    $oldKey = $null
    $protocolKeys = $user + $merged + $machine[$i]
    Assert-Failure { & $driver VerifyProtocol -Root $target } "Stale $($names[$i]) protocol in HKLM"
    $protocolKeys = $machine + $merged + $user[$i]
    Assert-Failure { & $driver VerifyProtocol -Root $target -Scope HKLM } "Stale $($names[$i]) protocol in HKCU"
    $protocolKeys = $machine + $merged
    $modified = $machine[$i]
    Assert-Failure { & $driver VerifyProtocol -Root $target -Scope HKLM } "Wrong $($names[$i]) protocol command in HKLM"
    $modified = $merged[$i]
    Assert-Failure { & $driver VerifyProtocol -Root $target -Scope HKLM } "Wrong $($names[$i]) protocol command in HKCR"
    $modified = $null
    # Exercise the migration verifier with one modified command. Keep the
    # clean-scope check above strict even for an otherwise valid override.
    & {
      . $driver VerifyProtocol -Root $target -Scope HKLM
      $protocolKeys = $machine + $merged + $user[$i]
      $modified = $user[$i], $merged[$i]
      $keep = @{ $schemes[$i] = $installedCommand + ' --extra' }
      Assert-Protocols $exe HKLM $keep
      $modified = $user[$i]
      Assert-Failure { Assert-Protocols $exe HKLM $keep } 'protocol command in HKCR'
      $modified = $null
      Assert-Failure { Assert-Protocols $exe HKLM $keep } 'Changed .* protocol in HKCU'
    }
    $protocolKeys = @($machine[$i])
    Assert-Failure { & $driver Preflight -Root $target } 'Expected a clean disposable Windows user'
  }
  $protocolKeys = @()
  & $driver Preflight -Root $target
}
