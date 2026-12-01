#!/bin/bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
PROJECT_DIR="$( dirname "$DIR" )"
MAKENSIS="${MAKENSIS:-$(command -v makensis || echo /opt/homebrew/bin/makensis)}"

echo "=========================================="
echo " Building Windows Packages: OT_Tracker.exe + OT_Tracker_Setup.exe + Zip"
echo "=========================================="

# 1. Build Vue 3 Frontend
echo "[1/5] Building Vue 3 Frontend..."
cd "$PROJECT_DIR"
npm run build

# 2. Sync to windows-app/dist (clean all bundled installers and macOS metadata)
echo "[2/5] Updating Windows Assets..."
rm -rf "$DIR/dist"
cp -R "$PROJECT_DIR/dist" "$DIR/dist"
rm -f "$DIR/dist/"*.zip "$DIR/dist/"*.exe "$DIR/dist/"*.pkg 2>/dev/null || true
find "$DIR/dist" -name ".DS_Store" -delete 2>/dev/null || true

# 3. Compile Portable Single-File Executable (Zero-Install)
echo "[3/5] Compiling Portable Executable (OT_Tracker.exe)..."
cd "$DIR"
"$MAKENSIS" portable.nsi

# 4. Compile NSIS Installer (.exe)
echo "[4/5] Compiling NSIS Installer (OT_Tracker_Setup.exe)..."
"$MAKENSIS" installer.nsi

# 5. Assemble Clean Windows Distribution Zip (no stale assets, no .DS_Store, no .pkg)
echo "[5/5] Building OT_Tracker_Windows.zip and syncing public/..."
STAGE_DIR="$PROJECT_DIR/scratch/win-zip-stage"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR"

cp "$PROJECT_DIR/OT_Tracker.exe" "$STAGE_DIR/"
cp "$PROJECT_DIR/OT_Tracker_Setup.exe" "$STAGE_DIR/"
cp "$DIR/OT-Tracker.bat" "$STAGE_DIR/"
cp "$DIR/OT-Tracker.vbs" "$STAGE_DIR/"
cp "$DIR/server.ps1" "$STAGE_DIR/"
cp "$DIR/app.ico" "$STAGE_DIR/"
cp "$DIR/README_WINDOWS.txt" "$STAGE_DIR/"
cp "$DIR/ติดตั้งโปรแกรม (Install).bat" "$STAGE_DIR/"
cp "$DIR/ถอนการติดตั้ง (Uninstall).bat" "$STAGE_DIR/"
cp "$DIR/ปลดล็อกและเปิดโปรแกรม.bat" "$STAGE_DIR/"
cp -R "$DIR/dist" "$STAGE_DIR/dist"
find "$STAGE_DIR" -name ".DS_Store" -delete 2>/dev/null || true

rm -f "$PROJECT_DIR/OT_Tracker_Windows.zip"
(cd "$STAGE_DIR" && zip -r -q "$PROJECT_DIR/OT_Tracker_Windows.zip" .)
rm -rf "$STAGE_DIR"

cp "$PROJECT_DIR/OT_Tracker.exe" "$PROJECT_DIR/public/OT_Tracker.exe"
cp "$PROJECT_DIR/OT_Tracker_Setup.exe" "$PROJECT_DIR/public/OT_Tracker_Setup.exe"
cp "$PROJECT_DIR/OT_Tracker_Windows.zip" "$PROJECT_DIR/public/OT_Tracker_Windows.zip"

echo "=========================================="
echo " SUCCESS! Windows Packages built at:"
echo " 1. Portable:  $PROJECT_DIR/OT_Tracker.exe"
echo " 2. Installer: $PROJECT_DIR/OT_Tracker_Setup.exe"
echo " 3. Zip:       $PROJECT_DIR/OT_Tracker_Windows.zip"
echo "=========================================="
