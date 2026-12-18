require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ChoreoPose'
  s.version        = package['version']
  s.summary        = 'Offline iOS pose analysis for ChoreoStage.'
  s.description    = 'Expo native module that runs the bundled Core ML pose model (Apple Vision 2D as fallback) over a video and exports per-frame detections.'
  s.author         = 'ChoreoStage'
  s.homepage       = 'https://example.invalid/choreo-pose'
  s.license        = package['license']
  # Expo SDK 56+ 的最低 iOS 是 16.4（与 expo-modules-core 一致）。
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { :git => 'https://example.invalid/choreo-pose.git', :tag => s.version.to_s }
  s.static_framework = true
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
  s.source_files   = '**/*.{h,m,mm,swift}'
  s.resource_bundles = {
    'ChoreoPose' => ['Resources/*']
  }

  s.dependency 'ExpoModulesCore'
  # ChoreoPointerEvents.m 调 RCTSetDispatchW3CPointerEvents（React/RCTConstants.h），打开 Pencil 需要的 pointer 事件。
  s.dependency 'React-Core'
end
