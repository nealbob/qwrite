' Starts QWrite without a console window (used by the desktop / Start menu shortcut).
' An optional argument is a document to open. If QWrite is already running, that app is reused.
Option Explicit
Dim fso, shell, root, cli, cmd, i
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
cli = fso.BuildPath(root, "packages\server\dist\cli.js")
If Not fso.FileExists(cli) Then
  MsgBox "QWrite is not built yet. Run ""npm run build"" in " & root & ".", vbExclamation, "QWrite"
  WScript.Quit 1
End If
cmd = "node """ & cli & """ --background"
For i = 0 To WScript.Arguments.Count - 1
  cmd = cmd & " """ & WScript.Arguments(i) & """"
Next
If shell.Run(cmd, 0, True) <> 0 Then
  MsgBox "QWrite could not start. Run this in a terminal to see why:" & vbCrLf & vbCrLf & "node """ & cli & """", vbExclamation, "QWrite"
End If
