// Enseña a los materiales de three a leer la luz calculada en vez de luces en tiempo real.
// Los materiales del archivo (texturas, metal, relieve, barniz…) se conservan tal cual.

import * as THREE from '../lib.js';
import { LITE } from '../state.js';
import { LAMPS, LAMPS_SOFT } from './spots.js';

export const lit = {
  tLight: { value: null }, tSunVis: { value: null },
  tSunPix: { value: null }, uSunPix: { value: 0 },          // sol calculado por píxel, con la cámara quieta (still.js)
  uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunE: { value: new THREE.Color() },
  uSH: { value: Array.from({ length: 9 }, () => new THREE.Vector3()) },
  uAO: { value: 0.5 }, uBoot: { value: 0 }, uOpen: { value: new THREE.Vector3() },
  uFade: { value: new THREE.Vector4(0, 0, 1, 2) },
};

const C = THREE.ShaderChunk;
const begin = C.lights_fragment_begin.replace(/NUM_DIR_LIGHTS/g, '0').replace('IncidentLight directLight;', /* glsl */`
IncidentLight directLight;
#ifdef STANDARD
  material.multiScatteringCompensation = 1.0 + material.specularColorBlended * ( 1.0 / max( material.dfg.x + material.dfg.y, 1e-3 ) - 1.0 );
#endif
vec4 bakedL = vSample > 0.5 ? vBaked : texture2D( tLight, vLm );
float bakedSun = vSample > 0.5 ? vSunV : texture2D( tSunVis, vLm ).r;
if ( uSunPix > 0.5 ) { vec2 exact = texelFetch( tSunPix, ivec2( gl_FragCoord.xy ), 0 ).rg; if ( abs( exact.y - geometryPosition.z ) < 0.004 * abs( geometryPosition.z ) ) bakedSun = exact.x; }
// Lo que queda dentro de un macizo no se ve nunca, salvo por una rendija entre dos caras:
// ahí se pone una luz media para que no asome como un punto negro.
float buried = step( bakedL.a, -0.6 ); bakedL = mix( bakedL, vec4( uOpen * 0.7 + uSunE * 0.25, 1.0 ), buried ); bakedL.a = max( bakedL.a, 0.0 );
#ifdef LIT_GROUND
  float away = smoothstep( uFade.z, uFade.w, max( abs( vWorld.x - uFade.x ), abs( vWorld.z - uFade.y ) ) );
  bakedL = mix( bakedL, vec4( uOpen, 1.0 ), away ); bakedSun = mix( bakedSun, 1.0, away );
#endif
vec3 worldN = normalize( ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz );
// Recién abierto aún no hay nada calculado: cielo sin obstáculos, y nunca un modelo en negro.
bakedL = mix( bakedL, vec4( max( skyIrradiance( worldN ), vec3( 0.0 ) ) * 0.7 + uSunE * 0.06, 1.0 ), uBoot );
directLight.direction = normalize( ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz );
directLight.color = uSunE * PI * bakedSun; directLight.visible = true;
RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
vec3 flatW = normalize( cross( dFdx( vWorld ), dFdy( vWorld ) ) ); if ( dot( flatW, cameraPosition - vWorld ) < 0.0 ) flatW = - flatW;
for ( int i = 0; i < uLamps; i ++ ) {
  vec3 toLamp = uLampP[ i ].xyz - vWorld; float l2 = dot( toLamp, toLamp ); toLamp /= sqrt( l2 );
  if ( dot( toLamp, worldN ) <= 0.0 || dot( toLamp, flatW ) <= 0.0 ) continue;
  directLight.direction = normalize( ( viewMatrix * vec4( toLamp, 0.0 ) ).xyz ); directLight.color = uLampC[ i ] * ( PI / max( l2, uLampP[ i ].w * uLampP[ i ].w ) * lampShadow( i, vWorld, flatW ) );
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
}
`);

