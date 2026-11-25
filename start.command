#!/bin/bash
# 双击运行：启动《晨光之海》联机服务器，并在浏览器中打开
cd "$(dirname "$0")"

# 找 Node.js（需要 18 或更高版本）
NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.workbuddy/binaries/node/versions/*/bin/node; do
    [ -x "$p" ] && NODE="$p" && break
  done
fi
if [ -z "$NODE" ]; then
  echo ""
  echo "  没有找到 Node.js，联机服务器无法启动。"
  echo "  请先安装 Node.js（https://nodejs.org，18 或以上），再双击本文件。"
  echo "  现在以单人模式打开……"
  PORT=8765
  ( sleep 1; open "http://localhost:$PORT" ) &
  python3 -m http.server $PORT --bind 127.0.0.1
  exit
fi

PORT=8765
while lsof -i :$PORT >/dev/null 2>&1; do PORT=$((PORT+1)); done
( sleep 1; open "http://localhost:$PORT" ) &
# HOST=0.0.0.0：同一局域网（同一 Wi-Fi）的朋友也能通过下面打印的地址加入
HOST=0.0.0.0 PORT=$PORT PORT_STRICT=1 "$NODE" server.mjs
