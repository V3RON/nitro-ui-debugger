import { SampleSwiftKotlin } from 'app-sampleswiftkotlin'
import { registerApp } from 'nitro-ui-renderer'
import { App } from './App'

if (__DEV__) require('./debug/fixture')
if (__DEV__) require('app-samplejs/debug')
new SampleSwiftKotlin()

registerApp(App)
