# Liest eine serielle Waage (COM-Port) – wird vom Druckagenten aufgerufen.
# Ausgabe: empfangener Text (ISO-8859-1). Bricht ab, sobald das Muster passt oder die Zeit abläuft.
param(
  [Parameter(Mandatory = $true)][string]$Port,
  [int]$Baud = 9600,
  [int]$DataBits = 8,
  [string]$Parity = 'None',
  [string]$StopBits = 'One',
  [string]$CommandB64 = '',
  [string]$PatternB64 = '',
  [int]$TimeoutMs = 3000
)
$ErrorActionPreference = 'Stop'
$pattern = if ($PatternB64) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PatternB64)) } else { '' }
$sp = New-Object System.IO.Ports.SerialPort $Port, $Baud, ([System.IO.Ports.Parity]::$Parity), $DataBits, ([System.IO.Ports.StopBits]::$StopBits)
$sp.Encoding = [System.Text.Encoding]::GetEncoding(28591)
$sp.ReadTimeout = 200
$sp.Open()
try {
  $sp.DiscardInBuffer()
  if ($CommandB64) { $bytes = [Convert]::FromBase64String($CommandB64); $sp.Write($bytes, 0, $bytes.Length) }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $buf = ''
  while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
    $buf += $sp.ReadExisting()
    if ($pattern -and $buf -match $pattern) { break }
    Start-Sleep -Milliseconds 40
  }
  [Console]::Out.Write($buf)
} finally { $sp.Close() }
