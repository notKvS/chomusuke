import { gcm } from '@noble/ciphers/aes.js'
import type { SecretBox } from '../../src/core/providers/settings.ts'

const NONCE_BYTES = 12

/** AES-256-GCM under the phone's data key; a ciphertext is base64(nonce | cipher+tag). */
export function createSecretBox(dataKey: Uint8Array): SecretBox {
  if (dataKey.length !== 32) throw new Error('The data key must be 32 bytes')
  return {
    available: () => true,
    encrypt(plain) {
      const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
      const sealed = gcm(dataKey, nonce).encrypt(new TextEncoder().encode(plain))
      const out = new Uint8Array(NONCE_BYTES + sealed.length)
      out.set(nonce)
      out.set(sealed, NONCE_BYTES)
      return toBase64(out)
    },
    decrypt(cipher) {
      const bytes = fromBase64(cipher)
      const plain = gcm(dataKey, bytes.subarray(0, NONCE_BYTES)).decrypt(bytes.subarray(NONCE_BYTES))
      return new TextDecoder().decode(plain)
    }
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), c => c.charCodeAt(0))
}
