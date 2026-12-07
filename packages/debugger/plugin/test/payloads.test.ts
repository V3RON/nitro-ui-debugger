// The hub never re-serializes a payload (§7.4, D-11): what one side wrote, the other reads byte for byte.
import { describe, expect, it } from 'bun:test'

import { connectDevice, connectTool, hubFixture, type Client } from './harness'

// Everything `JSON.parse` + `JSON.stringify` would change: 64-bit integers, out-of-range numbers, `1.0`,
// `-0`, integer-like keys, escapes and spacing. Plus members named like the envelope's.
const PAYLOAD = String.raw`{"ns":1733561234567890123,"big":1e400,"f":1.0,"neg":-0,"map":{"b":1,"10":2}, "s" : "\u0041\/}\"" ,"id":7.50,"device":"mine","channels":[ ]}`

async function textOf(client: Client, method: string): Promise<{ text: string; id: number }> {
  const message = await client.next((m) => m.method === method, method)
  return { text: client.texts[client.all.indexOf(message)]!, id: message.id }
}

async function replyText(client: Client, id: number): Promise<string> {
  const message = await client.response(id)
  return client.texts[client.all.indexOf(message)]!
}

describe('payloads', () => {
  it('cross the hub byte for byte in requests, responses and events from a tool to a device and back', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const key = JSON.stringify(device.key)

    tool.sendText(`{"id":700,"method":"Vendor.echo","device":${key},"target":"js","params":${PAYLOAD}}`)
    const request = await textOf(device, 'Vendor.echo')
    expect(request.text).toBe(`{"id":${request.id},"method":"Vendor.echo","params":${PAYLOAD}}`)

    device.sendText(`{"id":${request.id},"result":${PAYLOAD}}`)
    expect(await replyText(tool, 700)).toBe(`{"id":700,"result":${PAYLOAD},"device":${key}}`)

    // An event from a tool.
    tool.sendText(`{"method":"Vendor.poke","params":${PAYLOAD},"device":${key}}`)
    expect((await textOf(device, 'Vendor.poke')).text).toBe(`{"method":"Vendor.poke","params":${PAYLOAD}}`)

    // An `enable` carries its params through the aggregation.
    tool.sendText(`{"id":701,"method":"Vendor.enable","device":${key},"params":${PAYLOAD}}`)
    const enable = await textOf(device, 'Vendor.enable')
    expect(enable.text).toBe(`{"id":${enable.id},"method":"Vendor.enable","params":${PAYLOAD}}`)
    device.send({ id: enable.id, result: {} })
    await tool.response(701)

    device.sendText(`{"method":"Vendor.changed","params":${PAYLOAD}}`)
    expect((await textOf(tool, 'Vendor.changed')).text).toBe(
      `{"method":"Vendor.changed","params":${PAYLOAD},"device":${key}}`,
    )
  })

  it("cross the hub byte for byte in a device's request and the tool's answer", async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    await tool.call('Hub.registerDomain', { name: 'Vendor' })

    device.sendText(`{"id":9,"method":"Vendor.ask","params":${PAYLOAD}}`)
    const asked = await textOf(tool, 'Vendor.ask')
    expect(asked.text).toBe(
      `{"id":${asked.id},"method":"Vendor.ask","params":${PAYLOAD},"device":${JSON.stringify(device.key)}}`,
    )
    tool.sendText(`{"id":${asked.id},"device":${JSON.stringify(device.key)},"result":${PAYLOAD}}`)
    expect(await replyText(device, 9)).toBe(`{"id":9,"result":${PAYLOAD}}`)
  })

  it('stay byte for byte when channels are rewritten', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const id = tool.request('Heap.snapshot', undefined, { device: device.key })
    const request = await device.next((m) => m.method === 'Heap.snapshot')

    const channel = await device.link.openChannel({ signal: new AbortController().signal })
    tool.onMessage = (m) => {
      for (const name of m.channels ?? []) tool.link.acceptChannel(name).abort()
    }
    device.sendText(`{"id":${request.id},"result":${PAYLOAD},"channels":["${channel.id}"]}`)
    const message = await tool.response(id)
    expect(tool.texts[tool.all.indexOf(message)]).toBe(
      `{"id":${id},"result":${PAYLOAD},"channels":["${message.channels[0]}"],"device":${JSON.stringify(device.key)}}`,
    )
    expect(message.channels[0]).not.toBe(channel.id)
  })
})
