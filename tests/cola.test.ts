import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cola, type Generador } from '../src/core/cola.ts';
import { guardarConfig, leerConfig } from '../src/core/config.ts';
import { ErrorApp } from '../src/core/errores.ts';
import { exportarGlb, listarPersonajes, rutaDe } from '../src/core/historial.ts';

const resultado = (n: string) => ({ carpeta: `C:\\m\\${n}`, glb: '', bytes: 1, segundos: 2 });
const estados = (c: Cola) => c.estado().trabajos.map((t) => t.estado);

describe('cola', () => {
  /** Generador manual: cada trabajo espera a que la prueba lo termine. */
  const manual = () => {
    const abiertos: { imagen: string; terminar: () => void; fallar: (e: Error) => void }[] = [];
    const generar: Generador = ({ imagen }, avanzar, senal) =>
      new Promise((ok, mal) => {
        avanzar({ tipo: 'paso', etapa: 'Creando la forma', valor: 1, max: 4 });
        senal.addEventListener('abort', () => mal(new ErrorApp('CANCELADO', 'x')));
        abiertos.push({ imagen, terminar: () => ok(resultado(imagen)), fallar: mal });
      });
    return { abiertos, generar };
  };

  it('genera de a uno y en orden', async () => {
    const { abiertos, generar } = manual();
    const cola = new Cola(generar);
    cola.agregar(['a.png', 'b.png'], 'pixal3d');
    expect(estados(cola)).toEqual(['generando', 'pendiente']);
    expect(cola.estado().trabajos[0]).toMatchObject({ etapa: 'Creando la forma', paso: { valor: 1, max: 4 } });
    abiertos[0]!.terminar();
    await vi.waitFor(() => expect(estados(cola)).toEqual(['listo', 'generando']));
    expect(cola.estado().trabajos[0]).toMatchObject({ carpeta: 'a.png', segundos: 2 });
    abiertos[1]!.terminar();
    await vi.waitFor(() => expect(cola.ocupada).toBe(false));
    expect(abiertos.map((t) => t.imagen)).toEqual(['a.png', 'b.png']);
  });

  it('cancela el actual o uno pendiente y sigue con el resto', async () => {
    const { abiertos, generar } = manual();
    const cola = new Cola(generar);
    cola.agregar(['a.png', 'b.png', 'c.png'], 'pixal3d');
    const [a, b] = cola.estado().trabajos;
    cola.cancelar(b!.id);
    cola.cancelar(a!.id);
    expect(estados(cola)[0]).toBe('cancelando');
    await vi.waitFor(() => expect(estados(cola)).toEqual(['cancelado', 'cancelado', 'generando']));
    expect(abiertos.map((t) => t.imagen)).toEqual(['a.png', 'c.png']);
  });

  it('sigue tras un fallo normal, pero se pausa si ComfyUI está cerrado', async () => {
    const { abiertos, generar } = manual();
    const cola = new Cola(generar);
    cola.agregar(['a.png', 'b.png', 'c.png'], 'pixal3d');
    abiertos[0]!.fallar(new ErrorApp('SIN_VRAM', 'sin memoria', 'oom'));
    await vi.waitFor(() => expect(estados(cola)).toEqual(['error', 'generando', 'pendiente']));
    expect(cola.estado().trabajos[0]!.error).toEqual({ mensaje: 'sin memoria', detalle: 'oom' });
    abiertos[1]!.fallar(new ErrorApp('COMFY_CERRADO', 'cerrado'));
    await vi.waitFor(() => expect(cola.estado().pausa).toBe('cerrado'));
    expect(estados(cola)).toEqual(['error', 'error', 'pendiente']);
    cola.reintentar(cola.estado().trabajos[1]!.id);
    expect(cola.estado().pausa).toBeUndefined();
    expect(estados(cola)).toEqual(['error', 'generando', 'pendiente']);
  });

  it('al cerrar cancela todo y espera al trabajo en curso', async () => {
    const { generar } = manual();
    const cola = new Cola(generar);
    cola.agregar(['a.png', 'b.png'], 'trellis2');
    await cola.cerrar();
    expect(estados(cola)).toEqual(['cancelado', 'cancelado']);
    expect(cola.ocupada).toBe(false);
  });
});

describe('archivos', () => {
  let dir: string;
  beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'miniaturas-'))));
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const crear = async (carpeta: string, creado: string, extra = {}) => {
    await mkdir(join(dir, carpeta));
    await writeFile(join(dir, carpeta, 'original.glb'), carpeta);
    const ficha = { creado, modelo: 'pixal3d', imagen: 'imagen.png', original: { archivo: 'original.glb', bytes: 5 }, segundos: 9, ...extra };
    await writeFile(join(dir, carpeta, 'personaje.json'), JSON.stringify(ficha));
  };

  it('lista los personajes del más nuevo al más viejo y omite lo ajeno', async () => {
    await crear('Élfa', '2026-01-01T00:00:00Z');
    await crear('Orco', '2026-02-01T00:00:00Z');
    await crear('Malo', '2026-03-01T00:00:00Z', { imagen: '..\\..\\secreto.txt' });
    await mkdir(join(dir, 'otra cosa'));
    expect((await listarPersonajes(dir)).map((p) => p.carpeta)).toEqual(['Orco', 'Élfa']);
    expect(await listarPersonajes(join(dir, 'no existe'))).toEqual([]);
  });

  it('no permite salir de la carpeta de personajes', async () => {
    for (const mala of ['..', '..\\x', 'a/b', 'C:', '']) await expect(rutaDe(dir, mala, 'glb')).rejects.toThrow(/no es válido/);
  });

  it('exporta una copia y protege el original', async () => {
    await crear('Orco', '2026-02-01T00:00:00Z');
    await writeFile(join(dir, 'copia.glb'), 'viejo');
    await exportarGlb(dir, 'Orco', join(dir, 'copia.glb'));
    expect(await readFile(join(dir, 'copia.glb'), 'utf8')).toBe('Orco');
    await expect(exportarGlb(dir, 'Orco', join(dir, 'orco', 'ORIGINAL.glb'))).rejects.toThrow(/es el original/);
    expect(await readFile(join(dir, 'Orco', 'original.glb'), 'utf8')).toBe('Orco');
  });

  it('guarda y relee los ajustes, y rechaza los inválidos', async () => {
    const ruta = join(dir, 'sub', 'config.json');
    const c = { puertoComfy: 8188, carpetaPersonajes: dir, modelo: 'trellis2' };
    await guardarConfig(c, ruta);
    expect(await leerConfig(ruta)).toEqual(c);
    await expect(guardarConfig({ puertoComfy: 0 }, ruta)).rejects.toThrow(/puerto/);
    await expect(guardarConfig({ carpetaPersonajes: 'relativa' }, ruta)).rejects.toThrow(/ruta completa/);
    expect(await leerConfig(ruta)).toEqual(c);
  });
});
