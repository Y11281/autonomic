import * as THREE from 'three';
import { cargoBoxMesh } from '../../runtime/engine/src/render/parts/cargoBoxMesh.ts';
import { palletMesh } from '../../runtime/engine/src/render/parts/palletMesh.ts';
import { toteMesh } from '../../runtime/engine/src/render/parts/toteMesh.ts';

function geometryOf(mesh: { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint16Array }) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function createCargoGeometry() {
  return geometryOf(cargoBoxMesh()).scale(0.5, 0.5, 0.5);
}

export function createPalletGeometry(length?: number, width?: number) {
  return geometryOf(palletMesh(length, width));
}

export function createToteGeometry(length?: number, height?: number, width?: number) {
  return geometryOf(toteMesh(length, height, width));
}

export function createFilmGeometry() {
  const positions: number[] = [];
  const normals: number[] = [];
  const side = (normal: [number, number, number], axis: [number, number, number]) => {
    const center = [normal[0] * 0.5, normal[1] * 0.5, normal[2] * 0.5];
    const corner = (u: number, y: number) => [center[0] + axis[0] * 0.5 * u, y * 0.5, center[2] + axis[2] * 0.5 * u];
    const a = corner(-1, -1), b = corner(1, -1), c = corner(1, 1), d = corner(-1, 1);
    for (const vertex of [a, b, c, a, c, d]) {
      positions.push(...vertex);
      normals.push(...normal);
    }
  };
  side([1, 0, 0], [0, 0, -1]);
  side([0, 0, -1], [-1, 0, 0]);
  side([-1, 0, 0], [0, 0, 1]);
  side([0, 0, 1], [1, 0, 0]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geometry;
}

export function createWebGeometry() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return geometry;
}
