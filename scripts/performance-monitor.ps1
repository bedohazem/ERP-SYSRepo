param(
  [Parameter(Mandatory = $true)][ValidateRange(1,2147483647)][int]$RootProcessId,
  [ValidateRange(1,1440)][int]$Minutes = 3,
  [ValidateRange(1,300)][int]$IntervalSeconds = 5,
  [string]$OutputPath = ''
)
$ErrorActionPreference = 'Stop'
$root = Get-Process -Id $RootProcessId
$rootStart = $root.StartTime.ToUniversalTime().Ticks
if (-not $OutputPath) {
  $OutputPath = Join-Path $env:TEMP ('erp-electron-perf-' + $RootProcessId + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.csv')
}
if (Test-Path -LiteralPath $OutputPath) { throw 'Output file already exists; use a new path.' }
$cores = [Math]::Max(1, [Environment]::ProcessorCount)
$watch = [Diagnostics.Stopwatch]::StartNew()
$previous = @{}
$previousAt = $null
$sampleCount = 0
$peakPrivate = 0.0
$peakWorking = 0.0
Write-Host "Monitoring root PID $RootProcessId ($($root.ProcessName)) and its descendants. No process or database changes."
Write-Host "CSV: $OutputPath"
while ($watch.Elapsed.TotalSeconds -lt ($Minutes * 60)) {
  $root = Get-Process -Id $RootProcessId -ErrorAction SilentlyContinue
  if (-not $root -or $root.StartTime.ToUniversalTime().Ticks -ne $rootStart) {
    Write-Host 'Root process closed or changed. Monitoring stopped.'
    break
  }
  $all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
  $ids = [System.Collections.Generic.HashSet[int]]::new()
  [void]$ids.Add($RootProcessId)
  do {
    $changed = $false
    foreach ($row in $all) {
      if ($ids.Contains([int]$row.ParentProcessId) -and $ids.Add([int]$row.ProcessId)) { $changed = $true }
    }
  } while ($changed)
  $current = @{}
  $deltaCpu = 0.0
  $working = 0.0
  $private = 0.0
  $threads = 0
  $handles = 0
  $comparable = 0
  foreach ($processId in $ids) {
    try {
      $proc = Get-Process -Id $processId -ErrorAction Stop
      $key = "$($proc.Id):$($proc.StartTime.ToUniversalTime().Ticks)"
      $cpu = $proc.TotalProcessorTime.TotalSeconds
      $working += $proc.WorkingSet64 / 1MB
      $private += $proc.PrivateMemorySize64 / 1MB
      $threads += $proc.Threads.Count
      $handles += $proc.HandleCount
      $current[$key] = $cpu
      if ($previous.ContainsKey($key)) {
        $deltaCpu += [Math]::Max(0, $cpu - $previous[$key]); $comparable++
      }
    } catch { }
  }
  $now = $watch.Elapsed.TotalSeconds
  $cpuPct = $null
  if ($null -ne $previousAt -and $now -gt $previousAt -and $comparable -gt 0) {
    $cpuPct = [Math]::Round(100 * $deltaCpu / ($now - $previousAt) / $cores, 2)
  }
  $peakPrivate = [Math]::Max($peakPrivate, $private)
  $peakWorking = [Math]::Max($peakWorking, $working)
  $sample = [pscustomobject]@{
    Time = (Get-Date).ToString('o'); ElapsedSeconds = [Math]::Round($now,2);
    ProcessCount = $current.Count; ComparableProcesses = $comparable;
    CpuMachinePct = $cpuPct; PrivateMB = [Math]::Round($private,2);
    WorkingSetMB = [Math]::Round($working,2); Threads = $threads; Handles = $handles
  }
  $sample | Export-Csv -LiteralPath $OutputPath -NoTypeInformation -Append -Encoding UTF8
  $sample | Format-Table -AutoSize | Out-Host
  $sampleCount++
  $previous = $current; $previousAt = $now
  $remaining = ($Minutes * 60) - $watch.Elapsed.TotalSeconds
  if ($remaining -gt 0) { Start-Sleep -Milliseconds ([int](1000 * [Math]::Min($remaining, $IntervalSeconds))) }
}
Write-Host "Samples: $sampleCount | Peak private MB: $([Math]::Round($peakPrivate,2)) | Peak summed working set MB: $([Math]::Round($peakWorking,2))"
Write-Host 'CPU is approximate for processes present at consecutive samples; short-lived processes may be missed. Summed working set can count shared pages more than once.'
Write-Host "REPORT: $OutputPath"
