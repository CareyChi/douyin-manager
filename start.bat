@echo off
cd /d "%~dp0"
set NODE=node
if exist node.exe set NODE=.\node.exe
if not exist dist (
  call npm install || exit /b 1
  call npm run build || exit /b 1
)
%NODE% server/index.js --open
if errorlevel 1 pause
