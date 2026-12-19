import { isFake } from '../fakeMode'
import { createFakeEngine } from '../tts/fakeEngine'
import { cachedVoices, createKokoroEngine, modelCached, naturalLiveSupported } from '../tts/kokoroEngine'
import { KOKORO_VOICES } from '../tts/voices'
import { measureRealtimeFactor } from '../tts/speedCheck'
import { createSystemEngine } from '../tts/systemEngine'
import type { ExportSources } from '../export/Exporter'
import type { Sources } from './listening'

const real = (): Sources & ExportSources => ({
  system: createSystemEngine(),
  natural: createKokoroEngine('webgpu'),
  naturalSupported: naturalLiveSupported,
  naturalCached: () => modelCached('webgpu'),
  cachedVoices,
  speedFactor: measureRealtimeFactor,
  createSmall: () => createKokoroEngine('wasm'),
  smallCached: () => modelCached('wasm'),
})

/** For the end-to-end tests: silent natural voices that are there at once, and no device voices. */
const fake = (): Sources & ExportSources => ({
  system: { kind: 'live', voices: () => [], ready: async () => {}, onVoicesChanged: () => () => {}, speak: async () => {} },
  natural: Object.assign(createFakeEngine(), { dispose() {} }),
  naturalSupported: async () => true,
  naturalCached: async () => true,
  cachedVoices: async () => KOKORO_VOICES.map((v) => v.id),
  speedFactor: async () => 0,
  createSmall: () => Object.assign(createFakeEngine(), { dispose() {} }),
  smallCached: async () => true,
})

export const voiceSources = () => (isFake ? fake() : real())
