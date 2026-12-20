; FuFumidi 覆盖升级和卸载。安装目录可由用户指定，目录内可能有其他文件。
!include "LogicLib.nsh"

; electron-builder 26 的 installUtil 在提取文件前查找并运行旧卸载器。
; 旧卸载器可能清空整个目录。仅让本次查找落在临时子键，绝不删除现有
; UninstallString，避免取消、断电或强制退出后丢失旧版的卸载入口。
; initMultiUser 仍使用原键。installSection 在最后一次查找后写入正式键。
!ifndef BUILD_UNINSTALLER
Var FuUninstallKey
!macro customInit
  !define FU_REGISTRY_KEY "${UNINSTALL_REGISTRY_KEY}"
  !define /redef UNINSTALL_REGISTRY_KEY "$FuUninstallKey"
  !ifdef UNINSTALL_REGISTRY_KEY_2
    !undef UNINSTALL_REGISTRY_KEY_2
  !endif
  InitPluginsDir
  StrCpy $FuUninstallKey "${FU_REGISTRY_KEY}\InPlace-$PLUGINSDIR"
!macroend

!macro customUnInstallCheck
  ${If} $installMode != "all"
    StrCpy $FuUninstallKey "${FU_REGISTRY_KEY}"
  ${EndIf}
!macroend

; 所有用户安装会再查一次 HKCU。
!macro customUnInstallCheckCurrentUser
  StrCpy $FuUninstallKey "${FU_REGISTRY_KEY}"
!macroend
!endif

; ---------- 2) 卸载首页：把「是否保留数据」做成一个**页面** ----------
; 这一步替换 electron-builder 默认的卸载欢迎页（assistedInstaller.nsh:67-71：
; 定义了 customUnWelcomePage 就不再插 MUI_UNPAGE_WELCOME）。
;
; 为什么不再用 MessageBox（原来的做法）：
;   · 用户看不到自己的数据在哪、多大、删了意味着什么，只有一个是/否；
;   · 只在"数据目录存在"时才弹，等于把最重要的选择藏在一个条件分支后面。
; 现在：默认选中「保留」，写明路径，并把选择交给卸载流程。
;
; ★ 为什么用 $PLUGINSDIR 里的 ini 传值、而不是全局变量：
;   nsis-custom.nsh 在**安装器**那一遍也会被 include，顶层 `Var` 会因为没人引用
;   触发 warning 6001，而 electron-builder 把警告当错误。两个宏各自声明变量、
;   用文件传递，就都避开了。（这也是原文件里 FU_KEEP_DATA 声明在宏内的原因。）
!macro customUnWelcomePage
  UninstPage custom un.fuUnWelcomeCreate un.fuUnWelcomeLeave
!macroend

; 页面本体只在卸载器那一遍里生成（BUILD_UNINSTALLER 由 electron-builder 定义）
!ifdef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include LogicLib.nsh

  Var fuKeepRadioKeep
  Var fuKeepRadioDel

  Function un.fuUnWelcomeCreate
    ; ★ 这里**不能**用 !insertmacro MUI_HEADER_TEXT：electron-builder 把本文件
    ;   放在 MUI2.nsh **之前** include，卸载器那一遍走到这里时该宏还不存在 ——
    ;   实测报 "macro named MUI_HEADER_TEXT not found!"，整个 NSIS 装配直接失败。
    ;   所以标题由本页自己的 label 承担，不依赖 MUI2 的宏。
    InitPluginsDir
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ; ★ 布局（2026-10-14 修 KI-1）：nsDialogs 的静态控件**不会自适应高度**，
    ;   而 100% 宽度下中文每行约 17~19 字 —— 长句必然折行。所以每段按**行数**给高度：
    ;   单行 12u、两行 26u，段间留 4~8u，总高约 116u（对话框可用高度之内）。
    ;   教训：makensis 只查语法，排版必须目视（见 docs/known-issues.md KI-1）。
    ${NSD_CreateLabel} 0 0 100% 12u "卸载 FuFumidi —— 先决定已下载的数据怎么办"
    Pop $1
    ${NSD_CreateLabel} 0 16u 100% 26u "卸载会移除程序文件；下面这些是你自己的数据，删掉不可恢复："
    Pop $R0
    ${NSD_CreateLabel} 0 46u 100% 26u "数据位置（模型 / 声库 / 音色库 / 曲库 / 设置）：$\r$\n$INSTDIR\FuFumidiData"
    Pop $2

    ${NSD_CreateRadioButton} 0 78u 100% 12u "保留我的数据（推荐）—— 重装到同一目录后可继续使用"
    Pop $fuKeepRadioKeep
    ${NSD_CreateRadioButton} 0 94u 100% 12u "一并删除 —— 彻底清空，不可恢复"
    Pop $fuKeepRadioDel
    ${NSD_Check} $fuKeepRadioKeep

    ${IfNot} ${FileExists} "$INSTDIR\FuFumidiData\*.*"
      ${NSD_CreateLabel} 0 110u 100% 12u "（当前安装目录下没有 FuFumidiData，本页选择不会影响任何数据）"
      Pop $3
    ${EndIf}

    nsDialogs::Show
  FunctionEnd

  Function un.fuUnWelcomeLeave
    ; 单选按钮没勾上时默认按「保留」处理 —— 删数据是不可逆的那一侧，
    ; 默认值必须落在可恢复的一侧。
    StrCpy $0 "1"
    ${NSD_GetState} $fuKeepRadioDel $1
    ${If} $1 == ${BST_CHECKED}
      StrCpy $0 "0"
    ${EndIf}
    WriteINIStr "$PLUGINSDIR\fu-uninstall.ini" "uninstall" "keep" "$0"
  FunctionEnd
