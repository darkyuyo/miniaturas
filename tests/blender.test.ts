import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { avisosDe, buscarBlender, crearStl, esImprimible, leerCambio, listarVersiones, OPCIONES_STL, validarOpciones, type Informe, type OpcionesStl } from '../src/core/blender.ts';

type V3 = [number, number, number];
/** Caja con las 12 caras hacia fuera; "sinTapa" deja abierta la cara superior. */
function caja([x, y, z]: V3, [a, b, c]: V3, sinTapa = false) {
  const v: V3[] = [];
  for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) v.push([x + i * a, y + j * b, z + k * c]);
  const t: V3[] = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]];
  if (!sinTapa) t.push([2, 3, 7], [2, 7, 6]);
  return { v, t };
}

function glb(...cajas: ReturnType<typeof caja>[]): Buffer {
  const v = cajas.flatMap((c) => c.v);
  let base = 0;
  const t = cajas.flatMap((c) => {
    const r = c.t.map((f) => f.map((i) => i + base));
    base += c.v.length;
    return r;
  });
  const pos = Buffer.from(new Float32Array(v.flat()).buffer);
  const ind = Buffer.from(new Uint32Array(t.flat()).buffer);
  const eje = (f: (...n: number[]) => number) => [0, 1, 2].map((i) => f(...v.map((p) => p[i]!)));
  let json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: v.length, type: 'VEC3', min: eje(Math.min), max: eje(Math.max) }, { bufferView: 1, componentType: 5125, count: t.length * 3, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: ind.length }],
    buffers: [{ byteLength: pos.length + ind.length }],
  });
  json = json.padEnd(Math.ceil(json.length / 4) * 4);
  const cab = Buffer.alloc(20);
  cab.write('glTF', 0, 'latin1');
  [2, 28 + json.length + pos.length + ind.length, json.length, 0x4e4f534a].forEach((n, i) => cab.writeUInt32LE(n, 4 + i * 4));
  const bin = Buffer.alloc(8);
  bin.writeUInt32LE(pos.length + ind.length, 0);
  bin.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([cab, Buffer.from(json), bin, pos, ind]);
}

const blender = await buscarBlender().catch(() => undefined);
let raiz: string;
beforeAll(async () => void (raiz = await mkdtemp(join(tmpdir(), 'miniaturas ñ '))));
afterAll(() => rm(raiz, { recursive: true, force: true }));

async function personaje(nombre: string, datos: Buffer) {
  await mkdir(join(raiz, nombre));
  await writeFile(join(raiz, nombre, 'original.glb'), datos);
  await writeFile(join(raiz, nombre, 'personaje.json'), JSON.stringify({ creado: '2026-01-01T00:00:00Z', modelo: 'pixal3d', imagen: 'imagen.png', original: { archivo: 'original.glb', bytes: datos.length }, segundos: 1 }));
}
const crear = (carpeta: string, opciones: Partial<OpcionesStl> = {}, senal?: AbortSignal, voxel = 0.2, script?: string) =>
  crearStl({ raiz, carpeta, blender: blender!, script: resolve('blender/crear_stl.py'), voxel, opciones: { ...OPCIONES_STL, ...opciones }, ...(senal ? { senal } : {}), ...(script ? { cambio: { peticion: 'p', resumen: 'r', script } } : {}) });

// En glTF la altura es Y.
const cuerpo = caja([-0.2, 0, -0.2], [0.4, 1, 0.4]);

