import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { comprobarGlb, crearCarpeta, nombreSeguro, sha256 } from './biblioteca.ts';
import { ClienteComfy, type EventoComfy, type InfoComfy } from './comfy.ts';
import { ErrorApp } from './errores.ts';
import { cargarWorkflow, etapaDe, prepararWorkflow, type Modelo } from './workflow.ts';

export type Avance =
  | { tipo: 'espera'; delante: number }
  | { tipo: 'etapa'; etapa: string }
  | { tipo: 'paso'; etapa: string; valor: number; max: number };

export interface OpcionesGenerar {
  imagen: string;
  modelo: Modelo;
  rutaWorkflow: string;
  carpetaPersonajes: string;
  comfy: InfoComfy;
  alAvanzar?: (a: Avance) => void;
  senal?: AbortSignal;
}

export interface Resultado {
  carpeta: string;
  glb: string;
  bytes: number;
  segundos: number;
}

function tipoDeImagen(b: Buffer): 'png' | 'jpg' | 'webp' | undefined {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return undefined;
}

async function leerImagen(ruta: string) {
  let datos: Buffer<ArrayBuffer>;
  try {
    datos = await readFile(ruta);
  } catch {
    throw new ErrorApp('IMAGEN_INVALIDA', `No puedo abrir la imagen ${ruta}. Comprueba la ruta.`);
  }
  const tipo = tipoDeImagen(datos);
  if (!tipo) throw new ErrorApp('IMAGEN_INVALIDA', `${basename(ruta)} no es una imagen PNG, JPG o WEBP.`);
  return { datos, tipo };
}

/** De imagen a GLB. La carpeta del personaje solo se crea si ComfyUI termina bien. */
export async function generar(op: OpcionesGenerar): Promise<Resultado> {
  const inicio = Date.now();
  const base = await cargarWorkflow(op.rutaWorkflow);
  const { datos, tipo } = await leerImagen(op.imagen);
  const id = randomUUID();
  // Se valida el workflow antes de subir nada.
  prepararWorkflow(base, { imagen: '', modelo: op.modelo, prefijo: '' });

  const cliente = new ClienteComfy(op.comfy.puerto);
  const subida = await cliente.subirImagen(datos, `${id}.${tipo}`);
  const { workflow, nodos } = prepararWorkflow(base, { imagen: subida, modelo: op.modelo, prefijo: `miniaturas/${id}` });

  let etapa = '';
  const alAvanzar = (e: EventoComfy) => {
    if (e.tipo === 'espera') return op.alAvanzar?.(e);
    const nueva = etapaDe(workflow, e.id);
    if (!nueva) return;
    if (nueva !== etapa) {
      etapa = nueva;
      op.alAvanzar?.({ tipo: 'etapa', etapa });
    }
    if (e.tipo === 'paso') op.alAvanzar?.({ tipo: 'paso', etapa, valor: e.valor, max: e.max });
  };
  const archivos = await cliente.ejecutar(workflow, nodos.guardar, { alAvanzar, senal: op.senal });

  const nombre = nombreSeguro(basename(op.imagen, extname(op.imagen)));
  const carpeta = await crearCarpeta(op.carpetaPersonajes, nombre);
  try {
    const parcial = join(carpeta, 'original.glb.part');
    const glb = join(carpeta, 'original.glb');
    await cliente.descargar(archivos[0]!, parcial);
    const bytes = await comprobarGlb(parcial);
    await rename(parcial, glb);
    await writeFile(join(carpeta, `imagen.${tipo}`), datos);
    const segundos = Math.round((Date.now() - inicio) / 1000);
    const ficha = {
      esquema: 1,
      id,
      nombre,
      creado: new Date(inicio).toISOString(),
      modelo: op.modelo,
      imagen: `imagen.${tipo}`,
      original: { archivo: 'original.glb', bytes, sha256: await sha256(glb) },
      comfyui: op.comfy.version,
      segundos,
    };
    await writeFile(join(carpeta, 'personaje.json'), JSON.stringify(ficha, null, 2) + '\n');
    return { carpeta, glb, bytes, segundos };
  } catch (e) {
    // La carpeta se acaba de crear aquí: no contiene nada del usuario.
    await rm(carpeta, { recursive: true, force: true });
    throw e;
  }
}
