@echo off
echo Stopping SAFE System...
taskkill /F /IM node.exe
taskkill /F /IM cloudflared.exe
net stop mosquitto
echo Done!
pause