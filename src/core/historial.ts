import { constants } from 'node:fs';
import { copyFile, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { ErrorApp } from './errores.ts';
import type { Modelo } from './workflow.ts';

export interface Personaje {
  /** Nombre de la carpeta: identifica al personaje, porque no se repite. */
  carpeta: string;
  creado: string;
  modelo: Modelo;
  bytes: number;
  segundos: number;
}

interface Ficha {
  creado: string;
  modelo: Modelo;
  imagen: string;
  original: { archivo: string; bytes: number };
  segundos: number;
}

const esNombreSimple = (n: unknown): n is string =>
  typeof n === 'string' && n !== '' && n !== '.' && n !== '..' && !/[\\/:]/.test(n) && basename(n) === n;

async function leerFicha(raiz: string, carpeta: string): Promise<Ficha> {
  if (!esNombreSimple(carpeta)) throw new ErrorApp('PERSONAJE_INVALIDO', 'El nombre del personaje no es válido.');
  let f: any;
  try {
    f = JSON.parse(await readFile(join(raiz, carpeta, 'personaje.json'), 'utf8'));
  } catch (e) {
    throw new ErrorApp('PERSONAJE_INVALIDO', `No puedo leer la ficha de "${carpeta}".`, String(e));
  }
  const valida =
    typeof f?.creado === 'string' &&
    (f.modelo === 'pixal3d' || f.modelo === 'trellis2') &&
    esNombreSimple(f.imagen) &&
    esNombreSimple(f.original?.archivo) &&
    typeof f.original.bytes === 'number' &&
    typeof f.segundos === 'number';
  if (!valida) throw new ErrorApp('PERSONAJE_INVALIDO', `La ficha de "${carpeta}" está dañada.`);
  return f;
}

/** Personajes guardados, del más nuevo al más viejo. Omite las carpetas sin ficha válida. */
export async function listarPersonajes(raiz: string): Promise<Personaje[]> {
  let entradas;
  try {
    entradas = await readdir(raiz, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new ErrorApp('PERSONAJE_INVALIDO', `No puedo leer la carpeta de personajes ${raiz}.`, String(e));
  }
  const lista = await Promise.all(
    entradas
      .filter((d) => d.isDirectory())
      .map(async (d): Promise<Personaje | undefined> => {
        try {
          const f = await leerFicha(raiz, d.name);
          return { carpeta: d.name, creado: f.creado, modelo: f.modelo, bytes: f.original.bytes, segundos: f.segundos };
        } catch {
          return undefined;
        }
      }),
  );
  return lista.filter((p) => p !== undefined).sort((a, b) => b.creado.localeCompare(a.creado));
}

export async function rutaDe(raiz: string, carpeta: string, que: 'glb' | 'imagen' | 'stl', version?: string): Promise<string> {
  const f = await leerFicha(raiz, carpeta);
  if (que === 'stl') {
    if (!version || !/^v\d{3,}$/.test(version)) throw new ErrorApp('PERSONAJE_INVALIDO', 'La versión no es válida.');
    return join(raiz, carpeta, 'versiones', version, 'miniatura.stl');
  }
  return join(raiz, carpeta, que === 'glb' ? f.original.archivo : f.imagen);
}

/** Copia el GLB, o el STL de una versión, a otro lugar. El original nunca se toca. */
export async function exportar(raiz: string, carpeta: string, destino: string, version?: string): Promise<void> {
  const origen = await rutaDe(raiz, carpeta, version ? 'stl' : 'glb', version);
  const [a, b] = await Promise.all([stat(origen), stat(destino).catch(() => undefined)]);
  if (resolve(origen).toLowerCase() === resolve(destino).toLowerCase() || (b && a.ino === b.ino && a.dev === b.dev)) {
    throw new ErrorApp('EXPORTAR_FALLO', 'Ese archivo es el original del personaje. Elige otro nombre o carpeta.');
  }
  const parcial = `${destino}.${process.pid}.part`;
  try {
    await copyFile(origen, parcial, constants.COPYFILE_EXCL);
    await rename(parcial, destino);
  } catch (e) {
    await rm(parcial, { force: true });
    throw new ErrorApp('EXPORTAR_FALLO', `No pude guardar el archivo en ${destino}.`, String(e));
  }
}
