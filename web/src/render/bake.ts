// Bake a shader once into a cube render target. The material draws on the inside of a box
// around a cube camera, so it reads its direction from the box position.
import * as THREE from 'three'

export type Bake = { texture: THREE.CubeTexture; dispose(): void }

/** The material must use side BackSide. Mipmaps are on, so a small body does not shimmer. */
export function bakeSurface(
  renderer: THREE.WebGLRenderer,
  material: THREE.Material,
  size: number,
  type: THREE.TextureDataType = THREE.UnsignedByteType,
): Bake {
  const target = new THREE.WebGLCubeRenderTarget(size, {
    type,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  })
  const scene = new THREE.Scene()
  const geo = new THREE.BoxGeometry(2, 2, 2)
  scene.add(new THREE.Mesh(geo, material))
  new THREE.CubeCamera(0.1, 10, target).update(renderer, scene)
  geo.dispose()
  return { texture: target.texture as THREE.CubeTexture, dispose: () => target.dispose() }
}
