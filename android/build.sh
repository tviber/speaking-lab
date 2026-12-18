#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
: "${LAB_KEYSTORE:?Set LAB_KEYSTORE to a private signing key outside the repository}"
: "${LAB_STORE_PASS:?Supply signing password via environment}"
export PATH="$ANDROID_HOME/build-tools/${BUILD_TOOLS:-36.0.0}:$PATH"
jar=${ANDROID_JAR:-$ANDROID_HOME/platforms/android-35/android.jar}
test -s dist/index.html || { echo 'Run bun run build first'; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/classes" "$work/dex" dist-android
aapt2 compile --dir android/res -o "$work/res.zip"
cp -R dist "$work/www"
sed -i 's/<html /<html data-android /' "$work/www/index.html"
aapt2 link -I "$jar" -A "$work/www" --manifest android/AndroidManifest.xml -o "$work/base.apk" "$work/res.zip"
if [[ -n "${ECJ_JAR:-}" ]]; then
  java -jar "$ECJ_JAR" -source 1.8 -target 1.8 -proc:none -bootclasspath "$jar:$ANDROID_HOME/build-tools/${BUILD_TOOLS:-36.0.0}/core-lambda-stubs.jar" -d "$work/classes" android/MainActivity.java
else
  javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$jar:$ANDROID_HOME/build-tools/${BUILD_TOOLS:-36.0.0}/core-lambda-stubs.jar" -d "$work/classes" android/MainActivity.java
fi
d8 --release --min-api 26 --lib "$jar" --output "$work/dex" "$work"/classes/com/tviber/speakinglab/*.class
(cd "$work/dex" && zip -q -0 ../base.apk classes.dex)
zipalign -p -f 4 "$work/base.apk" "$work/aligned.apk"
out=dist-android/Speaking-Lab.apk
apksigner sign --ks "$LAB_KEYSTORE" --ks-key-alias "${LAB_ALIAS:-speaking}" --ks-pass env:LAB_STORE_PASS --out "$out" "$work/aligned.apk"
apksigner verify --verbose --print-certs "$out"
zipalign -c 4 "$out"
sha256sum "$out"
