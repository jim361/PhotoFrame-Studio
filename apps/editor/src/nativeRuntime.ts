import { isTauri } from '@tauri-apps/api/core';

export type ProcessingRuntime = 'wasm' | 'native-helper';

// Saved projects describe photo edits. The host chooses how to execute them.
export const processingRuntime = (): ProcessingRuntime => isTauri() ? 'native-helper' : 'wasm';
