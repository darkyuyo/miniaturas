import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { ErrorApp } from './errores.ts';
import type { Modelo } from './workflow.ts';

export interface Config {
  /** Puerto de ComfyUI. Si falta, se detecta. */
  puertoComfy?: number;
  /** Carpeta de los personajes. Si falta, Documentos\Miniaturas. */
  carpetaPersonajes?: string;
  /** Modelo que aparece elegido al abrir la app. */
  modelo?: Modelo;
  /** Ruta de blender.exe. Si falta, se busca en Archivos de programa. */
  rutaBlender?: string;
}

export const RUTA_CONFIG = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Miniaturas', 'config.json');

export function validarPuerto(valor: unknown): number {
  const n = typeof valor === 'string' && /^\d+$/.test(valor) ? Number(valor) : valor;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 65535) {
    throw new ErrorApp('CONFIG_INVALIDA', `El puerto "${String(valor)}" no es válido. Usa un número entre 1 y 65535.`);
  }
  return n;
}

export async function leerConfig(ruta = RUTA_CONFIG): Promise<Config> {
  let texto: string;
  try {
    texto = await readFile(ruta, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new ErrorApp('CONFIG_INVALIDA', `No puedo leer la configuración en ${ruta}.`, String(e));
  }
  let datos: unknown;
  try {
    datos = JSON.parse(texto.replace(/^\uFEFF/, ''));
  } catch {
    throw new ErrorApp('CONFIG_INVALIDA', `La configuración en ${ruta} no es un JSON válido. Corrígela o bórrala.`);
  }
  return validarConfig(datos);
}

export function validarConfig(datos: unknown): Config {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) throw new ErrorApp('CONFIG_INVALIDA', 'La configuración no es válida.');
  const c = { ...datos } as Config;
  if (c.puertoComfy !== undefined) c.puertoComfy = validarPuerto(c.puertoComfy);
  if (c.carpetaPersonajes !== undefined && (typeof c.carpetaPersonajes !== 'string' || !isAbsolute(c.carpetaPersonajes))) {
    throw new ErrorApp('CONFIG_INVALIDA', 'La carpeta de personajes debe ser una ruta completa, como C:\\Miniaturas.');
  }
  if (c.modelo !== undefined && c.modelo !== 'pixal3d' && c.modelo !== 'trellis2') {
    throw new ErrorApp('CONFIG_INVALIDA', 'El modelo configurado no existe. Usa pixal3d o trellis2.');
  }
  if (c.rutaBlender !== undefined && (typeof c.rutaBlender !== 'string' || !isAbsolute(c.rutaBlender) || !/\.exe$/i.test(c.rutaBlender))) {
    throw new ErrorApp('CONFIG_INVALIDA', 'La ruta de Blender debe ser completa y terminar en .exe.');
  }
  return c;
}

export async function guardarConfig(datos: unknown, ruta = RUTA_CONFIG): Promise<Config> {
  const config = validarConfig(datos);
  const parcial = `${ruta}.part`;
  try {
    await mkdir(dirname(ruta), { recursive: true });
    await writeFile(parcial, JSON.stringify(config, null, 2) + '\n');
    await rename(parcial, ruta);
  } catch (e) {
    throw new ErrorApp('CONFIG_INVALIDA', `No puedo guardar la configuración en ${ruta}.`, String(e));
  }
  return config;
}

/** Documentos puede estar redirigido (por ejemplo a OneDrive), así que se consulta a Windows. */
export async function carpetaPorDefecto(): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)('reg', [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
      '/v',
      'Personal',
    ]);
    const valor = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(stdout)?.[1]?.trim();
    const ruta = valor?.replace(/%([^%]+)%/g, (todo, v: string) => process.env[v] ?? todo);
    // Si la consola devolvió mal un carácter o quedó una variable sin resolver, no es fiable.
    if (ruta && !/[%\uFFFD]/.test(ruta)) return join(ruta, 'Miniaturas');
  } catch {
    // Se usa la ruta habitual.
  }
  return join(homedir(), 'Documents', 'Miniaturas');
}
