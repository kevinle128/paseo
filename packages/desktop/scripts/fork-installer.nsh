; Keep Paseo.exe and the Electron profile name, but isolate the install directory.
!define /redef APP_FILENAME "Paseo MF"

!ifndef BUILD_UNINSTALLER
  !include "StrFunc.nsh"
  ${StrStr}
  !define LEGACY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ca8eee31-e786-591a-8405-a3710823b93a"
  Var legacyForkKey
  !define UNINSTALL_REGISTRY_KEY_2 "$legacyForkKey"

  ; The builder checks both hives during a machine install. Never pass it an
  ; upstream uninstaller, even if the other hive contains a fork.
  !macro checkLegacyFork ROOT
    ReadRegStr $0 ${ROOT} "${LEGACY_KEY}" UninstallString
    ${If} $0 != ""
      ReadRegStr $0 ${ROOT} "${LEGACY_KEY}" DisplayVersion
      ${StrStr} $1 $0 "-mf."
      ${StrStr} $2 $0 ".mf."
      ${StrStr} $3 $0 "-canary."
      ${If} $1 == ""
      ${AndIf} $2 == ""
      ${AndIf} $3 == ""
        StrCpy $legacyForkKey "${UNINSTALL_REGISTRY_KEY}"
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customInit
    StrCpy $legacyForkKey "${LEGACY_KEY}"
    !insertmacro checkLegacyFork HKCU
    !insertmacro checkLegacyFork HKLM
    ${If} $legacyForkKey == "${LEGACY_KEY}"
    ${AndIf} $hasPerUserInstallation == "0"
    ${AndIf} ${isUpdated}
      ReadRegStr $0 HKLM "${LEGACY_KEY}" UninstallString
      ${If} $0 != ""
        StrCpy $hasPerMachineInstallation "1"
      ${EndIf}
    ${EndIf}
    ClearErrors
  !macroend
!endif