const maps = /* glsl */`
#if defined( RE_IndirectDiffuse )
  vec3 openSky = max( skyIrradiance( worldN ), vec3( 1e-4 ) );
  float contact = mix( 1.0, bakedL.a, uAO );
  vec3 baked = bakedL.rgb;
  #ifdef USE_NORMALMAP
    // El relieve de la textura también recoge la luz del cielo según hacia dónde mire.
    vec3 flatN = normalize( ( vec4( nonPerturbedNormal, 0.0 ) * viewMatrix ).xyz );
    baked *= clamp( dot( openSky, vec3( 0.333 ) ) / max( dot( skyIrradiance( flatN ), vec3( 0.333 ) ), 1e-4 ), 0.5, 1.7 );
  #endif
  irradiance += PI * baked * contact;
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
  // Dentro de una habitación no se refleja el cielo entero, sino lo que de verdad llega ahí.
  float seen = clamp( dot( baked, vec3( 0.333 ) ) / dot( openSky, vec3( 0.333 ) ), 0.0, 1.0 ); seen *= seen;
  radiance += mix( baked, getIBLRadiance( geometryViewDir, geometryNormal, material.roughness ), seen ) * contact;
  #ifdef USE_CLEARCOAT
    clearcoatRadiance += mix( baked, getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness ), seen ) * contact;
  #endif
#endif
`;

const vertexPars = /* glsl */`
attribute vec2 lm; centroid varying vec2 vLm; varying float vSample; varying vec4 vBaked; varying float vSunV;
uniform sampler2D tLight; uniform sampler2D tSunVis; uniform vec3 uOpen; uniform vec3 uSunE; varying vec3 vWorld;`;
const fragmentPars = /* glsl */`
uniform highp sampler2D tSunPix; uniform float uSunPix;
uniform sampler2D tLight; uniform sampler2D tSunVis; uniform vec3 uSunDir; uniform vec3 uSunE; uniform vec3 uSH[ 9 ]; uniform float uAO; uniform float uBoot; uniform vec3 uOpen; uniform vec4 uFade;
centroid varying vec2 vLm; varying float vSample; varying vec4 vBaked; varying float vSunV; varying vec3 vWorld;
${LITE ? '' : '#define LAMP_FINE'}
${LAMPS} ${LAMPS_SOFT}
vec3 skyIrradiance( vec3 n ) {
  return uSH[0] + uSH[1] * n.y + uSH[2] * n.z + uSH[3] * n.x + uSH[4] * n.x * n.y + uSH[5] * n.y * n.z + uSH[6] * ( 3.0 * n.z * n.z - 1.0 ) + uSH[7] * n.x * n.z + uSH[8] * ( n.x * n.x - n.y * n.y );
}`;

const done = new WeakSet();
export function makeLit(material, ground = false) {
  if (done.has(material)) return material;
  done.add(material); material.dithering = true;
  if (ground) material.defines = { ...material.defines, LIT_GROUND: '' };
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, lit);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + vertexPars)
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        vSample = step( lm.x, 0.0 ); vLm = abs( lm );
        #ifdef LIT_GROUND
          vSample = 0.0; vLm = lm;
        #endif
        vBaked = vec4( 0.0 ); vSunV = 0.0;
        if ( vSample > 0.5 ) { vBaked = textureLod( tLight, vLm, 0.0 ); if ( vBaked.a < -0.6 ) vBaked = vec4( uOpen * 0.7 + uSunE * 0.25, 1.0 ); vSunV = textureLod( tSunVis, vLm, 0.0 ).r; }
        vWorld = ( modelMatrix * vec4( position, 1.0 ) ).xyz;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + fragmentPars)
      .replace('#include <lights_fragment_begin>', begin).replace('#include <lights_fragment_maps>', maps);
    if (ground) s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', `diffuseColor.a *= 1.0 - smoothstep( uFade.w * 0.7, uFade.w * 3.2, length( vWorld.xz - uFade.xy ) );\n#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'lit' + (ground ? 'G' : '');
  return material;
}
