// Synchronous, like node:crypto's createHash, so moving callers off Node doesn't make them async. Web Crypto is async only.
import { sha1 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

export const sha256Hex = (text: string): string => bytesToHex(sha256(utf8ToBytes(text)))

export const sha1Hex = (text: string): string => bytesToHex(sha1(utf8ToBytes(text)))
