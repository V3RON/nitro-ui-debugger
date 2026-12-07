import { SampleSwiftKotlin } from 'app-sampleswiftkotlin'
import { registerApp } from 'nitro-ui-renderer'
import { App } from './App'

// The app's debugger domain. A `require` behind `__DEV__`, not an `import`: a release bundle must not hold
// it, nor `nitro-ui-debugger`'s JS.
if (__DEV__) require('./debug/fixture')
// A library with no native code registers from its own debug entry, in development only.
if (__DEV__) require('app-samplejs/debug')
// A library with native code registers when it is created, in Release too, where that does nothing.
new SampleSwiftKotlin()

registerApp(App)
