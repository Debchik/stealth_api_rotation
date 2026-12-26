Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "WinVer.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
Var UpdateMode

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Artemio"

Name "${APP_NAME}"
OutFile "${SETUP_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Artemio"
VIProductVersion "${FILE_VERSION}"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Setup for Windows x64"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (c) Artem Vasilyev"

!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\app\artemio.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_LANGUAGE "Spanish"
!insertmacro MUI_LANGUAGE "French"
!insertmacro MUI_LANGUAGE "German"
!insertmacro MUI_LANGUAGE "Italian"
!insertmacro MUI_LANGUAGE "PortugueseBR"

LangString UnsupportedWindows ${LANG_ENGLISH} "This setup requires 64-bit Windows 10 or later."
LangString UnsupportedWindows ${LANG_RUSSIAN} "Для установки нужна 64-разрядная Windows 10 или новее."
LangString UnsupportedWindows ${LANG_SPANISH} "La instalación requiere Windows de 64 bits, versión 10 o posterior."
LangString UnsupportedWindows ${LANG_FRENCH} "L’installation nécessite Windows 64 bits, version 10 ou ultérieure."
LangString UnsupportedWindows ${LANG_GERMAN} "Für die Installation ist eine 64-Bit-Version von Windows 10 oder neuer erforderlich."
LangString UnsupportedWindows ${LANG_ITALIAN} "L’installazione richiede Windows a 64 bit, versione 10 o successiva."
LangString UnsupportedWindows ${LANG_PORTUGUESEBR} "A instalação requer o Windows de 64 bits, versão 10 ou posterior."

LangString CloseArtemio ${LANG_ENGLISH} "Close ${APP_NAME} from the notification area and try again."
LangString CloseArtemio ${LANG_RUSSIAN} "Закройте ${APP_NAME} через значок в области уведомлений и повторите попытку."
LangString CloseArtemio ${LANG_SPANISH} "Cierra ${APP_NAME} desde el área de notificación e inténtalo de nuevo."
LangString CloseArtemio ${LANG_FRENCH} "Fermez ${APP_NAME} depuis la zone de notification et réessayez."
LangString CloseArtemio ${LANG_GERMAN} "Beenden Sie ${APP_NAME} über das Symbol im Infobereich und versuchen Sie es erneut."
LangString CloseArtemio ${LANG_ITALIAN} "Chiudi ${APP_NAME} dall’area di notifica e riprova."
LangString CloseArtemio ${LANG_PORTUGUESEBR} "Feche o ${APP_NAME} pela área de notificação e tente novamente."

LangString SetupFailed ${LANG_ENGLISH} "Setup could not write the program files. Check the available disk space and try again."
LangString SetupFailed ${LANG_RUSSIAN} "Не удалось записать файлы программы. Проверьте свободное место на диске и повторите попытку."
LangString SetupFailed ${LANG_SPANISH} "No se pudieron guardar los archivos del programa. Comprueba el espacio libre en el disco e inténtalo de nuevo."
LangString SetupFailed ${LANG_FRENCH} "Impossible d’écrire les fichiers du programme. Vérifiez l’espace disque disponible et réessayez."
LangString SetupFailed ${LANG_GERMAN} "Die Programmdateien konnten nicht geschrieben werden. Prüfen Sie den freien Speicherplatz und versuchen Sie es erneut."
LangString SetupFailed ${LANG_ITALIAN} "Impossibile scrivere i file del programma. Controlla lo spazio disponibile su disco e riprova."
LangString SetupFailed ${LANG_PORTUGUESEBR} "Não foi possível gravar os arquivos do programa. Confira o espaço livre em disco e tente novamente."

LangString BusyInstaller ${LANG_ENGLISH} "Another ${APP_NAME} installation or uninstallation is running."
LangString BusyInstaller ${LANG_RUSSIAN} "Установка или удаление ${APP_NAME} уже выполняется."
LangString BusyInstaller ${LANG_SPANISH} "Ya hay una instalación o desinstalación de ${APP_NAME} en curso."
LangString BusyInstaller ${LANG_FRENCH} "Une installation ou une désinstallation d’${APP_NAME} est déjà en cours."
LangString BusyInstaller ${LANG_GERMAN} "Eine Installation oder Deinstallation von ${APP_NAME} läuft bereits."
LangString BusyInstaller ${LANG_ITALIAN} "È già in corso un’installazione o una disinstallazione di ${APP_NAME}."
LangString BusyInstaller ${LANG_PORTUGUESEBR} "Já há uma instalação ou desinstalação do ${APP_NAME} em andamento."

