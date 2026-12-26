function CheckPath($n) {
  while ($n) {
    try {
      if ([IO.File]::GetAttributes($n) -band [IO.FileAttributes]::ReparsePoint) { throw "Link: $n" }
    } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {}
    $n = [IO.Path]::GetDirectoryName($n)
  }
}
function Tree($item) {
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or $item.LinkType -or $item.Name -eq '.ssh') { throw $item.Name }
  $item
  if ($item.PSIsContainer) {
    foreach ($child in (Get-ChildItem -LiteralPath $item.FullName -Force)) { Tree $child }
  }
}
CheckPath $p
if ($p.TrimEnd('\') -eq $HOME.TrimEnd('\')) { throw 'Home directory' }
$tmp = [IO.Directory]::CreateDirectory([IO.Path]::Combine($env:TEMP,[guid]::NewGuid())).FullName
$f = "$tmp\in.tar"
try {
  if (!$size) {
    Tree (Get-Item -LiteralPath $p -Force) | Out-Null
    & tar.exe -cf $f -C ([IO.Path]::GetDirectoryName($p)) -- ("./"+[IO.Path]::GetFileName($p))
    if ($LASTEXITCODE) { throw 'tar create failed' }
    $stream = [IO.File]::OpenRead($f)
    try { $stream.CopyTo([Console]::OpenStandardOutput()) } finally { $stream.Dispose() }
  } else {
    $stream = [IO.File]::OpenWrite($f)
    try { $stdinStream.CopyTo($stream) } finally { $stream.Dispose() }
    if ((Get-Item -LiteralPath $f).Length -ne $size) { throw 'Incomplete upload' }
    $data = [IO.Directory]::CreateDirectory("$tmp\data").FullName
    & tar.exe -xf $f -C $data
    if ($LASTEXITCODE) { throw 'tar extract failed' }
    $root = Get-ChildItem -LiteralPath $data -Force
    $items = @(Tree $root)
    foreach ($item in $items) {
      $dest = $p + $item.FullName.Substring($root.FullName.Length)
      CheckPath $dest
      if (Test-Path -LiteralPath $dest) {
        $old = Get-Item -LiteralPath $dest -Force
        if ($old.LinkType -or $item.PSIsContainer -ne $old.PSIsContainer) { throw $dest }
      }
    }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)) | Out-Null
    foreach ($item in $items) {
      $dest = $p + $item.FullName.Substring($root.FullName.Length)
      if ($item.PSIsContainer) { [IO.Directory]::CreateDirectory($dest) | Out-Null }
      else { [IO.File]::Copy($item.FullName,$dest,$true) }
    }
  }
} finally { [IO.Directory]::Delete($tmp,$true) }
