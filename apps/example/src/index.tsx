import { registerApp } from 'nitro-ui-renderer'
import { App } from './App'

// The app's debugger domain. A `require` behind `__DEV__`, not an `import`: a release bundle must not hold
// it, nor `nitro-ui-debugger`'s JS.
if (__DEV__) require('./debug/fixture')

registerApp(App)
