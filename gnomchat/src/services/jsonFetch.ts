// Web uses the browser's streamed fetch. Native has a separate implementation.
export const fetchJsonResponse: typeof fetch = (input, init) => fetch(input, init);
