require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ChoreoPose'
  s.version        = package['version']
  s.summary        = 'Offline iOS pose analysis for ChoreoStage.'
  s.description    = 'Expo native module that compares Apple Vision 2D and MediaPipe pose detection with shared native identity tracking.'
  s.author         = 'ChoreoStage'
  s.homepage       = 'https://example.invalid/choreo-pose'
  s.license        = package['license']
  s.platforms      = { :ios => '15.1' }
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
  s.dependency 'MediaPipeTasksVision', '0.10.14'
end
