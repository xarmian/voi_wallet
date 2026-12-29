require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name = 'VoiModalClose'
  s.version = package['version']
  s.summary = 'Closes a React Native window that was told to close before it was shown'
  s.description = s.summary
  s.license = 'MIT'
  s.author = 'Voi'
  s.homepage = 'https://github.com/xarmian/voi_wallet'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => 'https://github.com/xarmian/voi_wallet.git' }
  s.static_framework = true
  s.source_files = '**/*.{h,m}'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
