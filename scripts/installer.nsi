!include "MUI2.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "v0.1.0-preview"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\release\CrewDeck-setup.exe"
!endif

!define APP_NAME "CrewDeck"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\CrewDeck"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
Unicode True
RequestExecutionLevel user
SetCompressor /SOLID lzma
InstallDir "$LOCALAPPDATA\Programs\CrewDeck"
InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"

!define MUI_ICON "..\assets\crewdeck.ico"
!define MUI_UNICON "..\assets\crewdeck.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\CrewDeck.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Mở CrewDeck ngay"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "CrewDeck" SecMain
  SetOutPath "$INSTDIR"
  File /r "..\release\CrewDeck-win-x64\*.*"

  CreateDirectory "$SMPROGRAMS\CrewDeck"
  CreateShortcut "$SMPROGRAMS\CrewDeck\CrewDeck.lnk" "$INSTDIR\CrewDeck.exe" "" "$INSTDIR\CrewDeck.exe" 0
  CreateShortcut "$SMPROGRAMS\CrewDeck\Uninstall CrewDeck.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\Uninstall.exe" 0
  CreateShortcut "$DESKTOP\CrewDeck.lnk" "$INSTDIR\CrewDeck.exe" "" "$INSTDIR\CrewDeck.exe" 0

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "mm4you"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\CrewDeck.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\CrewDeck.lnk"
  RMDir /r "$SMPROGRAMS\CrewDeck"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  Delete "$INSTDIR\CrewDeck.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
