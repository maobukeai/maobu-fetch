# Maobu Fetch Android R8 / ProGuard keep rules

# Keep Android components & app classes invoked via JNI, reflection, or instrumentation
-keep class app.maobu.fetch.MainActivity { *; }
-keep class app.maobu.fetch.MainActivity$** { *; }
-keep class app.maobu.fetch.NativeEngine { *; }
-keep class app.maobu.fetch.LocalPage { *; }
-keep class app.maobu.fetch.LocalPage$** { *; }
-keep class app.maobu.fetch.NativeMediaPlayer { *; }
-keep class app.maobu.fetch.DownloadDirectories { *; }
-keep class app.maobu.fetch.DownloadProvider { *; }
-keep class app.maobu.fetch.TransferService { *; }
-keep class app.maobu.fetch.PlannedDownload { *; }
-keep class app.maobu.fetch.LanDropScannerActivity { *; }
-keep class app.maobu.fetch.DeviceSecrets { *; }
-keep class app.maobu.fetch.HlsTrackMuxer { *; }
-keep class app.maobu.fetch.media.ProbeService { *; }
-keep class app.maobu.fetch.media.PublicReaderService { *; }
-keep class app.maobu.fetch.media.OfficialPage { *; }
-keep class app.maobu.fetch.media.XPostView { *; }

# Keep all JNI native declarations & WebView JavascriptInterface methods
-keepclasseswithmembernames,includedescriptorclasses class * {
    native <methods>;
}
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Chaquopy Python runtime & generated proxies
-keep class com.chaquo.python.** { *; }
-dontwarn com.chaquo.python.**

# Keep rustls-platform-verifier Android JNI bindings
-keep class org.rustls.** { *; }
-keep class rustls.** { *; }
-dontwarn org.rustls.**
-dontwarn rustls.**

# Keep AndroidX WebKit multi-profile & Chromium support boundary
-keep class androidx.webkit.** { *; }
-keep class org.chromium.support_lib_boundary.** { *; }
-dontwarn org.chromium.support_lib_boundary.**
-dontwarn kotlin.**
-dontwarn kotlinx.**
