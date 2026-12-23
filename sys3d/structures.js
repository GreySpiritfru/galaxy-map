import * as THREE from '../js/vendor/three/three.module.min.js?v=3';

export function makeStructureFallback(geometry, color) {
  const material = new THREE.MeshBasicMaterial({ color });
  return new THREE.Mesh(geometry, material);
}
