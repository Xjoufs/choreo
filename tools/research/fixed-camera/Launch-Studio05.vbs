Option Explicit
Dim fso, shell, root, python, script, bundle, policy, command
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))))
python = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.codex\worktrees\51e2\Visualizing Dance Choreography\.tmp-tests\mainline-20261007\reid-runtime\.venv\Scripts\pythonw.exe"
script = root & "\tools\research\fixed-camera\annotate.py"
bundle = root & "\.tmp-tests\research\2026-10-13-fixed-camera-tracking\studio-05-pilot\BUNDLE.json"
policy = root & "\tools\research\fixed-camera\SUITE_POLICY.json"
If Not fso.FileExists(python) Or Not fso.FileExists(script) Or Not fso.FileExists(bundle) Then
  MsgBox "Pinned runtime or studio-05 bundle missing. No substitute path will be used.", 16, "Studio-05 pilot"
  WScript.Quit 1
End If
command = Chr(34) & python & Chr(34) & " " & Chr(34) & script & Chr(34) & " --bundle " & Chr(34) & bundle & Chr(34) & " --policy " & Chr(34) & policy & Chr(34)
shell.CurrentDirectory = root
shell.Run command, 0, False
