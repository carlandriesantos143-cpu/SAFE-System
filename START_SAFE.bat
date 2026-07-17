@echo off
echo Starting SAFE System...
net start mosquitto
timeout /t 2
start "" "C:\Program Files\nodejs\node.exe" "C:\SAFE\server\api.js"
timeout /t 2
start "" node-red
timeout /t 3
start "" "C:\SAFE\cloudflared.exe" tunnel run safe-system
echo Done! Dashboard: http://localhost:8080
pause