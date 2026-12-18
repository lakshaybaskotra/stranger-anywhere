#!/usr/bin/env bash
# Builds the native app's debug APK with the Android SDK build-tools
# directly. No Gradle, no AndroidX, no dependencies: a handful of Java
# files and one JSON asset do not need a build system that downloads half
# a gigabyte. Needs a JDK 17+ and SDK platform + build-tools, both already
# under ~/workspace/tools/android/ on this machine.
#
# Output: stranger-anywhere-native-debug.apk (debug key, not for Play Store)
set -euo pipefail
cd "$(dirname "$0")"
JAVA_HOME="${JAVA_HOME:-$HOME/workspace/tools/android/jdk-17.0.21.1+2}"
export JAVA_HOME; export PATH="$JAVA_HOME/bin:$PATH"
SDK="${ANDROID_SDK_ROOT:-$HOME/workspace/tools/android/sdk}"
BT=$(ls -d "$SDK"/build-tools/*/ | head -1)
ANDROID_JAR=$(ls "$SDK"/platforms/*/android.jar | head -1)
OUT=build; rm -rf "$OUT"; mkdir -p "$OUT"/{classes,dex,res}
APK=stranger-anywhere-native-debug.apk
echo "JDK: $JAVA_HOME"; echo "SDK: $SDK"

"$BT/aapt2" compile --dir res -o "$OUT/res/res.zip"
# -A assets: strings.json rides inside the APK (the WebView build had no
# assets, so this is the one structural difference from ../android/).
"$BT/aapt2" link -o "$OUT/base.apk" -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml --java "$OUT" -A assets "$OUT/res/res.zip"
# Compile app sources plus the generated R.java, so code may reference R.
# UTF-8 explicit: Logic.java carries literal tick characters.
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 17 -target 17 -Xlint:-options \
  -classpath "$ANDROID_JAR" -d "$OUT/classes" \
  $(find src -name '*.java') $(find "$OUT" -name 'R.java')
"$BT/d8" --lib "$ANDROID_JAR" --min-api 26 --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q ../unsigned.apk classes.dex)
"$BT/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

# Debug key: reuse debug.keystore beside this script (same key across
# rebuilds, so the APK reinstalls over itself without an uninstall).
# Only mint one if it is missing. Never committed, not for Play Store.
if [ ! -f debug.keystore ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore debug.keystore -storepass android \
    -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Stranger Anywhere,C=IN" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks debug.keystore --ks-pass pass:android --key-pass pass:android \
  --out "$APK" "$OUT/aligned.apk"
"$BT/apksigner" verify --verbose "$APK" | head -5
# Fail loudly if the asset ever drops out of the package again.
unzip -l "$APK" | grep -E 'assets/strings\.json' >/dev/null \
  || { echo "ERROR: assets/strings.json missing from $APK" >&2; exit 1; }
FLAGS=$(unzip -l "$APK" | grep -c 'assets/flags/.*\.webp' || true)
[ "$FLAGS" -eq 194 ] || { echo "ERROR: expected 194 bundled flags, found $FLAGS" >&2; exit 1; }
unzip -l "$APK" | grep -E 'assets/fonts/noto-serif-semibold\.ttf' >/dev/null \
  || { echo "ERROR: display font missing from $APK" >&2; exit 1; }
echo "assets: strings.json + $FLAGS flags + display font packaged"
ls -lh "$APK"
