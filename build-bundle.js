const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

console.log('=== Step 1: Building www bundle ===');
require('./build-www.js');

console.log('\n=== Step 2: Syncing Capacitor Android ===');
execSync('cmd.exe /c "npx cap sync android"', { stdio: 'inherit' });

console.log('\n=== Step 3: Compiling Android App Bundle (.aab) with Gradle ===');
const env = {
  ...process.env,
  JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr',
  ANDROID_HOME: process.env.LOCALAPPDATA + '\\Android\\Sdk'
};

const androidDir = path.join(__dirname, 'android');

// Build AAB (for Google Play Console)
execSync('cmd.exe /c "gradlew.bat bundleRelease --no-daemon"', { cwd: androidDir, env, stdio: 'inherit' });

const generatedAab = path.join(androidDir, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab');
const targetAab = path.join(__dirname, 'saku-siswa-release.aab');

if (fs.existsSync(generatedAab)) {
  fs.copyFileSync(generatedAab, targetAab);
  const stats = fs.statSync(targetAab);
  const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
  console.log(`\n🎉 SUKSES! File AAB (Google Play Store) siap diunggah:`);
  console.log(`   Lokasi: ${targetAab}`);
  console.log(`   Ukuran: ${sizeMb} MB`);
} else {
  console.error('\n❌ AAB tidak ditemukan di: ' + generatedAab);
}

// Build Release APK (for direct testing/install on device)
console.log('\n=== Step 4: Compiling Signed Release APK (for direct device install) ===');
execSync('cmd.exe /c "gradlew.bat assembleRelease --no-daemon"', { cwd: androidDir, env, stdio: 'inherit' });

const generatedApk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const targetApk = path.join(__dirname, 'saku-siswa-release.apk');

if (fs.existsSync(generatedApk)) {
  fs.copyFileSync(generatedApk, targetApk);
  const stats = fs.statSync(targetApk);
  const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
  console.log(`\n🎉 SUKSES! File APK (Testing/Direct Install) siap digunakan:`);
  console.log(`   Lokasi: ${targetApk}`);
  console.log(`   Ukuran: ${sizeMb} MB`);
} else {
  console.error('\n❌ APK tidak ditemukan di: ' + generatedApk);
}
