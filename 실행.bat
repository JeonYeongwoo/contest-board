@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 공모전·교육 모아보기 (이 창을 닫으면 종료)
node server.mjs || pause
