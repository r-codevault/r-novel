' launch.vbs - desktop launcher (Windows, hidden console)
' Runs: node <app>/dist/cli.js
'   - service not running: start local service + open default browser
'   - service already running: just open default browser (single instance)
'
' Keep this file ASCII-only: WSH reads .vbs with the system ANSI code page, and
' non-ASCII comments in a LF-only file can swallow the next line (parse/runtime errors).
Option Explicit
Dim fso, sh, scriptDir, appDir, cli, nodeExe, nodeFile, ts, p, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
appDir = fso.GetParentFolderName(scriptDir)
cli = appDir & "\dist\cli.js"
nodeExe = "node"

' Prefer the absolute node.exe path written by install-shortcut.js (independent of PATH)
nodeFile = scriptDir & "\node-path.txt"
If fso.FileExists(nodeFile) Then
  Set ts = fso.OpenTextFile(nodeFile, 1)
  If Not ts.AtEndOfStream Then
    p = Trim(ts.ReadLine())
    If Len(p) > 0 And fso.FileExists(p) Then nodeExe = p
  End If
  ts.Close
End If

' Running node.exe directly via sh.Run can hang on some machines (double-click does nothing).
' Spawning through cmd.exe /c works; cmd waits for node and the hidden window stays hidden.
' cmd /c needs the quoting form: cmd.exe /c ""exe" "args""
cmd = "cmd.exe /c " & Chr(34) & Chr(34) & nodeExe & Chr(34) & " " & Chr(34) & cli & Chr(34) & Chr(34)
sh.Run cmd, 0, False
