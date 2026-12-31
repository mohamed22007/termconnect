# WebRTC : le code natif appelle ces classes par leur nom.
-keep class org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
-dontwarn org.jni_zero.**

# JSch charge ses algorithmes par leur nom.
-keep class com.jcraft.jsch.** { *; }
-dontwarn com.jcraft.jsch.**

# Client MQTT de HiveMQ et Netty. Netty lit les types génériques de ses classes pendant l'exécution.
-keepattributes Signature,InnerClasses,EnclosingMethod
-keep,allowshrinking class io.netty.** { *; }
-keep,allowshrinking class com.hivemq.client.internal.mqtt.** extends io.netty.channel.ChannelHandler
-keepclassmembers class org.jctools.** { *; }
-dontwarn io.netty.**
-dontwarn org.slf4j.**
-dontwarn org.bouncycastle.**

# Scanner de QR code : ML Kit est retiré, voir build.gradle.
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.**
