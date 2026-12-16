' launch.vbs — 桌面图标启动器(Windows, 隐藏黑框)
' 由 wscript.exe 执行: 用 node 启动本地服务 dist/cli.js
'  - 服务已在运行: cli.js 会直接打开默认浏览器并退出(单实例)
'  - 服务未运行: 启动本地服务并打开默认浏览器
Option Explicit
Dim fso, sh, scriptDir, appDir, cli, nodeExe, nodeFile, ts, p, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
appDir = fso.GetParentFolderName(scriptDir)
cli = appDir & "\dist\cli.js"
nodeExe = "node"

' 安装器写入的 node 绝对路径优先(不依赖 PATH); 文件不存在时回退到 PATH 里的 node
nodeFile = scriptDir & "\node-path.txt"
If fso.FileExists(nodeFile) Then
  Set ts = fso.OpenTextFile(nodeFile, 1)
  If Not ts.AtEndOfStream Then
    p = Trim(ts.ReadLine())
    If Len(p) > 0 And fso.FileExists(p) Then nodeExe = p
  End If
  ts.Close
End If

cmd = """" & nodeExe & """ """ & cli & """"
sh.Run cmd, 0, False
