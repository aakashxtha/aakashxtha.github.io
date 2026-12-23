// Builds particle shapes off the main thread, so laying out 147k particles never stalls scrolling.
// The page posts { id, name, n } and gets back { id, data, normals } (or { id, error }).
// Results are copied rather than transferred: shapes.js caches some (FDH is reused by Fig. 2).

import { SHAPES } from './shapes.js?v=18';

onmessage = async ({ data: { id, name, n } }) => {
  try {
    const r = await SHAPES[name](n);
    postMessage(r instanceof Float32Array ? { id, data: r } : { id, ...r });
  } catch (err) {
    postMessage({ id, error: String(err) });
  }
};
