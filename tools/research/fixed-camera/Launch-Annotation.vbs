Option Explicit
Dim fso, shell, root, python, script, command, runtime
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))))
python = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.codex\worktrees\51e2\Visualizing Dance Choreography\.tmp-tests\mainline-20261007\reid-runtime\.venv\Scripts\pythonw.exe"
script = root & "\tools\research\fixed-camera\launcher.py"
runtime = root & "\.tmp-tests\research\2026-10-13-fixed-camera-tracking\runtime\windows-video-reader"
shell.Environment("Process")("PYTHONPATH") = runtime
shell.Environment("Process")("PYTHONDONTWRITEBYTECODE") = "1"
If Not fso.FileExists(python) Or Not fso.FileExists(script) Then
  MsgBox ChrW(36816) & ChrW(34892) & ChrW(29615) & ChrW(22659) & ChrW(32570) & ChrW(22833) & ChrW(65292) & ChrW(35831) & ChrW(26816) & ChrW(26597) & ChrW(21407) & ChrW(36335) & ChrW(24452), 16
  WScript.Quit 1
End If
command = Chr(34) & python & Chr(34) & " -B -X utf8 " & Chr(34) & script & Chr(34)
shell.CurrentDirectory = root
shell.Run command, 0, False
