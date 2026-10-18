Option Explicit
Dim fso, shell, launcher
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
launcher = fso.GetParentFolderName(WScript.ScriptFullName) & "\Launch-Annotation.vbs"
shell.Run "wscript.exe " & Chr(34) & launcher & Chr(34), 0, False