!endif

; 卸载流程读回页面上的选择。静默卸载（/S）不显示页面 → 文件不存在 → 按「保留」处理。
!macro customUnInstall
  Var /GLOBAL FU_KEEP_DATA
  StrCpy $FU_KEEP_DATA "1"
  ReadINIStr $0 "$PLUGINSDIR\fu-uninstall.ini" "uninstall" "keep"
  ${If} $0 == "0"
    StrCpy $FU_KEEP_DATA "0"
  ${EndIf}
  ${If} $FU_KEEP_DATA == "1"
    DetailPrint "已保留用户数据：$INSTDIR\FuFumidiData"
  ${Else}
    DetailPrint "将连同用户数据一起删除：$INSTDIR\FuFumidiData"
  ${EndIf}
!macroend

; 删除受管理的子树，遇到联接、符号链接或不可读的属性就跳过。
; 仅在卸载器编译这段函数。保留调用者的枚举句柄和当前路径。
!ifdef BUILD_UNINSTALLER
Function un.fuRemoveTree
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  System::Call 'kernel32::GetFileAttributesW(w R0) i.R3'
  IntOp $R3 $R3 & 0x410
  StrCmp $R3 16 0 fu_done
  ClearErrors
  FindFirst $R1 $R2 "$R0\*.*"
  IfErrors fu_done
fu_next:
  StrCmp $R2 "" fu_close
  StrCmp $R2 "." fu_advance
  StrCmp $R2 ".." fu_advance
  System::Call 'kernel32::GetFileAttributesW(w "$R0\$R2") i.R3'
  IntOp $R3 $R3 & 0x410
  ${If} $R3 == 0
    Delete "$R0\$R2"
  ${ElseIf} $R3 == 16
    Push "$R0\$R2"
    Call un.fuRemoveTree
  ${EndIf}
fu_advance:
  FindNext $R1 $R2
  Goto fu_next
fu_close:
  FindClose $R1
  RMDir "$R0"
fu_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!endif

!macro customRemoveFiles
  ${If} ${isUpdated}
    DetailPrint "已保留现有安装目录及用户数据"
  ${Else}
    SetOutPath $TEMP
    ; 按 Windows 解包产物列出程序文件，不能枚举并删除安装目录的所有内容。
    Delete "$INSTDIR\FuFumidi.exe"
    Delete "$INSTDIR\FuFumidi.update.exe"
    Delete "$INSTDIR\LICENSE.electron.txt"
    Delete "$INSTDIR\LICENSES.chromium.html"
    Delete "$INSTDIR\Uninstall FuFumidi.exe"
    Delete "$INSTDIR\chrome_100_percent.pak"
    Delete "$INSTDIR\chrome_200_percent.pak"
    Delete "$INSTDIR\d3dcompiler_47.dll"
    Delete "$INSTDIR\dxcompiler.dll"
    Delete "$INSTDIR\dxil.dll"
    Delete "$INSTDIR\ffmpeg.dll"
    Delete "$INSTDIR\icudtl.dat"
    Delete "$INSTDIR\libEGL.dll"
    Delete "$INSTDIR\libGLESv2.dll"
    Delete "$INSTDIR\resources.pak"
    Delete "$INSTDIR\snapshot_blob.bin"
    Delete "$INSTDIR\uninstallerIcon.ico"
    Delete "$INSTDIR\v8_context_snapshot.bin"
    Delete "$INSTDIR\version"
    Delete "$INSTDIR\vk_swiftshader.dll"
    Delete "$INSTDIR\vk_swiftshader_icd.json"
    Delete "$INSTDIR\vulkan-1.dll"
    Push "$INSTDIR\locales"
    Call un.fuRemoveTree
    Push "$INSTDIR\resources"
    Call un.fuRemoveTree
    ${If} $FU_KEEP_DATA == "0"
      Push "$INSTDIR\FuFumidiData"
      Call un.fuRemoveTree
    ${EndIf}
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
