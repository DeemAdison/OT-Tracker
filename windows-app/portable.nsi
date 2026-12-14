Unicode True

!define PRODUCT_NAME "ระบบบันทึกและคำนวณเงิน OT"
!define PRODUCT_NAME_EN "OT_Tracker"
!define PRODUCT_VERSION "1.0.0.0"
!define PRODUCT_PUBLISHER "DIP"

Name "${PRODUCT_NAME}"
OutFile "../OT_Tracker.exe"
RequestExecutionLevel user
SilentInstall silent
SetCompressor /SOLID lzma
Icon "app.ico"

; Version Information for Windows Explorer & Defender Trust
VIProductVersion "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=1054 "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey /LANG=1054 "Comments" "ระบบบันทึกและคำนวณข้อมูลการทำงานล่วงเวลาส่วนบุคคล"
VIAddVersionKey /LANG=1054 "CompanyName" "${PRODUCT_PUBLISHER}"
VIAddVersionKey /LANG=1054 "LegalCopyright" "Copyright (C) 2026 ${PRODUCT_PUBLISHER}"
VIAddVersionKey /LANG=1054 "FileDescription" "${PRODUCT_NAME}"
VIAddVersionKey /LANG=1054 "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=1054 "ProductVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=1054 "OriginalFilename" "OT_Tracker.exe"

VIAddVersionKey /LANG=1033 "ProductName" "OT Tracker"
VIAddVersionKey /LANG=1033 "Comments" "Personal OT Management & Tracker"
VIAddVersionKey /LANG=1033 "CompanyName" "${PRODUCT_PUBLISHER}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright (C) 2026 ${PRODUCT_PUBLISHER}"
VIAddVersionKey /LANG=1033 "FileDescription" "Personal OT Tracker"
VIAddVersionKey /LANG=1033 "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=1033 "OriginalFilename" "OT_Tracker.exe"

Section "Main"
  SetOutPath "$LOCALAPPDATA\Programs\${PRODUCT_NAME_EN}"
  SetOverwrite on

  ; Core Launchers and Scripts (Pure ASCII names)
  File "OT-Tracker.bat"
  File "OT-Tracker.vbs"
  File "server.ps1"
  File "app.ico"

  ; Web Application Assets (clean old hashed files before extracting new build)
  RMDir /r "$LOCALAPPDATA\Programs\${PRODUCT_NAME_EN}\dist"
  SetOutPath "$LOCALAPPDATA\Programs\${PRODUCT_NAME_EN}\dist"
  File /r "dist\*.*"

  ; Clear any older OTA overlay folder so newly downloaded portable exe takes effect immediately (never touches ot_database.json)
  RMDir /r "$LOCALAPPDATA\OT_Tracker\web-dist"
  RMDir /r "$LOCALAPPDATA\OT_Tracker\web-dist-prev"
  Delete "$LOCALAPPDATA\OT_Tracker\ota_pending.txt"

  ; Launch Immediately
  SetOutPath "$LOCALAPPDATA\Programs\${PRODUCT_NAME_EN}"
  ExecShell "" "$LOCALAPPDATA\Programs\${PRODUCT_NAME_EN}\OT-Tracker.vbs"
SectionEnd
