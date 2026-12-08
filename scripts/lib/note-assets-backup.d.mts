export interface NoteAsset { path: string; mime: string; sha256: string; base64: string }
export function assetPaths(sql: string): string[];
export function collectNoteAssets(sql: string, env?: NodeJS.ProcessEnv, fetcher?: typeof fetch): Promise<NoteAsset[]>;
export function verifyNoteAssets(sql: string, assets?: NoteAsset[]): string[];
export function extractNoteAssets(assets: NoteAsset[], directory: string): string | null;