!macro AcquireSetupLock
  System::Call 'kernel32::CreateMutexW(p0,i0,w "Local\Artemio.Setup") p.r0 ?e'
  Pop $1
  ${If} $0 == 0
  ${OrIf} $1 == 183
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(BusyInstaller)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend

!macro RequireClosed
  ${If} ${FileExists} "$INSTDIR\app\artemio.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\app\artemio.exe" a
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(CloseArtemio)" /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
    FileClose $0
  ${EndIf}
!macroend

!macro RemoveDirectory DIRECTORY FAILURE
  ${If} ${FileExists} "${DIRECTORY}\*.*"
    ClearErrors
    RMDir /r "${DIRECTORY}"
    IfErrors ${FAILURE}
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "$(UnsupportedWindows)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Artemio"
  !insertmacro AcquireSetupLock
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/ARTEMIOUPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
    ClearErrors
    ${GetOptions} $R0 "/NORESTART" $R1
    ${IfNot} ${Errors}
      StrCpy $UpdateMode 2
    ${EndIf}
    StrCpy $R0 60
    wait_for_exit:
    Sleep 500
    ClearErrors
    FileOpen $R1 "$INSTDIR\app\artemio.exe" a
    ${If} ${Errors}
      IntOp $R0 $R0 - 1
      IntCmp $R0 0 update_timeout update_timeout wait_for_exit
      update_timeout:
      SetErrorLevel 1
      Abort
    ${EndIf}
    FileClose $R1
  ${EndIf}
FunctionEnd

Section "${APP_NAME}"
  !insertmacro RequireClosed
  ; Recover the previous copy after an interrupted replacement.
  ${If} ${FileExists} "$INSTDIR\app.old\artemio.exe"
  ${AndIfNot} ${FileExists} "$INSTDIR\app\artemio.exe"
    ClearErrors
    Rename "$INSTDIR\app.old" "$INSTDIR\app"
    IfErrors install_failed
  ${EndIf}
  !insertmacro RemoveDirectory "$INSTDIR\app.new" install_failed
  !insertmacro RemoveDirectory "$INSTDIR\app.old" install_failed
  ClearErrors
  SetOutPath "$INSTDIR\app.new"
  File /r "${APP_SOURCE}\*"
  SetOutPath "$INSTDIR"
  IfErrors install_failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors install_failed

  ${If} ${FileExists} "$INSTDIR\app\artemio.exe"
    Rename "$INSTDIR\app" "$INSTDIR\app.old"
    IfErrors install_failed
  ${EndIf}
  Rename "$INSTDIR\app.new" "$INSTDIR\app"
  IfErrors 0 installed
  ${If} ${FileExists} "$INSTDIR\app.old\artemio.exe"
    Rename "$INSTDIR\app.old" "$INSTDIR\app"
  ${EndIf}
  Goto install_failed

installed:
  RMDir /r "$INSTDIR\app.old"
  SetOutPath "$INSTDIR\app"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\app\artemio.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\app\artemio.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${If} $UpdateMode == 1
    Exec '"$INSTDIR\app\artemio.exe"'
  ${EndIf}
  Goto finished

install_failed:
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\app.new"
  MessageBox MB_OK|MB_ICONSTOP "$(SetupFailed)" /SD IDOK
  SetErrorLevel 1
  Abort
finished:
SectionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Artemio"
  !insertmacro AcquireSetupLock
FunctionEnd

Section "Uninstall"
  !insertmacro RequireClosed
  SetOutPath "$TEMP"
  !insertmacro RemoveDirectory "$INSTDIR\app.new" uninstall_failed
  !insertmacro RemoveDirectory "$INSTDIR\app.old" uninstall_failed
  !insertmacro RemoveDirectory "$INSTDIR\app" uninstall_failed
  Delete "$SMPROGRAMS\${APP_NAME}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto uninstall_finished

uninstall_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "$(CloseArtemio)" /SD IDOK
  SetErrorLevel 1
  Abort
uninstall_finished:
SectionEnd
