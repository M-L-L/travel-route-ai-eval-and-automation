Option Explicit
Dim fso, shell, scriptDir, nodeScript, fallbackScript, argsStr, i, arg, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeScript = scriptDir & "\send-reminder.mjs"
fallbackScript = scriptDir & "\send-reminder-generic.mjs"
If Not fso.FileExists(nodeScript) Then
    If fso.FileExists(fallbackScript) Then
        nodeScript = fallbackScript
    Else
        WScript.Quit 1
    End If
End If
argsStr = ""
For i = 0 To WScript.Arguments.Count - 1
    arg = WScript.Arguments(i)
    arg = Replace(arg, """", """""")
    argsStr = argsStr & " """ & arg & """"
Next
cmd = "node.exe """ & nodeScript & """" & argsStr
shell.CurrentDirectory = scriptDir
shell.Run cmd, 0, True