describe.skipIf(!blender).concurrent('Blender real', { timeout: 90_000 }, () => {
  it('escala, une la base y no toca el original', async () => {
    const datos = glb(cuerpo);
    await personaje('Élfa', datos);
    const { informe: i, nombre } = await crear('Élfa');
    expect(nombre).toBe('v001');
    expect(esImprimible(i)).toBe(true);
    expect(i.piezas).toHaveLength(1);
    expect(i.tamano[0]).toBeCloseTo(25, 0);
    expect(Math.abs(i.tamano[2] - 35)).toBeLessThan(0.3);
    const suma = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    expect(suma(await readFile(join(raiz, 'Élfa', 'original.glb')))).toBe(suma(datos));
    expect((await readdir(join(raiz, 'Élfa', 'versiones', 'v001'))).sort()).toEqual(['miniatura.stl', 'version.json']);
    expect((await listarVersiones(raiz, 'Élfa')).map((v) => v.nombre)).toEqual(['v001']);
  });

  it('con la cabeza marcada mide hasta ella', async () => {
    await personaje('Lancero', glb(cuerpo, caja([0.1, 0.5, 0], [0.1, 1.5, 0.1])));
    const { informe: i } = await crear('Lancero', { cabeza: 0.5, base: 0 });
    expect(Math.abs(i.tamano[2] - 64)).toBeLessThan(0.5);
  });

  it('engrosa una hoja fina hasta el mínimo', async () => {
    // Hoja de 0,1 mm de grosor y 8 mm de largo que sale del cuerpo.
    await personaje('Espada', glb(cuerpo, caja([0.1, 0.5, 0], [0.35, 0.1, 0.003])));
    const [{ informe: con }, { informe: fino }] = await Promise.all([
      crear('Espada', { base: 0 }, undefined, 0.08),
      crear('Espada', { base: 0, grosorMinimo: 0.3 }, undefined, 0.08),
    ]);
    // El cuerpo es igual en ambos. La hoja mide 8 x 3,2 mm: con el borde crecido, unos 27 mm³ frente a 9.
    expect(con.volumen - fino.volumen).toBeGreaterThan(13);
    expect(con.volumen - fino.volumen).toBeLessThan(23);
    expect(con.piezas).toHaveLength(1);
  });

  it('borra restos diminutos y avisa de las piezas grandes', async () => {
    await personaje('Suelto', glb(cuerpo, caja([0.5, 0.5, 0], [0.1, 0.1, 0.1]), caja([-0.4, 0.5, 0], [0.004, 0.004, 0.004])));
    const { informe: i, opciones } = await crear('Suelto');
    expect(i.piezas).toHaveLength(2);
    expect(avisosDe(i, opciones).join()).toMatch(/1 pieza suelta/);
  });

  it('explica un GLB sin malla y no deja carpetas; también al cancelar', async () => {
    await personaje('Vacío', Buffer.from('no es un glb'));
    await expect(crear('Vacío')).rejects.toMatchObject({ codigo: 'BLENDER_FALLO' });
    const control = new AbortController();
    setTimeout(() => control.abort(), 1500);
    await expect(crear('Vacío', {}, AbortSignal.abort())).rejects.toMatchObject({ codigo: 'CANCELADO' });
    await personaje('Cancelado', glb(cuerpo));
    await expect(crear('Cancelado', { altura: 150, base: 120 }, control.signal)).rejects.toMatchObject({ codigo: 'CANCELADO' });
    for (const p of ['Vacío', 'Cancelado']) expect(await readdir(join(raiz, p, 'versiones'))).toEqual([]);
  });

  it('aplica un cambio aprobado, con base propia, y lo guarda', async () => {
    await personaje('Cambio', glb(cuerpo));
    const script = `base_propia = True
def caja(nombre, medio, centro):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    for v in bm.verts:
        v.co = mathutils.Vector([v.co[i] * medio[i] + centro[i] for i in range(3)])
    m = bpy.data.meshes.new(nombre)
    bm.to_mesh(m)
    o = bpy.data.objects.new(nombre, m)
    bpy.context.scene.collection.objects.link(o)
caja("base", (15, 10, 1.75), (0, 0, -1.25))
caja("sombrero", (3, 3, 2), (0, 0, ALTURA + 1))
`;
    const v = await crear('Cambio', {}, undefined, 0.2, script);
    expect(esImprimible(v.informe)).toBe(true);
    expect(v.informe.piezas).toHaveLength(1);
    [30, 20, 38].forEach((n, i) => expect(Math.abs(v.informe.tamano[i]! - n)).toBeLessThan(0.5));
    // Cuerpo + base + sombrero, menos lo que se solapa.
    const esperado = 12.8 * 12.8 * 32 + 30 * 20 * 3.5 + 6 * 6 * 4 - 12.8 * 12.8 * 0.5 - 6 * 6 * 1;
    expect(Math.abs(v.informe.volumen / esperado - 1)).toBeLessThan(0.03);
    expect((await listarVersiones(raiz, 'Cambio'))[0]!.cambio).toEqual({ peticion: 'p', resumen: 'r' });
    expect(await leerCambio(raiz, 'Cambio', 'v001')).toBe(script);
  });

  it('si el cambio falla lo explica y no crea la versión', async () => {
    await personaje('Falla', glb(cuerpo));
    await expect(crear('Falla', {}, undefined, 0.2, 'x = 1\nno_existe()\n')).rejects.toMatchObject({ codigo: 'SCRIPT_FALLO', detalle: expect.stringMatching(/line 2[\s\S]*no_existe/) });
    await expect(crear('Falla', {}, undefined, 0.2, 'bpy.data.objects.remove(personaje)')).rejects.toMatchObject({ codigo: 'SCRIPT_FALLO' });
    expect(await readdir(join(raiz, 'Falla', 'versiones'))).toEqual([]);
  });

  it('deja macizo un modelo hueco con un agujero pequeño', async () => {
    // Un cuerpo abierto por arriba con una tapa que deja una rendija de 0,2 mm.
    await personaje('Hueco', glb(caja([-0.2, 0, -0.2], [0.4, 1, 0.4], true), caja([-0.2, 1, -0.2], [0.394, 0.002, 0.4])));
    const { informe: i } = await crear('Hueco', { base: 0 });
    expect(i.volumen).toBeGreaterThan(0.9 * 12.8 * 12.8 * 32);
  });
});

