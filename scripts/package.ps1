$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$version = (Get-Content "$root/manifest.json" -Raw | ConvertFrom-Json).version
$files = Get-Content "$PSScriptRoot/files.json" -Raw | ConvertFrom-Json
$dist = New-Item "$root/dist" -ItemType Directory -Force
$name = "idlix-downloader-$version.zip"
$zip = Join-Path $dist.FullName $name
$temp = "$zip.$([guid]::NewGuid()).tmp"
try {
  $archive = [IO.Compression.ZipFile]::Open($temp, 'Create')
  try {
    foreach ($path in $files) {
      if ($path -notmatch '^[A-Za-z0-9_./-]+$' -or $path.Contains('..') -or $path.StartsWith('/')) { throw "Invalid path $path" }
      $entry = $archive.CreateEntry($path)
      $entry.LastWriteTime = [DateTimeOffset]'2000-01-01T00:00:00Z'
      $stream = $entry.Open()
      try { $stream.Write([IO.File]::ReadAllBytes("$root/$path")) } finally { $stream.Dispose() }
    }
  } finally { $archive.Dispose() }
  $archive = [IO.Compression.ZipFile]::OpenRead($temp)
  try {
    if ($archive.Entries.Count -ne $files.Count) { throw 'Invalid archive size' }
    foreach ($path in $files) {
      $stream = $archive.GetEntry($path).Open()
      try {
        $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream))
        if ($digest -ne (Get-FileHash "$root/$path").Hash) { throw "Invalid entry $path" }
      } finally { $stream.Dispose() }
    }
  } finally { $archive.Dispose() }
  Move-Item $temp $zip -Force
  $checksum = (Get-FileHash $zip).Hash.ToLowerInvariant()
  Set-Content "$zip.sha256" "$checksum  $name" -Encoding ascii
  Write-Output "$zip ($($files.Count) files) SHA256 $checksum"
} finally {
  if (Test-Path $temp) { Remove-Item $temp }
}
