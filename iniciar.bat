@echo off
chcp 65001 >nul
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=

if exist ".\dist\PokeQuad-Deck-Portable.exe" (
  start "" ".\dist\PokeQuad-Deck-Portable.exe"
  exit /b 0
)

if not exist ".\node_modules\electron\dist\electron.exe" (
  echo [PokeQuad Deck] Dependencias de desenvolvimento nao encontradas nesta pasta.
  where npm.cmd >nul 2>nul
  if %ERRORLEVEL% EQU 0 (
    echo Instalando dependencias automaticamente via npm...
    call npm.cmd install --no-audit --no-fund
  ) else (
    echo.
    echo Para rodar sem instalar Node.js, baixe o arquivo pronto "PokeQuad-Deck-Portable.exe"
    echo na aba Releases do GitHub: https://github.com/Jotasiete7/PokeQuad-Deck/releases
    echo.
    pause
    exit /b 1
  )
)

start "" ".\node_modules\electron\dist\electron.exe" .
