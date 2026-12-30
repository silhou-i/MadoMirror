# electron-builder の標準インストーラーに足す画面と確認。
#   1. すでに入っている版を調べ、更新・入れ直し・古い版への変更のどれになるかを知らせる
#   2. インストール先を選んだあと、実際に入る場所を見せ、書き込めるか確かめる
!include WordFunc.nsh
!include nsDialogs.nsh
!include LogicLib.nsh

!ifndef BUILD_UNINSTALLER
  Var foundVersion   # 入っている版。なければ空
  Var foundDir       # その場所
  Var foundCompare   # 0=同じ 1=このインストーラーが新しい 2=入っている方が新しい
!endif

!macro customInit
  Call findInstalled
!macroend

# すでに入っているときは「誰が使うか」を聞かず、前回と同じ設定で更新する
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} $foundVersion != ""
      ${if} $installMode == "all"
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endif}
    ${endif}
  !endif
!macroend

!macro customWelcomePage
  Function findInstalled
    StrCpy $foundVersion ""
    StrCpy $foundCompare "1"
    ReadRegStr $foundDir SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $foundDir != ""
    ${andIf} ${FileExists} "$foundDir\${APP_EXECUTABLE_FILENAME}"
      ReadRegStr $foundVersion SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    ${endif}
    ${if} $foundVersion != ""
      ${VersionCompare} "${VERSION}" "$foundVersion" $foundCompare
    ${endif}
  FunctionEnd

  Page custom foundPage foundPageLeave

  Function foundPage
    ${if} $foundVersion == ""
    ${orIf} ${UAC_IsInnerInstance}
    ${orIf} ${isUpdated}
      Abort
    ${endif}

    ${if} $foundCompare == "1"
      !insertmacro MUI_HEADER_TEXT "新しいバージョンに更新します" "インストール済みの ${PRODUCT_NAME} が見つかりました。"
      StrCpy $1 "「次へ」を押すと、更新の準備に進みます。設定はそのまま残ります。$\r$\n次の画面で、インストール先を変えることもできます。"
    ${elseif} $foundCompare == "0"
      !insertmacro MUI_HEADER_TEXT "同じバージョンが入っています" "入れ直すか、インストール先を変えることができます。"
      StrCpy $1 "更新の必要はありません。設定はそのまま残ります。$\r$\nうまく動かないときや、場所を変えたいときだけ$\r$\n「次へ」を押してください。"
    ${else}
      !insertmacro MUI_HEADER_TEXT "より新しいバージョンが入っています" "このインストーラーの方が古いバージョンです。"
      StrCpy $1 "続けると古いバージョンに戻ります。$\r$\nふつうは「キャンセル」を押してください。"
    ${endif}

    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0u 4u 300u 12u "入っているバージョン: $foundVersion"
    Pop $0
    ${NSD_CreateLabel} 0u 18u 300u 12u "このインストーラー: ${VERSION}"
    Pop $0
    ${NSD_CreateLabel} 0u 38u 300u 10u "今の場所:"
    Pop $0
    ${NSD_CreateText} 0u 49u 300u 13u "$foundDir"
    Pop $0
    SendMessage $0 ${EM_SETREADONLY} 1 0
    ${NSD_CreateLabel} 0u 74u 300u 40u "$1"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function foundPageLeave
    ${if} $foundCompare == "2"
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$foundVersion から、古い ${VERSION} に戻します。続けますか？" IDYES +2
      Abort
    ${endif}
  FunctionEnd
!macroend

