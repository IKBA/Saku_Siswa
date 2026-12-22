# ==============================================================================
# ProGuard / R8 Rules for Saku Siswa (Capacitor Android)
# ==============================================================================

# Keep line numbers & source file attributes for crash stack trace de-obfuscation in Play Console
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Keep all runtime annotations & Javascript Interfaces for WebView
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class id.smansaku.siswa.MainActivity$AndroidNativeBridge { *; }

# ------------------------------------------------------------------------------
# Capacitor Core & Bridge Activity
# ------------------------------------------------------------------------------
-keep public class com.getcapacitor.** { *; }
-keep public class * extends com.getcapacitor.Plugin { *; }
-keep public class * extends com.getcapacitor.BridgeActivity { *; }
-keep class com.getcapacitor.community.** { *; }

# ------------------------------------------------------------------------------
# Google Play Services & AdMob
# ------------------------------------------------------------------------------
-keep public class com.google.android.gms.ads.** {
    public *;
}
-keep public class com.google.ads.** {
    public *;
}
-keep class com.google.android.gms.common.** { *; }
-dontwarn com.google.android.gms.**

# ------------------------------------------------------------------------------
# Capawesome App Update Plugin & Google Play Core
# ------------------------------------------------------------------------------
-keep class io.capawesome.capacitorjs.plugins.appupdate.** { *; }
-keep class com.google.android.play.core.** { *; }
-keep class com.google.android.gms.tasks.** { *; }
-dontwarn com.google.android.play.core.**

# ------------------------------------------------------------------------------
# Supabase / OkHttp / Coroutines / General
# ------------------------------------------------------------------------------
-dontwarn okio.**
-dontwarn org.codehaus.mojo.animal_sniffer.**
-dontwarn javax.annotation.**
-dontwarn androidx.**
