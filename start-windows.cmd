@echo off
rem versandzentrale unter Windows starten (Doppelklick). Fenster offen lassen, solange gearbeitet wird.
rem Anderer Port: in der Zeile darunter das "rem " entfernen und die Zahl anpassen.
rem set VZ_PORT=3000
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js fehlt - bitte von https://nodejs.org die LTS-Version installieren. & pause & exit /b 1)
node --disable-warning=ExperimentalWarning server\main.js
pause
