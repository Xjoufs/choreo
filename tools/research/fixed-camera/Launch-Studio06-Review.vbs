Option Explicit
Dim fso, shell, root, python, script, command, runtime, base, bundle, policy
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))))
python = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.codex\worktrees\51e2\Visualizing Dance Choreography\.tmp-tests\mainline-20261007\reid-runtime\.venv\Scripts\pythonw.exe"
base = root & "\.tmp-tests\research\2026-10-13-fixed-camera-tracking"
script = base & "\policy-transaction\studio06-review-20261021\MODIFIED_FILE.py"
bundle = base & "\relink-r2-20261020\studio06\regenerated-validated\BUNDLE.json"
policy = root & "\tools\research\fixed-camera\SUITE_POLICY.json"
runtime = base & "\runtime\windows-video-reader"
shell.Environment("Process")("PYTHONPATH") = root & "\tools\research\fixed-camera;" & runtime
shell.Environment("Process")("PYTHONDONTWRITEBYTECODE") = "1"
If Not fso.FileExists(python) Or Not fso.FileExists(script) Or Not fso.FileExists(bundle) Or Not fso.FileExists(policy) Then
  MsgBox "Studio-06 review input or Python runtime is missing.", 16
  WScript.Quit 1
End If
command = Chr(34) & python & Chr(34) & " -B -X utf8 " & Chr(34) & script & Chr(34) & " --bundle " & Chr(34) & bundle & Chr(34) & " --policy " & Chr(34) & policy & Chr(34)
shell.CurrentDirectory = root
If WScript.Arguments.Named.Exists("check") Then
  WScript.Echo command
Else
  shell.Run command, 0, False
End If
