' Starts the intercom panel without a console window and opens it in the browser.
' If the panel is already running, it just opens the browser.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
On Error Resume Next
sh.Run "node """ & dir & "\server.js""", 0, False
If Err.Number <> 0 Then
  MsgBox "Node.js not found. Install it from https://nodejs.org and try again.", 16, "Intercom panel"
  WScript.Quit
End If
On Error GoTo 0
WScript.Sleep 1500
sh.Run "http://localhost:8080"
