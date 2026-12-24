import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ErrorApp } from './errores.ts';

/** Convierte el nombre de la imagen en un nombre de carpeta válido en Windows. */
export function nombreSeguro(nombre: string): string {
  const limpio = nombre
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 60)
    .replace(/^[ .]+|[ .]+$/g, '');
  if (!limpio) return 'personaje';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(limpio) ? `_${limpio}` : limpio;
}

/** Crea una carpeta nueva; si el nombre existe, agrega -2, -3... Nunca reutiliza una existente. */
export async function crearCarpeta(raiz: string, nombre: string): Promise<string> {
  await mkdir(raiz, { recursive: true });
  for (let i = 1; ; i++) {
    const ruta = join(raiz, i === 1 ? nombre : `${nombre}-${i}`);
    try {
      await mkdir(ruta);
      return ruta;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

/** Comprueba la cabecera y que el archivo no esté truncado. Devuelve su tamaño. */
export async function comprobarGlb(ruta: string): Promise<number> {
  const f = await open(ruta, 'r');
  try {
    const cab = Buffer.alloc(12);
    await f.read(cab, 0, 12, 0);
    const { size } = await f.stat();
    if (cab.toString('latin1', 0, 4) !== 'glTF' || cab.readUInt32LE(4) !== 2 || cab.readUInt32LE(8) !== size) {
      throw new ErrorApp('GLB_INVALIDO', 'El GLB que entregó ComfyUI está dañado o incompleto.');
    }
    return size;
  } finally {
    await f.close();
  }
}

export async function sha256(ruta: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(ruta), h);
  return h.digest('hex');
}
