// Bytes both ends of the blob check can compute: the app makes them, the tool verifies what arrived.

export function pattern(size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  // Depends on the position well past 64 KiB, so a lost, repeated or reordered frame changes it.
  for (let i = 0; i < size; i++) bytes[i] = (i ^ (i >>> 8) ^ (i >>> 16)) & 0xff
  return bytes
}

/** FNV-1a, 32 bit. */
export function checksum(bytes: Uint8Array): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i]!, 0x01000193)
  return hash >>> 0
}
