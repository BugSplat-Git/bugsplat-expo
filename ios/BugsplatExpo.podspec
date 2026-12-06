require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'BugsplatExpo'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = package['homepage']
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/BugSplat-Git/bugsplat-expo.git' }
  s.dependency 'ExpoModulesCore'

  s.source_files = "*.{h,m,mm,swift,hpp,cpp}"
  s.vendored_frameworks = 'Frameworks/BugSplat.xcframework'
  s.libraries = 'z', 'c++'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.prepare_command = <<-CMD
    # bugsplat-apple tags have no "v" prefix from 3.5.0 on.
    BUGSPLAT_APPLE_VERSION="3.9.0"
    VERSION_SENTINEL="Frameworks/.bugsplat-version"
    mkdir -p Frameworks
    # Re-download when the cached framework is missing OR when the cached
    # version doesn't match the version we want — earlier we only checked
    # presence, so consumers stuck with stale frameworks after a version bump.
    if [ ! -d "Frameworks/BugSplat.xcframework" ] || [ "$(cat "$VERSION_SENTINEL" 2>/dev/null)" != "$BUGSPLAT_APPLE_VERSION" ]; then
      rm -rf Frameworks/BugSplat.xcframework
      curl -sL -o BugSplat.xcframework.zip "https://github.com/BugSplat-Git/bugsplat-apple/releases/download/${BUGSPLAT_APPLE_VERSION}/BugSplat.xcframework.zip"
      unzip -o BugSplat.xcframework.zip -d Frameworks
      rm -f BugSplat.xcframework.zip
      echo "$BUGSPLAT_APPLE_VERSION" > "$VERSION_SENTINEL"
    fi
    # Remove non-iOS slices — macOS uses Versions/A/ bundle layout which
    # CocoaPods misidentifies as static, causing a "contains both static
    # and dynamic frameworks" error.
    rm -rf Frameworks/BugSplat.xcframework/macos-*
    rm -rf Frameworks/BugSplat.xcframework/tvos-*
    PLIST_PATH="Frameworks/BugSplat.xcframework/Info.plist"
    if [ -f "$PLIST_PATH" ]; then
      count=$(/usr/libexec/PlistBuddy -c "Print :AvailableLibraries" "$PLIST_PATH" 2>/dev/null | grep -c "Dict")
      for ((i=count-1; i>=0; i--)); do
        platform=$(/usr/libexec/PlistBuddy -c "Print :AvailableLibraries:$i:SupportedPlatform" "$PLIST_PATH" 2>/dev/null || echo "")
        if [ "$platform" != "ios" ]; then
          /usr/libexec/PlistBuddy -c "Delete :AvailableLibraries:$i" "$PLIST_PATH" 2>/dev/null || true
        fi
      done
    fi
  CMD
end
