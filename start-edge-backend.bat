@echo off
title VoxFlow Studio - edge-tts Local Backend (localhost:8010)
cd /d "%~dp0"
if not exist "local_backend\.venv\Scripts\python.exe" (
  echo [ERROR] Virtual environment not found at local_backend\.venv
  echo Run: python -m venv local_backend\.venv ^&^& local_backend\.venv\Scripts\pip install edge-tts
  pause
  exit /b 1
)
echo Starting VoxFlow edge-tts Local backend at http://localhost:8010 ...
"local_backend\.venv\Scripts\python.exe" "local_backend\edge_server.py"
pause
