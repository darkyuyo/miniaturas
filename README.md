# Miniaturas

App de escritorio para Windows que convierte imágenes de personajes de D&D en modelos 3D, usando ComfyUI en tu propio equipo.

## Requisitos

- Node.js 22.18 o posterior.
- ComfyUI abierto, con los modelos de Pixal3D y TRELLIS.2 que usa `workflows/imagen-a-3d.json`.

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
- [ ] STL imprimible con Blender
- [ ] Cambios por texto con Claude
- [ ] Instalador
