import { spawn } from 'node:child_process';
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { ErrorApp } from './errores.ts';
import { rutaDe } from './historial.ts';
import type { OpcionesStl } from './opciones.ts';

export { OPCIONES_STL, type OpcionesStl } from './opciones.ts';

const GROSOR_BASE = 3;
const VOXEL = 0.08;

export interface Informe {
  triangulos: number;
  bordesAbiertos: number;
  aristasMalas: number;
  aristasInvertidas: number;
  degenerados: number;
  volumen: number;
  tamano: [number, number, number];
  piezas: { volumen: number; tamano: [number, number, number] }[];
  mallaAbierta: boolean;
  restosBorrados: number;
  /** mm² de apoyo sobre la base. */
  contacto: number | null;
  /** Diámetro (mm) con el que la base alcanzaría todos los apoyos. Falta en versiones antiguas. */
  baseNecesaria?: number | null;
  segundos: number;
}

export interface Version {
  nombre: string;
  creado: string;
  opciones: OpcionesStl;
  informe: Informe;
  /** Cambio por texto aplicado. El script se guarda al lado, en cambio.py. */
  cambio?: Cambio;
}

export interface Cambio {
  peticion: string;
  resumen: string;
}

export function validarOpciones(o: unknown): OpcionesStl {
  const d = (o ?? {}) as Record<string, unknown>;
  const numero = (campo: string, nombre: string, min: number, max: number): number => {
    const n = d[campo];
    if (typeof n !== 'number' || !(n >= min && n <= max)) {
      throw new ErrorApp('CONFIG_INVALIDA', `${nombre} debe estar entre ${String(min).replace('.', ',')} y ${max}.`);
    }
    return n;
  };
  return {
    altura: numero('altura', 'La altura (mm)', 10, 150),
    inclinacion: numero('inclinacion', 'La inclinación (grados)', -45, 45),
    base: d.base === 0 ? 0 : numero('base', 'El diámetro de la base (mm)', 10, 120),
    grosorMinimo: numero('grosorMinimo', 'El grosor mínimo (mm)', 0.3, 2),
    estricto: d.estricto === true,
    ...(d.cabeza === undefined ? {} : { cabeza: numero('cabeza', 'La altura marcada de la cabeza', 0.2, 1) }),
  };
}

export const esImprimible = (i: Informe) => i.bordesAbiertos + i.aristasMalas + i.aristasInvertidas + i.degenerados === 0;

const mm = (n: number) => n.toFixed(1).replace('.', ',');

/** Lo que conviene revisar antes de imprimir. */
export function avisosDe(i: Informe, o: OpcionesStl): string[] {
  const avisos: string[] = [];
  if (!esImprimible(i)) avisos.push('La malla tiene defectos: repárala en tu laminador antes de imprimir.');
  const sueltas = i.piezas.slice(1);
  if (sueltas.length) {
    const mayor = Math.max(...sueltas[0]!.tamano);
    avisos.push(
      `${sueltas.length === 1 ? 'Queda 1 pieza suelta' : `Quedan ${sueltas.length} piezas sueltas`} (la mayor, de ${mm(mayor)} mm). Prueba con un grosor mínimo mayor o el modo estricto.`,
    );
  }
  if (o.base > 0 && i.contacto !== null && i.contacto < 15) {
    avisos.push(`Apenas toca la base (${mm(i.contacto)} mm²) y puede romperse. Prueba a cambiar la inclinación.`);
  }
  if (o.base > 0 && i.baseNecesaria && i.baseNecesaria > o.base + 1) {
    avisos.push(`Parte de los pies queda fuera de la base. Para que quepan, usa un diámetro de ${Math.ceil(i.baseNecesaria)} mm.`);
  }
  if (i.mallaAbierta) avisos.push('El modelo tenía huecos y los cerré: revisa que no falte nada.');
  return avisos;
}

const existe = (ruta: string) => access(ruta).then(() => true, () => false);

export async function buscarBlender(fijado?: string, raiz = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Blender Foundation')): Promise<string> {
  if (fijado !== undefined) {
    if (await existe(fijado)) return fijado;
    throw new ErrorApp('BLENDER_FALTA', `No encuentro Blender en ${fijado}. Corrige la ruta en Ajustes.`);
  }
  const carpetas = await readdir(raiz).catch(() => []);
  carpetas.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const c of carpetas) {
    const ruta = join(raiz, c, 'blender.exe');
    if (await existe(ruta)) return ruta;
  }
  throw new ErrorApp('BLENDER_FALTA', 'No encuentro Blender. Instálalo desde blender.org o indica su ruta en Ajustes.');
}

const carpetaVersiones = async (raiz: string, carpeta: string) => join(dirname(await rutaDe(raiz, carpeta, 'glb')), 'versiones');

/** Versiones con STL, de la más nueva a la más vieja. */
export async function listarVersiones(raiz: string, carpeta: string): Promise<Version[]> {
  const base = await carpetaVersiones(raiz, carpeta);
  const nombres = (await readdir(base).catch(() => [])).filter((n) => /^v\d{3,}$/.test(n));
  const lista = await Promise.all(
    nombres.map(async (nombre): Promise<Version | undefined> => {
      try {
        const d = JSON.parse(await readFile(join(base, nombre, 'version.json'), 'utf8'));
        if (!Array.isArray(d.informe?.piezas) || typeof d.creado !== 'string') return undefined;
        const cambio = typeof d.cambio?.peticion === 'string' ? { cambio: { peticion: d.cambio.peticion, resumen: String(d.cambio.resumen) } } : {};
        return { nombre, creado: d.creado, opciones: validarOpciones(d.opciones), informe: d.informe, ...cambio };
      } catch {
        return undefined;
      }
    }),
  );
  return lista.filter((v) => v !== undefined).sort((a, b) => Number(b.nombre.slice(1)) - Number(a.nombre.slice(1)));
}

