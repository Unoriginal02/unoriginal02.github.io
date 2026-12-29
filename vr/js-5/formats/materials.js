// Pasa cualquier material a PBR sin perder nada de lo que traía: color, mapas, brillo,
// transparencia y emisión.
import * as THREE from '../lib.js';

export const isGlassName = (n) => /glass|vidri|vidre|cristal|verre|translucent|transparent|glazing/i.test(n || '');

export function toStandard(m) {
  if (!m) return new THREE.MeshStandardMaterial({ color: 0xd9d9d6, roughness: 0.7, side: THREE.DoubleSide });
  if (m.isMeshStandardMaterial) return m;
  const s = new THREE.MeshStandardMaterial({ name: m.name, side: m.side, roughness: 0.8, metalness: 0 });
  if (m.color) s.color.copy(m.color);
  for (const k of ['map', 'alphaMap', 'normalMap', 'bumpMap', 'emissiveMap', 'aoMap', 'lightMap']) if (m[k]) s[k] = m[k];
  if (m.normalScale) s.normalScale.copy(m.normalScale);
  if (m.bumpScale !== undefined) s.bumpScale = m.bumpScale;
  s.opacity = m.opacity ?? 1; s.transparent = m.transparent; s.alphaTest = m.alphaTest || 0; s.vertexColors = !!m.vertexColors;
  if (m.isMeshBasicMaterial) { s.userData.unlit = true; }
  if (m.emissive) { s.emissive.copy(m.emissive); s.emissiveIntensity = m.emissiveIntensity ?? 1; }
  if (m.isMeshPhongMaterial) {
    const spec = Math.max(m.specular.r, m.specular.g, m.specular.b);
    s.roughness = spec < 0.01 ? 0.9 : THREE.MathUtils.clamp(Math.sqrt(2 / (m.shininess + 2)) * (1.35 - 0.35 * Math.min(1, spec * 4)), 0.08, 0.95);
  }
  return s;
}

/** ¿Tapa la luz, la deja pasar o va recortado por su textura? */
export function kindOf(m) {
  if ((m.transmission || 0) > 0.2 || (m.transparent && m.opacity < 0.92 && m.opacity > 0)) return 'glass';
  if (m.alphaTest > 0 || m.alphaMap || (m.transparent && m.map) || m.userData.maybeAlpha) return 'cutout';
  return 'opaque';
}
