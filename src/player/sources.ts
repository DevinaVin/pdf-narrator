import { isFake } from '../fakeMode'
import { createFakeEngine } from '../tts/fakeEngine'
import { createKokoroEngine, modelCached, naturalLiveSupported } from '../tts/kokoroEngine'
import { measureRealtimeFactor } from '../tts/speedCheck'
import { createSystemEngine } from '../tts/systemEngine'
import type { Sources } from './listening'

const real = (): Sources => ({
  system: createSystemEngine(),
  natural: createKokoroEngine('webgpu'),
  naturalSupported: naturalLiveSupported,
  naturalCached: () => modelCached('webgpu'),
  speedFactor: measureRealtimeFactor,
})

/** For the end-to-end tests: silent natural voices that are there at once, and no device voices. */
const fake = (): Sources => ({
  system: { kind: 'live', voices: () => [], ready: async () => {}, onVoicesChanged: () => () => {}, speak: async () => {} },
  natural: Object.assign(createFakeEngine(), { dispose() {} }),
  naturalSupported: async () => true,
  naturalCached: async () => true,
  speedFactor: async () => 0,
})

export const voiceSources = () => (isFake ? fake() : real())
