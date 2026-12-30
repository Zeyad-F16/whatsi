#!/bin/bash
# شاشة الـ VNC: بكلمة سر (/root/.vnc/whatsi-passwd) وعلى الجهاز بس، والدخول من برة عن طريق Nginx (/vnc/) بكلمة سر تانية.
killall -9 Xvfb x11vnc websockify openbox 2>/dev/null
pkill -9 -f "/root/whatsi/whatsi/node_modules/.bin/electron" 2>/dev/null
pkill -9 -f "electron ." 2>/dev/null
sleep 1
rm -rf /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp -ac +extension GLX +render -noreset &
sleep 2
which openbox >/dev/null 2>&1 && openbox --display :99 &
x11vnc -display :99 -rfbauth /root/.vnc/whatsi-passwd -localhost -noipv6 -shared -forever -rfbport 5900 > /dev/null 2>&1 &
websockify --web=/usr/share/novnc/ 127.0.0.1:6080 127.0.0.1:5900 > /dev/null 2>&1 &
sleep 1
cd /root/whatsi/whatsi
export DISPLAY=:99
exec npx electron . --no-sandbox --disable-gpu --disable-software-rasterizer --disable-dev-shm-usage
