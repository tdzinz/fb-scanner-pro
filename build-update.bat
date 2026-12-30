@echo off
chcp 65001 >nul
set TEMP=E:\remotion-tmp
set TMP=E:\remotion-tmp
set npm_config_cache=E:\cache\npm
set ELECTRON_CACHE=E:\cache\electron
cd /d E:\Tools\fb-group-app

echo ========================================================
echo   DONG GOI FILE CAP NHAT NHE (app.asar ~5MB) DE UP GITHUB
echo ========================================================

for /f "delims=" %%v in ('node -p "require('./package.json').version"') do set APP_VER=%%v
echo Phien ban hien tai: v%APP_VER%

npx electron-packager . "FB Group Scanner Pro" --platform=win32 --arch=x64 --out=tmp\build_release --overwrite --icon=assets/app.ico --ignore="^/(backups|data|output|dist|tmp)($|/)" --ignore="start\.bat$" --ignore="build-update\.bat$"

if not exist "E:\Tools\fb-group-app\dist\release_assets" mkdir "E:\Tools\fb-group-app\dist\release_assets"
copy /y "tmp\build_release\FB Group Scanner Pro-win32-x64\resources\app.asar" "dist\release_assets\app.asar" >nul

echo.
echo [OK] Da tao xong file cap nhat:
echo   E:\Tools\fb-group-app\dist\release_assets\app.asar
echo.
echo Buoc tiep theo:
echo   1. Vao GitHub Repo cua ban -^> Releases -^> Create a new release
echo   2. Dat Tag: v%APP_VER%
echo   3. Keo tha file app.asar vao muc Attach binaries -^> Publish release
echo   4. Tat ca may dang dung app se tu hien thong bao cap nhat trong 3 giay!
pause
