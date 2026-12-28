import { randomUUID } from 'crypto'

/** Short, URL/filename-safe id. Not nanoid — avoided to dodge its ESM-only packaging
 *  inside an electron-vite CJS main bundle. */
export function genId(size = 10): string {
  return randomUUID().replace(/-/g, '').slice(0, size)
}
