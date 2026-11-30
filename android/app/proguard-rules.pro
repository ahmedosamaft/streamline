# Release build (minifyEnabled + shrinkResources, see build.gradle).
#
# Capacitor ships its own consumer rules (plugin classes, @PluginMethod / @PermissionCallback methods, the annotation
# types, Cordova plugins), so only what this app adds on top is listed here.

# Our two plugins are looked up by name from the web layer and their callbacks are found by reflection; the classes the
# manifest names (activity, application, service) are kept by the resource rules.
-keep class com.streamline.iptv.PlaybackPlugin { *; }
-keep class com.streamline.iptv.ShellPlugin { *; }

# Readable crash reports: keep file names and line numbers, hide the file names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
