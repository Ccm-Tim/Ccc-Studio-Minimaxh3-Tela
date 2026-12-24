# -*- coding: utf-8 -*-
"""Generate the two windowless VBS launchers as UTF-16 LE (wscript-native).

Run: runtime/python.exe scripts/make_vbs.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEGACY_DIR = ROOT / "旧启动器（备用）"

# sentinels: @Q@ -> escaped quote ("") in VBS, @BS@ -> backslash, @ARG@ -> cli arg
TEMPLATE = """' @TITLE@启动器（路径相对本文件，任意机器/盘符可用）
' 双击即开；无控制台窗口。
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
script_dir = fso.GetParentFolderName(WScript.ScriptFullName)
root = fso.GetParentFolderName(script_dir)
pyw = root & "@BS@runtime@BS@pythonw.exe"

If Not fso.FileExists(pyw) Then
    MsgBox "未找到 runtime@BS@pythonw.exe" & vbCrLf & vbCrLf & "请确认整个文件夹已完整解压，详见文件夹内《使用说明.txt》", 16, "@TITLE@"
    WScript.Quit 1
End If

sh.CurrentDirectory = root
sh.Run Chr(34) & pyw & Chr(34) & " " & Chr(34) & root & "@BS@launcher.pyw" & Chr(34) & " @ARG@", 0, False
"""


def build(title: str, arg: str) -> str:
    body = (TEMPLATE
            .replace("@TITLE@", title)
            .replace("@Q@", '""""')
            .replace("@BS@", chr(92))
            .replace("@ARG@", arg))
    return body.replace("\n", "\r\n")


LEGACY_DIR.mkdir(parents=True, exist_ok=True)
# write bytes manually: encoding="utf-16" adds its own BOM and (on Windows)
# translates newlines again, which previously produced a double BOM and
# doubled CRs that WSH silently refused to execute.
for filename, text in (("打开-完整WebUI.vbs", build("旧WebUI ", "webui")),
                       ("打开-项目工作台.vbs", build("Ccc Studio ", "studio"))):
    (LEGACY_DIR / filename).write_bytes(b"\xff\xfe" + text.encode("utf-16-le"))
print("vbs written (utf-16 le)")
