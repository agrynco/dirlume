!define DIRLUME_REVEAL_COMMAND '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --reveal-path $\"%1$\"'
!define DIRLUME_OPEN_WITH '${BUNDLEID}.Reveal'

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\${DIRLUME_OPEN_WITH}" "" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\${DIRLUME_OPEN_WITH}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\${DIRLUME_OPEN_WITH}\shell\open\command" "" "${DIRLUME_REVEAL_COMMAND}"
  WriteRegStr SHCTX "Software\Classes\.txt\OpenWithProgids" "${DIRLUME_OPEN_WITH}" ""
  WriteRegStr SHCTX "Software\Classes\.zip\OpenWithProgids" "${DIRLUME_OPEN_WITH}" ""
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${BUNDLEID}" "" "Open in ${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${BUNDLEID}" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${BUNDLEID}\command" "" "${DIRLUME_REVEAL_COMMAND}"
  !if "${BUNDLEID}" == "io.github.agrynco.dirlume"
    WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
    WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "${DIRLUME_REVEAL_COMMAND}"
    WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".txt" ""
    WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".zip" ""
  !endif
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Push $0
  ReadRegStr $0 SHCTX "Software\Classes\${DIRLUME_OPEN_WITH}\shell\open\command" ""
  ${If} $0 == "${DIRLUME_REVEAL_COMMAND}"
    DeleteRegValue SHCTX "Software\Classes\.txt\OpenWithProgids" "${DIRLUME_OPEN_WITH}"
    DeleteRegValue SHCTX "Software\Classes\.zip\OpenWithProgids" "${DIRLUME_OPEN_WITH}"
    DeleteRegKey SHCTX "Software\Classes\${DIRLUME_OPEN_WITH}"
  ${EndIf}
  ReadRegStr $0 SHCTX "Software\Classes\Directory\shell\${BUNDLEID}\command" ""
  ${If} $0 == "${DIRLUME_REVEAL_COMMAND}"
    DeleteRegKey SHCTX "Software\Classes\Directory\shell\${BUNDLEID}"
  ${EndIf}
  !if "${BUNDLEID}" == "io.github.agrynco.dirlume"
    ReadRegStr $0 SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" ""
    ${If} $0 == "${DIRLUME_REVEAL_COMMAND}"
      DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    ${EndIf}
  !endif
  Pop $0
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
