/**
 * Canvas id helpers shared by the main process and the trusted renderer host UI.
 * Dependency-free like `types.ts` — never imported into a sandboxed canvas bundle.
 */

/** A canvas instance id is "<typeId>__<slug>" (instances.ts mints these); a bare/singleton
 *  canvas id (an installed type used directly, with no instance wrapper) has no "__" at
 *  all. Either way, this is the part that names its folder at the vault root — so an
 *  instance's visible folder is just its own name ("My Floor Plan"), never prefixed with
 *  the type. */
export function canvasFolderName(canvasId: string): string {
  const i = canvasId.indexOf('__')
  return i === -1 ? canvasId : canvasId.slice(i + 2)
}
