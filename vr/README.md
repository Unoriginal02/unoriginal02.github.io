# VR Model Viewer

Visor de modelos 3D para el navegador y para gafas de realidad virtual. Lee una carpeta de
Google Drive y muestra cada modelo a tamaño real, con sus materiales y con luz calculada:
sol, cielo, rebotes, oclusión ambiental y lámparas.

## Añadir modelos

Sube el archivo a la carpeta de Drive. Aparece solo en la lista en menos de un minuto.
También se puede arrastrar un archivo a la ventana, sin subirlo.

| Tipo | Formatos |
|---|---|
| Mallas y escenas | glb, gltf, obj, fbx, dae, 3ds, 3dm, usdz, usd, wrl, lwo, kmz, vox, ply, drc, vtk, vtp |
| Impresión 3D | stl, 3mf, amf |
| CAD y arquitectura | step, iges, brep, ifc |
| Nubes de puntos | pcd, xyz, ply |
| Paquetes | zip con el modelo y sus texturas |

- **Un `.obj` guarda los colores en un `.mtl` aparte.** Sube los dos, y las texturas, a la misma carpeta.
- **SketchUp, Blender, 3ds Max, Cinema 4D, Maya, Revit, AutoCAD, Fusion y SolidWorks** usan formatos
  cerrados que solo abre su programa. Exporta desde ahí a glb, fbx, obj o step.
- Si el archivo no dice en qué unidad está, se deduce. Se corrige en **Ajustes → Unidad del archivo** y
  queda recordado, igual que los giros y las lámparas.

## En VR

| Mando | Qué hace |
|---|---|
| Gatillo | Pulsa el panel, coloca una lámpara o te lleva a donde apuntas |
| Agarre | Mueve una lámpara; si no apuntas a ninguna, arrastra el mundo. Con los dos, cambia la escala y gira |
| Stick izquierdo | Andar |
| Stick derecho | Girar a los lados; subir y bajar |

El panel está en la muñeca izquierda. Sin mandos, el pellizco hace de gatillo sobre el panel y de agarre fuera de él.

## Configurar

En [`js/config.js`](js/config.js) van la carpeta (`folderId`, compartida como «Cualquier persona con el
enlace») y una clave de la Google Drive API restringida al dominio de la web. El propio archivo explica
cómo sacarlas.

- `?folder=<id o URL>` abre otra carpeta.
- `?model=<id>` abre directamente un modelo.

Es una web estática, sin compilación: se publica subiendo esta carpeta a GitHub Pages. La VR necesita
HTTPS. Con otro dominio, incluido `localhost`, la clave de Drive no responde, pero se pueden abrir
archivos del ordenador.

## Código

| Carpeta | Contenido |
|---|---|
| `js/formats` | Lectores de archivos y materiales |
| `js/core` | Limpieza de la geometría y preparación para la luz |
| `js/light` | Cielo, cálculo de la luz y su aplicación a los materiales |
| `js/view` | Escena, cámara, paseo y lámparas |
| `js/xr` | Realidad virtual |
| `vendor` | Librerías; se actualizan con `node tools/vendor.mjs` |

## Publicar

Sube el número en `js/version.js` y ejecuta `node tools/publicar.mjs <carpeta vr de la web>`. El código de cada
versión va en su propia carpeta, para que el navegador no mezcle archivos nuevos con otros guardados.
