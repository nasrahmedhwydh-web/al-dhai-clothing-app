#!/usr/bin/env bash
# بناء APK تطبيق محلات الفقيه وإخوانه دون Gradle.
# إعدادات الاتصال تُقرأ من .env.local المحلي وتُحقن في app/assets/config.js
# المولّد والمتجاهل في git، فلا تدخل الكود المصدري المرفوع.
set -euo pipefail
cd "$(dirname "$0")"

if [ -f android-toolchain/env.sh ]; then
  # shellcheck disable=SC1091
  source android-toolchain/env.sh
fi
: "${JAVA_HOME:?JAVA_HOME غير مضبوط}"
: "${ANDROID_SDK_ROOT:?ANDROID_SDK_ROOT غير مضبوط}"

if [ ! -f .env.local ]; then
  echo "خطأ: أنشئ .env.local من .env.example أولاً" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1091
source .env.local
set +a
: "${SUPABASE_URL:?SUPABASE_URL مفقود في .env.local}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY مفقود في .env.local}"

# توليد ملف الإعدادات المحلي (متجاهل في git)
cat > app/assets/config.js <<EOF
window.APP_CONFIG = {
  SUPABASE_URL: "$SUPABASE_URL",
  SUPABASE_PUBLISHABLE_KEY: "$SUPABASE_PUBLISHABLE_KEY"
};
EOF

APP=app
BUILD=build
BT="$ANDROID_SDK_ROOT/build-tools/34.0.0"
JAR="$ANDROID_SDK_ROOT/platforms/android-34/android.jar"
rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" dist

"$BT/aapt2" compile --dir "$APP/res" -o "$BUILD/res.zip"
"$BT/aapt2" link -I "$JAR" --manifest "$APP/AndroidManifest.xml" \
  -A "$APP/assets" --java "$BUILD/gen" -o "$BUILD/unsigned.apk" "$BUILD/res.zip"

find "$APP/src" "$BUILD/gen" -name '*.java' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$JAR" \
  -d "$BUILD/classes" @"$BUILD/sources.txt"

"$BT/d8" --lib "$JAR" --min-api 24 --output "$BUILD/dex" $(find "$BUILD/classes" -name '*.class')

cp "$BUILD/unsigned.apk" "$BUILD/with-dex.apk"
(cd "$BUILD/dex" && zip -q ../with-dex.apk classes.dex)
"$BT/zipalign" -p -f 4 "$BUILD/with-dex.apk" "$BUILD/aligned.apk"

# مفتاح توقيع release خاص بالمشروع، خارج git. فقدانه يمنع تحديث التطبيق
# فوق النسخة المثبتة عند الناس، فاحتفظ بنسخة احتياطية آمنة منه ومن كلمة سره.
KEYSTORE=release.keystore
PASS_FILE=.release-keystore-password
if [ ! -f "$PASS_FILE" ]; then
  head -c 32 /dev/urandom | base64 | tr -d '\n' > "$PASS_FILE"
  chmod 600 "$PASS_FILE"
fi
STORE_PASS="$(cat "$PASS_FILE")"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass "$STORE_PASS" -keypass "$STORE_PASS" \
    -alias aldhai-release -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Al-Dhai Clothing, O=Al-Dhai and Brothers, L=Al-Anan, ST=Al-Jawf, C=YE" >/dev/null 2>&1
  echo "أُنشئ مفتاح توقيع release جديد: $KEYSTORE (احتفظ به وبكلمة سره في مكان آمن)"
fi

OUT=dist/aldhai-store.apk
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass "pass:$STORE_PASS" \
  --key-pass "pass:$STORE_PASS" --out "$OUT" "$BUILD/aligned.apk"

echo "Built: $OUT"
ls -lh "$OUT"
"$BT/apksigner" verify "$OUT" && echo "apksigner verify: OK"
"$BT/aapt2" dump badging "$OUT" | head -5
