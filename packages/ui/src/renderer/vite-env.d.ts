/// <reference types="vite/client" />

/** Image imports resolve to a URL string (inlined as a data URI by the build). */
declare module '*.png' {
  const src: string;
  export default src;
}