!macro customPageAfterChangeDir
  Page custom confirmPage confirmPageLeave

  # 選ばれた場所の中に、必ず専用の「${APP_FILENAME}」フォルダーを作る。
  # アンインストール時はこのフォルダーごと消すので、ほかのファイルと混ぜない。
  Function confirmPage
    ${if} ${isUpdated}
      Abort
    ${endif}
    Call findInstalled

    ${if} $INSTDIR != $foundDir
      ${GetFileName} "$INSTDIR" $0
      ${if} $0 == "${APP_FILENAME}"
        ${GetParent} "$INSTDIR" $INSTDIR
      ${endif}
      StrCpy $0 $INSTDIR 1 -1
      ${if} $0 == "\"
        StrCpy $INSTDIR $INSTDIR -1
      ${endif}
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${endif}

    GetDlgItem $2 $HWNDPARENT 1
    ${if} $foundVersion == ""
      !insertmacro MUI_HEADER_TEXT "インストール内容の確認" "この内容でよければ「インストール」を押してください。"
      StrCpy $1 "${PRODUCT_NAME} ${VERSION} を新しく入れます。"
      SendMessage $2 ${WM_SETTEXT} 0 "STR:インストール"
    ${elseif} $foundCompare == "1"
      !insertmacro MUI_HEADER_TEXT "更新内容の確認" "この内容でよければ「更新」を押してください。"
      StrCpy $1 "${PRODUCT_NAME} を $foundVersion から ${VERSION} に更新します。"
      SendMessage $2 ${WM_SETTEXT} 0 "STR:更新"
    ${else}
      !insertmacro MUI_HEADER_TEXT "インストール内容の確認" "この内容でよければ「インストール」を押してください。"
      StrCpy $1 "${PRODUCT_NAME} $foundVersion を消して、${VERSION} を入れます。"
      SendMessage $2 ${WM_SETTEXT} 0 "STR:インストール"
    ${endif}

    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0u 4u 300u 12u "$1"
    Pop $0
    ${NSD_CreateLabel} 0u 26u 300u 10u "インストール先:"
    Pop $0
    ${NSD_CreateText} 0u 37u 300u 13u "$INSTDIR"
    Pop $0
    SendMessage $0 ${EM_SETREADONLY} 1 0
    ${if} $foundVersion != ""
    ${andIf} $INSTDIR != $foundDir
      ${NSD_CreateLabel} 0u 62u 300u 10u "今の場所（ここからは削除します）:"
      Pop $0
      ${NSD_CreateText} 0u 73u 300u 13u "$foundDir"
      Pop $0
      SendMessage $0 ${EM_SETREADONLY} 1 0
    ${endif}
    ${NSD_CreateLabel} 0u 100u 300u 30u "${PRODUCT_NAME} が開いている場合は、先に閉じてください。"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function confirmPageLeave
    # 関係のないファイルが入ったフォルダーは使わない
    ${if} $INSTDIR != $foundDir
    ${andIf} ${FileExists} "$INSTDIR\*.*"
    ${andIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${DirState} "$INSTDIR" $0
      ${if} $0 == "1"
        MessageBox MB_OK|MB_ICONEXCLAMATION "このフォルダーには、ほかのファイルが入っています。$\r$\n$INSTDIR$\r$\n$\r$\n「戻る」を押して、別の場所を選んでください。"
        Abort
      ${endif}
    ${endif}

    StrCpy $3 "0"
    ${ifNot} ${FileExists} "$INSTDIR\*.*"
      StrCpy $3 "1"
    ${endif}
    ClearErrors
    CreateDirectory "$INSTDIR"
    ${ifNot} ${Errors}
      FileOpen $0 "$INSTDIR\.write-test" w
      ${ifNot} ${Errors}
        FileClose $0
        Delete "$INSTDIR\.write-test"
        ClearErrors
        StrCpy $4 "ok"
      ${else}
        StrCpy $4 "ng"
      ${endif}
      ${if} $3 == "1"
        RMDir "$INSTDIR"
      ${endif}
    ${else}
      StrCpy $4 "ng"
    ${endif}
    ClearErrors
    ${if} $4 != "ok"
      MessageBox MB_OK|MB_ICONEXCLAMATION "この場所には書き込めません。$\r$\n$INSTDIR$\r$\n$\r$\n「戻る」を押して、別の場所を選んでください。"
      Abort
    ${endif}
  FunctionEnd
!macroend