export async function leerCambio(raiz: string, carpeta: string, version: string): Promise<string> {
  const ruta = join(dirname(await rutaDe(raiz, carpeta, 'stl', version)), 'cambio.py');
  try {
    return await readFile(ruta, 'utf8');
  } catch (e) {
    throw new ErrorApp('PERSONAJE_INVALIDO', `No puedo leer el script de ${version}.`, String(e));
  }
}

async function nuevaCarpeta(base: string): Promise<string> {
  await mkdir(base, { recursive: true });
  const usados = (await readdir(base)).map((n) => Number(/^v(\d+)$/.exec(n)?.[1] ?? 0));
  for (let n = Math.max(0, ...usados) + 1; ; n++) {
    const nombre = `v${String(n).padStart(3, '0')}`;
    try {
      await mkdir(join(base, nombre));
      return nombre;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

interface Mensaje {
  etapa?: string;
  informe?: Informe;
  error?: string;
  detalle?: string;
}

function ejecutar(blender: string, script: string, opciones: string, alAvanzar: (etapa: string) => void, senal?: AbortSignal): Promise<Informe> {
  return new Promise((ok, mal) => {
    const p = spawn(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '-P', script, '--', opciones], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(senal ? { signal: senal } : {}),
    });
    let informe: Informe | undefined;
    let error: string | undefined;
    let detalle: string | undefined;
    const ultimas: string[] = [];
    const leer = (linea: string) => {
      if (!linea.startsWith('@@')) {
        ultimas.push(linea);
        if (ultimas.length > 40) ultimas.shift();
        return;
      }
      const m = JSON.parse(linea.slice(2)) as Mensaje;
      if (m.etapa) alAvanzar(m.etapa);
      informe = m.informe ?? informe;
      error = m.error ?? error;
      detalle = m.detalle ?? detalle;
    };
    createInterface({ input: p.stdout }).on('line', leer);
    createInterface({ input: p.stderr }).on('line', leer);
    let fallo: Error | undefined;
    p.on('error', (e) => {
      fallo = e;
      // Si no llegó a arrancar no habrá evento "close".
      if (p.pid === undefined) mal(new ErrorApp('BLENDER_FALLO', 'No pude abrir Blender.', String(e)));
    });
    p.on('close', (codigo) => {
      if (senal?.aborted) mal(new ErrorApp('CANCELADO', 'Creación del STL cancelada.'));
      else if (codigo === 0 && informe) ok(informe);
      else if (error === 'memoria') mal(new ErrorApp('SIN_RAM', 'No hay memoria suficiente para crear el STL. Cierra otros programas o reduce la altura.'));
      else if (error === 'script') mal(new ErrorApp('SCRIPT_FALLO', 'El cambio falló al ejecutarse. El original sigue intacto.', detalle));
      else if (error) mal(new ErrorApp('BLENDER_FALLO', `${error}.`));
      else mal(new ErrorApp('BLENDER_FALLO', 'Blender falló al crear el STL.', [fallo && String(fallo), ...ultimas].filter(Boolean).join('\n') || `Código ${codigo}`));
    });
  });
}

/** Crea una versión nueva con el STL. Solo lee el GLB original; si falla no deja nada. */
export async function crearStl(op: {
  raiz: string;
  carpeta: string;
  opciones: OpcionesStl;
  /** Script ya aprobado por el usuario. */
  cambio?: Cambio & { script: string };
  blender: string;
  script: string;
  alAvanzar?: (etapa: string) => void;
  senal?: AbortSignal;
  voxel?: number;
}): Promise<Version> {
  const opciones = validarOpciones(op.opciones);
  const entrada = await rutaDe(op.raiz, op.carpeta, 'glb');
  if (!(await existe(entrada))) throw new ErrorApp('PERSONAJE_INVALIDO', `Falta el modelo original de "${op.carpeta}".`);
  if (op.senal?.aborted) throw new ErrorApp('CANCELADO', 'Creación del STL cancelada.');
  const base = await carpetaVersiones(op.raiz, op.carpeta);
  const nombre = await nuevaCarpeta(base);
  const dir = join(base, nombre);
  try {
    const { base: diametro, ...resto } = opciones;
    const archivo = join(dir, 'opciones.json');
    const cambio = join(dir, 'cambio.py');
    if (op.cambio) await writeFile(cambio, op.cambio.script);
    await writeFile(
      archivo,
      JSON.stringify({
        ...resto,
        entrada,
        salida: join(dir, 'miniatura.stl'),
        voxel: op.voxel ?? VOXEL,
        ...(op.cambio ? { cambio } : {}),
        ...(diametro ? { base: { diametro, grosor: GROSOR_BASE } } : {}),
      }),
    );
    const informe = await ejecutar(op.blender, op.script, archivo, op.alAvanzar ?? (() => {}), op.senal);
    const version: Version = { nombre, creado: new Date().toISOString(), opciones, informe, ...(op.cambio ? { cambio: { peticion: op.cambio.peticion, resumen: op.cambio.resumen } } : {}) };
    await writeFile(join(dir, 'version.json'), JSON.stringify({ esquema: 1, ...version }, null, 2) + '\n');
    await rm(archivo);
    return version;
  } catch (e) {
    // La carpeta se acaba de crear aquí. Windows puede tardar en soltar el STL tras cerrar Blender.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    throw e;
  }
}
