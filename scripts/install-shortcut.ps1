# Creates "QWrite" shortcuts on the Desktop and in the Start menu (Windows).
# Run again after moving the repository. -Remove deletes them.
param([switch]$Remove)

$root = Split-Path -Parent $PSScriptRoot
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'QWrite.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'QWrite.lnk')
)

if ($Remove) {
  $targets | Where-Object { Test-Path $_ } | ForEach-Object { Remove-Item $_; "Removed $_" }
  return
}

$shell = New-Object -ComObject WScript.Shell
foreach ($path in $targets) {
  # Delete first: saving over an existing qwrite.lnk would keep its old lower-case name.
  if (Test-Path $path) { Remove-Item $path }
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $lnk.Arguments = '"' + (Join-Path $root 'scripts\qwrite-launch.vbs') + '"'
  $lnk.WorkingDirectory = [Environment]::GetFolderPath('MyDocuments')
  $lnk.IconLocation = (Join-Path $root 'assets\qwrite.ico') + ',0'
  $lnk.Description = 'QWrite: Word-like editor for Quarto documents'
  $lnk.Save()
  "Created $path"
}
