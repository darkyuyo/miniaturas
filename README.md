# Miniaturas

App de escritorio para Windows que convierte imágenes de personajes de D&D en modelos 3D y en STL listos para imprimir, usando ComfyUI y Blender en tu propio equipo.

## Requisitos

- Node.js 22.18 o posterior.
- ComfyUI abierto, con los modelos de Pixal3D y TRELLIS.2 que usa `workflows/imagen-a-3d.json`.
- Blender 5.3 (probado con 5.3.1), para crear los STL.

## Uso

```
npm install
npx install-electron
npm run app
```

También funciona por terminal: `npm run generar -- foto.png --modelo pixal3d`.

Los personajes se guardan en `Documentos\Miniaturas`; la carpeta se cambia en Ajustes.

## Desarrollo

- `npm run dev`: app con recarga automática.
- `npm test`: pruebas.
- `npm run tipos`: comprobación de tipos.

## Estado

- [x] Generación por terminal
- [x] Interfaz: cola, visor, historial, ajustes y exportación a GLB
- [x] STL imprimible con Blender
- [ ] Cambios por texto con Claude
- [ ] Instalador
