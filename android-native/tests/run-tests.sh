#!/usr/bin/env bash
# Compiles Logic.java + LogicTest.java on the plain JVM and runs them.
# No Android, no JUnit, no downloads.
set -euo pipefail
cd "$(dirname "$0")"
JAVA_HOME="${JAVA_HOME:-$HOME/workspace/tools/android/jdk-17.0.21.1+2}"
OUT=.build; rm -rf "$OUT"; mkdir -p "$OUT"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -d "$OUT" \
  ../src/com/meetastrangeranywhere/app/Logic.java LogicTest.java
"$JAVA_HOME/bin/java" -cp "$OUT" com.meetastrangeranywhere.app.LogicTest

# Auto-delete by default: keeping chats is explicit opt-in (default off),
# legacy saves purged, toggle-off wipes stored history.
SRC=../src/com/meetastrangeranywhere/app
grep -q 'getBoolean("saveHistory", false)' "$SRC/Store.java"
grep -q 'getBoolean("saveHistory", false)' "$SRC/MainActivity.java"
! grep -rq 'getBoolean("saveHistory", true)' "$SRC"
grep -q 'historyFile.delete()' "$SRC/Store.java"
grep -q 'if (!on) store.deleteAll()' "$SRC/MainActivity.java"
grep -q 'allowBackup="false"' ../AndroidManifest.xml
echo "auto-delete default-off assertions passed"
