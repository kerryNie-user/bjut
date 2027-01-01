// A dedicated URL keeps the example isolated, including direct entry and reloads.
export const example = typeof window !== "undefined" && /^\/example(?:\/|$)/.test(window.location.pathname);

// A tour frame always runs the normal example client with its own in-memory storage.
export const tourPreview = example && window.parent !== window &&
  new URLSearchParams(window.location.search).get("preview") === "guide";

class ExampleStorage implements Storage {
  #values = new Map<string, string>();
  get length() {
    return this.#values.size;
  }
  key(index: number) {
    return Array.from(this.#values.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.#values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.#values.set(key, value);
  }
  removeItem(key: string) {
    this.#values.delete(key);
  }
  clear() {
    this.#values.clear();
  }
}
const isolated = { localStorage: new ExampleStorage(), sessionStorage: new ExampleStorage() };
export function clientStorage(name: "localStorage" | "sessionStorage" = "localStorage"): Storage {
  return example ? isolated[name] : window[name];
}

export function storageKeys(storage: Storage) {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(
    (key): key is string => key !== null,
  );
}

export async function localFetch(path: string, init?: RequestInit) {
  if (!example) return fetch(path, init);
  const { exampleResponse } = await import("./example");
  return exampleResponse(path, init);
}
