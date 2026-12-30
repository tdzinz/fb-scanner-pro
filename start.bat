@echo off
chcp 65001 >nul
set TEMP=E:\remotion-tmp
set TMP=E:\remotion-tmp
set npm_config_cache=E:\cache\npm
set ELECTRON_CACHE=E:\cache\electron
cd /d E:\Tools\fb-group-app
echo Dang mo FB Group Scanner Pro...
npx electron .
