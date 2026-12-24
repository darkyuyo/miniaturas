import { describe, expect, it } from 'vitest';
import { interpretar, redactar } from '../src/core/claude.ts';
import { OPCIONES_STL } from '../src/core/opciones.ts';
import { revisarScript } from '../src/core/revision.ts';

const lineas = (s: string) => revisarScript(s).map((x) => x.linea);

describe('revisión del script', () => {
  it('no molesta con un cambio normal de geometría', () => {
    const script = `import bpy, bmesh
import numpy as np
from mathutils import Vector
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
malla = bpy.data.meshes.new("roca")
bm.to_mesh(malla)
obj = bpy.data.objects.new("roca", malla)
bpy.context.scene.collection.objects.link(obj)
obj.modifiers.new("corte", "BOOLEAN").solver = "EXACT"
bpy.ops.mesh.primitive_cube_add(size=1)
bpy.data.objects.remove(obj)`;
    expect(revisarScript(script)).toEqual([]);
  });

  it.each([
    'import os',
    'import bpy, subprocess',
    'x = 1; import socket',
    'from urllib.request import urlopen',
    'import os.path as p',
    'open("a.txt")',
    '__import__("os")',
    'eval("1")',
    'getattr(bpy, "app")',
    'bpy.ops.wm.quit_blender()',
    'bpy.ops.export_scene.gltf()',
    'bpy . ops . wm . open_mainfile()',
    'bpy.app.timers.register(f)',
    'bpy.data.libraries.load(r)',
    'np.save(r, a)',
    'a.tofile(r)',
    'ruta = "C:\\\\Users"',
    'x = ().__class__',
    'x = 1 \u202e oculto',
  ])('señala %j', (mala) => {
    expect(lineas(`import bpy\n${mala}`)).toContain(2);
  });
});

describe('respuesta de Claude', () => {
  const con = (o: unknown) => JSON.stringify({ is_error: false, structured_output: o });
  it('acepta un script y normaliza sus líneas', () => {
    expect(interpretar(con({ tipo: 'script', resumen: ' Pone una roca. ', script: 'a = 1\r\nb = 2' }), '')).toEqual({ tipo: 'script', resumen: 'Pone una roca.', script: 'a = 1\nb = 2\n' });
  });
  it('separa lo imposible y descarta cualquier script que venga con ello', () => {
    expect(interpretar(con({ tipo: 'imposible', resumen: 'Es otra pose.', script: 'import os' }), '')).toEqual({ tipo: 'imposible', resumen: 'Es otra pose.' });
  });
  it('explica los fallos', () => {
    expect(() => interpretar('', 'not logged in')).toThrow(/iniciado sesión/);
    expect(() => interpretar(JSON.stringify({ is_error: true, result: 'limit' }), '')).toThrow(/límite de uso/);
    expect(() => interpretar(con({ tipo: 'script', resumen: 'x', script: ' ' }), '')).toThrow(/no entiendo/);
  });
  it('incluye el script previo y su error al pedir una corrección', () => {
    const t = redactar({ raiz: '', carpeta: '', texto: 'base de piedra', opciones: OPCIONES_STL, previo: { script: 'roca()', error: 'NameError' } }, 'imagen.png');
    for (const s of ['base de piedra', 'roca()', 'NameError', 'imagen.png', 'BASE = 25']) expect(t).toContain(s);
  });
});