it('avisa de poco apoyo y de mallas defectuosas', () => {
  const i: Informe = { triangulos: 1, bordesAbiertos: 0, aristasMalas: 0, aristasInvertidas: 0, degenerados: 0, volumen: 1, tamano: [1, 1, 1], piezas: [{ volumen: 1, tamano: [1, 1, 1] }], mallaAbierta: false, restosBorrados: 0, contacto: 30, segundos: 1 };
  expect(avisosDe(i, OPCIONES_STL)).toEqual([]);
  expect(avisosDe({ ...i, baseNecesaria: 34.7 }, OPCIONES_STL)).toEqual([expect.stringMatching(/fuera de la base.*35 mm/)]);
  expect(avisosDe({ ...i, baseNecesaria: 24.9 }, OPCIONES_STL)).toEqual([]);
  expect(avisosDe({ ...i, contacto: 9 }, OPCIONES_STL)).toEqual([expect.stringMatching(/Apenas toca la base \(9,0 mm²\)/)]);
  expect(avisosDe({ ...i, bordesAbiertos: 2 }, OPCIONES_STL)[0]).toMatch(/defectos/);
});

it('rechaza opciones fuera de rango', () => {
  expect(() => validarOpciones({ ...OPCIONES_STL, altura: 5 })).toThrow(/altura/);
  expect(() => validarOpciones({ ...OPCIONES_STL, grosorMinimo: '1' })).toThrow(/grosor mínimo/);
  expect(validarOpciones({ ...OPCIONES_STL, base: 0 }).base).toBe(0);
});

it('elige el Blender más nuevo y explica si falta', async () => {
  for (const v of ['Blender 4.5', 'Blender 5.10', 'Blender 5.3']) {
    await mkdir(join(raiz, 'pf', v), { recursive: true });
    await writeFile(join(raiz, 'pf', v, 'blender.exe'), '');
  }
  expect(await buscarBlender(undefined, join(raiz, 'pf'))).toContain('5.10');
  await expect(buscarBlender(undefined, join(raiz, 'nada'))).rejects.toMatchObject({ codigo: 'BLENDER_FALTA' });
});
