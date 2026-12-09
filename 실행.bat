@echo off
cd /d "%~dp0"
title contest-board
node server.mjs || pause
