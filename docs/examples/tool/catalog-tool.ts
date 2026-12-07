// Answers requests that devices make. A native module calls `AcmeCatalog.lookup`; this tool replies.
//
//   bun docs/examples/tool/catalog-tool.ts [ws://127.0.0.1:9230/tool]
import { connectTool } from './client'

const prices: Record<string, number> = { 'MUG-01': 1200, 'TEE-07': 2400 }

const tool = await connectTool(process.argv[2])

await tool.serve('AcmeCatalog', (request) => {
  // `request.device` says which device is asking.
  const { sku } = request.params as { sku: string }
  console.log(`lookup ${sku} for ${request.device}`)
  return { sku, price: prices[sku] ?? null }
})

console.log('serving AcmeCatalog')
