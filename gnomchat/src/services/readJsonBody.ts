const MAX_JSON_BYTES = 24 * 1024 * 1024;
export class JsonBodyTooLargeError extends Error {
  constructor() {
    super('Serveren sendte for mye data til appen.');
    this.name = 'JsonBodyTooLargeError';
  }
}

// Stream to text rather than letting React Native materialize a whole
// response as a Java byte array. Stop on actual bytes (not Content-Length,
// which is optional and can describe compressed data).
export async function readJsonBody(response: Response, limit = MAX_JSON_BYTES) {
  const stream = response.body;
  if (!stream) return '';
  const reader = stream.getReader();
  try {
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new JsonBodyTooLargeError();
      }
      // Expo's JS decoder uses temporary arrays proportional to the chunk.
      for (let offset = 0; offset < value.byteLength; offset += 64 * 1024) {
        chunks.push(decoder.decode(value.subarray(offset, offset + 64 * 1024), { stream: true }));
      }
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    reader.releaseLock();
  }
}
