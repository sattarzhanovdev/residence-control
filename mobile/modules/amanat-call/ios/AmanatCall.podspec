Pod::Spec.new do |s|
  s.name           = 'AmanatCall'
  s.version        = '1.0.0'
  s.summary        = 'Входящий звонок с домофона: CallKit + PushKit'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Amanat Residence'
  s.homepage       = 'https://amanat.kg'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'CallKit', 'PushKit', 'AVFoundation'
  s.source_files   = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
end
