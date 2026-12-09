#!/bin/bash
cd "$(dirname "$0")" || exit 1
for p in /opt/homebrew/bin /usr/local/bin; do
  command -v node >/dev/null 2>&1 || { [ -x "$p/node" ] && PATH="$p:$PATH"; }
done
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js(LTS)가 필요합니다. https://nodejs.org 에서 설치한 뒤 다시 실행해 주세요."
  open "https://nodejs.org/ko/download"
  read -r -p "Enter 를 누르면 닫힙니다" _
  exit 1
fi
node server.mjs "$@" || read -r -p "Enter 를 누르면 닫힙니다" _
