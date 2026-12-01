@echo off
chcp 65001 >nul
cd /d "%~dp0"
title ปลดล็อกระบบบันทึกและคำนวณเงิน OT

echo ========================================================
echo  กำลังปลดล็อกการแจ้งเตือนความปลอดภัย Windows...
echo ========================================================

powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -Path '%~dp0' -Recurse | Unblock-File" >nul 2>&1

echo ปลดล็อกเรียบร้อยแล้ว! กำลังเปิดโปรแกรม OT Tracker...
call "%~dp0OT-Tracker.bat"
