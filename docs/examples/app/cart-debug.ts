import { emit, registerDomain, sendBlob, setEnabledListener, type DomainHandler } from 'nitro-ui-debugger'

type CartItem = { sku: string; title: string; quantity: number }

const items: CartItem[] = [
  { sku: 'MUG-01', title: 'Enamel mug', quantity: 2 },
  { sku: 'TEE-07', title: 'Logo T-shirt', quantity: 1 },
]

const snapshot = () => JSON.stringify({ items })

// Serves every `AcmeCart.*` request. Takes JSON text, returns JSON text, and is synchronous.
const handle: DomainHandler = (method, params) => {
  if (method === 'AcmeCart.getItems') return snapshot()

  if (method === 'AcmeCart.setQuantity') {
    const { sku, quantity } = (JSON.parse(params) ?? {}) as Partial<CartItem>
    const item = items.find((entry) => entry.sku === sku)
    // The `InvalidParams: ` prefix picks the error code. Without one it is `Internal`.
    if (item === undefined || typeof quantity !== 'number') {
      throw new Error('InvalidParams: pass a known sku and a quantity')
    }
    item.quantity = quantity
    emit('AcmeCart', 'changed', snapshot())
    return '{}'
  }

  if (method === 'AcmeCart.export') {
    const csv = items.map((item) => `${item.sku},${item.quantity}`).join('\n')
    const bytes = new TextEncoder().encode(csv)
    // `slice` gives a buffer that holds these bytes and nothing else.
    const channel = sendBlob(bytes.slice().buffer)
    return JSON.stringify({ csv: { channel }, byteLength: bytes.length })
  }

  throw new Error(`MethodNotFound: no method ${method}`)
}

// A hot update can run this module again in the same JS runtime, where a second `registerDomain`
// throws. Register once, and let the newest copy of the code answer.
const runtime = globalThis as { acmeCartHandler?: DomainHandler }
if (runtime.acmeCartHandler === undefined) {
  registerDomain('AcmeCart', (method, params) => runtime.acmeCartHandler!(method, params))
}
runtime.acmeCartHandler = handle

// Runs when the first tool enables `AcmeCart`, and when the last one disables it.
setEnabledListener('AcmeCart', (enabled) => {
  if (enabled) emit('AcmeCart', 'changed', snapshot())
})
