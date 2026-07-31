require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ChoreoVideoFocus'
  s.version        = package['version']
  s.summary        = 'On-device iOS focused-person video processing for ChoreoStage.'
  s.description    = 'Expo native module for focused-person video processing on iOS.'
  s.author         = 'ChoreoStage'
  s.homepage       = 'https://example.invalid/choreo-video-focus'
  s.license        = package['license']
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => 'https://example.invalid/choreo-video-focus.git', :tag => s.version.to_s }
  s.source_files   = 'ios/**/*.{h,m,mm,swift}'

  s.dependency 'ExpoModulesCore'
end
