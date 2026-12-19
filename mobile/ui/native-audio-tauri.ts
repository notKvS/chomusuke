import { addPluginListener, invoke } from '@tauri-apps/api/core'
import type { AudioOutput } from '../../src/renderer/src/usePlayer.ts'
import { NativeAudio, type NativeState } from './native-audio.ts'

/** A NativeAudio bound to the Android player plugin; kept apart so NativeAudio's tests run without Tauri. */
export function createNativeAudio(): AudioOutput {
  return new NativeAudio({
    invoke,
    listen: cb => {
      addPluginListener<NativeState>('player', 'state', cb).catch(err =>
        console.error('[player] no state events:', err)
      )
    }
  })
}
