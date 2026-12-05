' Runs "node relay.js flush" with no window. Used by the "Relay flush" scheduled task.
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
CreateObject("WScript.Shell").Run "node """ & root & "\relay.js"" flush", 0, False
