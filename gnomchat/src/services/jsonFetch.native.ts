import { fetch as expoFetch } from 'expo/fetch';

// The React Native fetch polyfill requests a blob even for JSON. Android's
// BlobModule buffers the whole response in a Java byte array before JS sees it.
export function fetchJsonResponse(url: string, init?: RequestInit): Promise<Response> {
  return expoFetch(url, init && { ...init, body: init.body ?? undefined, signal: init.signal ?? undefined });
}
