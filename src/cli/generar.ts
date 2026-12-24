import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { carpetaPorDefecto, leerConfig, validarPuerto } from '../core/config.ts';
import { detectarComfy } from '../core/comfy.ts';
import { ErrorApp } from '../core/errores.ts';
import { generar, type Avance } from '../core/generar.ts';
import type { Modelo } from '../core/workflow.ts';

const AYUDA = `Convierte una imagen en un modelo 3D (GLB) con ComfyUI.

Uso:
  node src/cli/generar.ts <imagen> [opciones]

Opciones:
  --modelo pixal3d|trellis2   Modelo a usar (por defecto, pixal3d)
  --puerto <número>           Puerto de ComfyUI (por defecto, se detecta)
  --salida <carpeta>          Dónde guardar (por defecto, Documentos\\Miniaturas)
  --workflow <archivo>        Workflow en formato API
  --ayuda                     Muestra esta ayuda

Ctrl+C cancela la generación.`;

const tiempo = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

function crearPantalla() {
  const inicio = Date.now();
  const interactiva = process.stdout.isTTY;
  let linea = '';
  const pintar = () => {
    if (interactiva && linea) process.stdout.write(`\r\x1b[K[${tiempo(Date.now() - inicio)}] ${linea}`);
  };
  const reloj = interactiva ? setInterval(pintar, 1000) : undefined;
  const nueva = (texto: string) => {
    if (interactiva && linea) process.stdout.write('\n');
    linea = texto;
    if (interactiva) pintar();
    else console.log(`[${tiempo(Date.now() - inicio)}] ${texto}`);
  };
  return {
    avance(a: Avance) {
      if (a.tipo === 'espera') nueva(a.delante ? `En cola, con ${a.delante} trabajo(s) delante` : 'En cola');
      else if (a.tipo === 'etapa') nueva(a.etapa);
      else {
        linea = `${a.etapa} (${a.valor}/${a.max})`;
        pintar();
      }
    },
    nueva,
    cerrar() {
      clearInterval(reloj);
      if (interactiva && linea) process.stdout.write('\n');
      linea = '';
    },
  };
}

async function principal(): Promise<void> {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        modelo: { type: 'string', default: 'pixal3d' },
        puerto: { type: 'string' },
        salida: { type: 'string' },
        workflow: { type: 'string' },
        ayuda: { type: 'boolean', default: false },
      },
    });
  } catch (e) {
    throw new ErrorApp('CONFIG_INVALIDA', `Opción no reconocida o incompleta. Usa --ayuda.`, (e as Error).message);
  }
  const { values, positionals } = args;
  if (values.ayuda) return console.log(AYUDA);
  if (positionals.length !== 1) {
    throw new ErrorApp('CONFIG_INVALIDA', `Indica una sola imagen (recibí ${positionals.length}). Si la ruta tiene espacios, ponla entre comillas.\n\n${AYUDA}`);
  }
  if (values.modelo !== 'pixal3d' && values.modelo !== 'trellis2') {
    throw new ErrorApp('CONFIG_INVALIDA', `El modelo "${values.modelo}" no existe. Usa pixal3d o trellis2.`);
  }
  const modelo: Modelo = values.modelo;
  const config = await leerConfig();
  const comfy = await detectarComfy(values.puerto === undefined ? config.puertoComfy : validarPuerto(values.puerto));
  console.log(`ComfyUI ${comfy.version} en el puerto ${comfy.puerto}${comfy.gpu ? ` · ${comfy.gpu}` : ''}`);
  console.log(`Modelo: ${modelo === 'trellis2' ? 'TRELLIS.2' : 'Pixal3D'}`);

  const control = new AbortController();
  const pantalla = crearPantalla();
  process.on('SIGINT', () => {
    if (control.signal.aborted) process.exit(130);
    pantalla.nueva('Cancelando; ComfyUI debe acabar el paso en curso (Ctrl+C otra vez para salir ya)');
    control.abort();
  });
  try {
    const r = await generar({
      imagen: resolve(positionals[0]!),
      modelo,
      rutaWorkflow: values.workflow ? resolve(values.workflow) : fileURLToPath(new URL('../../workflows/imagen-a-3d.json', import.meta.url)),
      carpetaPersonajes: resolve(values.salida ?? config.carpetaPersonajes ?? (await carpetaPorDefecto())),
      comfy,
      alAvanzar: (a) => {
        if (!control.signal.aborted) pantalla.avance(a);
      },
      senal: control.signal,
    });
    pantalla.cerrar();
    console.log(`\nListo en ${tiempo(r.segundos * 1000)}. GLB de ${(r.bytes / 1e6).toFixed(1)} MB:\n${r.glb}`);
  } finally {
    pantalla.cerrar();
  }
}

try {
  await principal();
  process.exit(0);
} catch (e) {
  if (e instanceof ErrorApp) {
    console.error(`\n${e.codigo === 'CANCELADO' ? '' : 'Error: '}${e.message}`);
    if (e.detalle) console.error(`\nDetalle técnico:\n${e.detalle}`);
    process.exit(e.codigo === 'CANCELADO' ? 130 : 1);
  }
  console.error('\nError inesperado:', e);
  process.exit(1);
}
