// Must be imported before any module that touches localStorage at load time.
export const memoryStorage = new Map<string, string>()

;(globalThis as any).localStorage = {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => { memoryStorage.set(k, v) },
  removeItem: (k: string) => { memoryStorage.delete(k) },
}
