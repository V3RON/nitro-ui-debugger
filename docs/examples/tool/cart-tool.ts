// Talks to the `AcmeCart` domain of `app/cart-debug.ts`.
//
//   bun docs/examples/tool/cart-tool.ts [ws://127.0.0.1:9230/tool]
import { connectTool, readChannel } from './client'
import { findDevice } from './devices'

const tool = await connectTool(process.argv[2])
await tool.request('Hub.hello', { name: 'cart tool' })

const device = await findDevice(tool, 'AcmeCart')

const { result: before } = await tool.request('AcmeCart.getItems', undefined, device)
console.log('items', JSON.stringify(before))

// Events arrive only for domains you enabled, and only from that device.
const stop = tool.onEvent((event) => {
  if (event.method === 'AcmeCart.changed' && event.device === device) console.log('changed', JSON.stringify(event.params))
})
await tool.request('AcmeCart.enable', undefined, device)
await tool.request('AcmeCart.setQuantity', { sku: 'MUG-01', quantity: 3 }, device)

// A reply with bytes names a channel; `{ channel: 0 }` is the first one.
const { result, channels } = await tool.request('AcmeCart.export', undefined, device)
const { csv } = result as { csv: { channel: number } }
console.log('export', new TextDecoder().decode(await readChannel(channels[csv.channel]!)).replaceAll('\n', ' '))

await tool.request('AcmeCart.disable', undefined, device)
stop()
await tool.close()
process.exit(0)
