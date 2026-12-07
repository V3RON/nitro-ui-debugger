import { connectTool } from './client'

const prices: Record<string, number> = { 'MUG-01': 1200, 'TEE-07': 2400 }

const tool = await connectTool(process.argv[2])

await tool.serve('AcmeCatalog', (request) => {
  const { sku } = request.params as { sku: string }
  console.log(`lookup ${sku} for ${request.device}`)
  return { sku, price: prices[sku] ?? null }
})

console.log('serving AcmeCatalog')
